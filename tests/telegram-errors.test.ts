import { beforeEach, describe, expect, it, vi } from 'vitest'

const sql: { text: string; params: unknown[] }[] = []
vi.mock('../lib/server/db', () => ({
  q: vi.fn(async (text: string, params: unknown[] = []) => {
    sql.push({ text, params })
    return []
  }),
  q1: vi.fn(async (text: string, params: unknown[] = []) => {
    sql.push({ text, params })
    if (text.includes('select phone, proxy_url from')) return { phone: '+79990000000', proxy_url: fake.proxyUrl }
    if (text.includes('auth_session_encrypted, auth_phone_code_hash')) return fake.pending
    if (text.includes('left join worker_nodes')) return { proxy_url: fake.proxyUrl, moving: fake.moving, ...fake.node }
    if (text.includes('select session_encrypted, status from')) return { session_encrypted: encryptSession('session'), status: 'active' }
    return null
  }),
}))

vi.mock('../lib/runtime/secrets', async (importOriginal) => {
  const credentials = async () => (fake.noCreds ? null : { apiId: 1, apiHash: 'h', source: 'panel' as const })
  return {
    ...(await importOriginal<typeof import('../lib/runtime/secrets')>()),
    telegramCredentials: vi.fn(credentials),
    accountCredentials: vi.fn(credentials),
  }
})

const fake = {
  checkAuthorization: vi.fn(async () => true),
  sendCodeError: null as null | { errorMessage: string },
  proxyUrl: null as string | null,
  noCreds: false,
  pending: null as null | Record<string, unknown>,
  clientOptions: [] as Record<string, unknown>[],
  moving: false,
  node: { node_id: null, public_ip: null, socks_port: null, socks_password_encrypted: null } as Record<string, unknown>,
}
vi.mock('telegram', () => {
  // Any Api.X / Api.auth.X resolves to a stable empty class, so code doing `new Api.…` or `instanceof Api.…` keeps working
  // as the runtime adopts more TL types.
  const tlNamespace = (): Record<string, unknown> => {
    const cache: Record<string, unknown> = {}
    return new Proxy(cache, {
      get: (target, name: string) =>
        (target[name] ??= /^[a-z]/.test(name)
          ? tlNamespace()
          : class {
              constructor(args: Record<string, unknown> = {}) {
                Object.assign(this, args)
              }
            }),
    })
  }
  const Api = tlNamespace() as Record<string, Record<string, new (args?: Record<string, unknown>) => object>>
  class TelegramClient {
    constructor(_session: unknown, _apiId: number, _apiHash: string, options: Record<string, unknown>) {
      fake.clientOptions.push(options)
    }
    connected = true
    session = { save: () => 'session' }
    async connect() {}
    async destroy() {}
    async checkAuthorization() {
      return fake.checkAuthorization()
    }
    async getMe() {
      return { id: { toString: () => '42' }, username: 'tester' }
    }
    async invoke(request: object) {
      if (request instanceof Api.auth.SendCode) {
        if (fake.sendCodeError) throw Object.assign(new Error(fake.sendCodeError.errorMessage), fake.sendCodeError)
        return new Api.auth.SentCode({ phoneCodeHash: 'hash', type: new Api.auth.SentCodeTypeApp({ length: 5 }) })
      }
      throw new Error(`unexpected invoke: ${request.constructor.name}`)
    }
    addEventHandler() {}
  }
  return {
    TelegramClient,
    Logger: class {},
    sessions: { StringSession: class { constructor(public s: string) {} } },
    password: { computeCheck: vi.fn() },
    Api,
  }
})
vi.mock('telegram/events', () => ({ NewMessage: class {} }))

process.env.SESSION_ENCRYPTION_KEY ??= Buffer.alloc(32, 7).toString('base64')

import { encryptSession } from '../lib/runtime/crypto'
import { sendCode, signIn } from '../lib/runtime/tg-auth'
import { accountProxy } from '../lib/runtime/tg-route'
import { TelegramManager } from '../worker/telegram'

const statusUpdates = () => sql.filter((s) => s.text.includes('update telegram_accounts set status')).map((s) => s.params)
const savedPending = () => sql.find((s) => s.text.includes('set auth_session_encrypted = $2, auth_phone_code_hash = $3'))

describe('Telegram login and connection errors', () => {
  beforeEach(() => {
    sql.length = 0
    fake.checkAuthorization.mockResolvedValue(true)
    fake.sendCodeError = null
    fake.proxyUrl = null
    fake.noCreds = false
    fake.pending = null
    fake.clientOptions.length = 0
    fake.moving = false
    fake.node = { node_id: null, public_ip: null, socks_port: null, socks_password_encrypted: null }
    delete process.env.TELEGRAM_PROXY
    delete process.env.NODE_ID
  })

  it('requests the login code through the account MTProxy and stores the pending session encrypted', async () => {
    fake.proxyUrl = 'tg://proxy?server=9.9.9.9&port=443&secret=0123456789abcdef0123456789abcdef'
    await sendCode('acc1')
    expect(fake.clientOptions[0]).toMatchObject({ proxy: { ip: '9.9.9.9', port: 443, MTProxy: true }, useWSS: false })
    const saved = savedPending()
    expect(saved?.params[2]).toBe('hash')
    expect(String(saved?.params[1])).toMatch(/^v1\./)
  })

  it('does not contact Telegram when the configured proxy is invalid', async () => {
    fake.proxyUrl = 'tg://proxy?server=h&port=443&secret=bad'
    await sendCode('acc1')
    expect(fake.clientOptions).toHaveLength(0)
    expect(statusUpdates()[0]).toEqual(['acc1', 'auth_required', expect.stringMatching(/Некорректный прокси аккаунта/)])
  })

  it('explains missing Telegram API credentials', async () => {
    fake.noCreds = true
    await sendCode('acc1')
    expect(statusUpdates()[0]).toEqual(['acc1', 'auth_required', expect.stringMatching(/API ID и API Hash/)])
  })

  it('reports a readable error when Telegram rejects the phone number', async () => {
    fake.sendCodeError = { errorMessage: 'PHONE_NUMBER_INVALID' }
    await sendCode('acc1')
    expect(statusUpdates()).toContainEqual(['acc1', 'auth_required', 'Telegram не принял номер телефона'])
    expect(sql.some((s) => s.text.includes('insert into system_events') && s.params[1] === 'telegram_api_error')).toBe(true)
  })

  it('asks for a new code when sign-in arrives without a pending login', async () => {
    await signIn('acc1', '12345')
    expect(statusUpdates()[0]).toEqual(['acc1', 'auth_required', expect.stringMatching(/Запросите код повторно/)])
  })

  it('reconnects a live account through TELEGRAM_PROXY by default', async () => {
    process.env.TELEGRAM_PROXY = 'socks5://10.0.0.1:1080'
    await new TelegramManager(() => {}).connect('acc1', encryptSession('session'))
    expect(fake.clientOptions[0]).toMatchObject({ proxy: { ip: '10.0.0.1', port: 1080, socksType: 5 } })
  })

  it('clears a revoked session and stops monitoring instead of reconnecting forever', async () => {
    fake.checkAuthorization.mockResolvedValue(false)
    await new TelegramManager(() => {}).connect('acc1', encryptSession('session'))
    expect(sql.some((s) => s.text.includes('session_encrypted = null') && s.text.includes("'auth_required'"))).toBe(true)
    expect(sql.some((s) => s.text.includes("update telegram_chats set status = 'stopped'"))).toBe(true)
  })

  it('marks the account as error when the stored session cannot be decrypted', async () => {
    await new TelegramManager(() => {}).connect('acc1', 'v1.bad.bad.bad')
    expect(sql.some((s) => s.text.includes("set status = 'error'") && String(s.params[1]).startsWith('Ошибка подключения'))).toBe(true)
  })

  it('connects a valid session and reports it active', async () => {
    const m = new TelegramManager(() => {})
    await m.connect('acc1', encryptSession('session'))
    expect(statusUpdates()).toContainEqual(['acc1', 'active', null])
    expect(m.connectedCount).toBe(1)
  })

  it('reaches an account pinned to another node through that node relay, never directly', async () => {
    process.env.TELEGRAM_PROXY = 'socks5://10.0.0.1:1080'
    fake.node = { node_id: 'eu-1', public_ip: '5.5.5.5', socks_port: 1080, socks_password_encrypted: encryptSession('pw') }
    expect(await accountProxy('acc1')).toMatchObject({ kind: 'socks', ip: '5.5.5.5', port: 1080, username: 'tg', password: 'pw' })
    fake.node = { node_id: 'eu-1', public_ip: null, socks_port: null, socks_password_encrypted: null }
    await expect(accountProxy('acc1')).rejects.toThrow(/не зарегистрировалась/)
  })

  it('lets the node itself connect its own accounts with the host default', async () => {
    process.env.NODE_ID = 'eu-1'
    fake.node = { node_id: 'eu-1', public_ip: '5.5.5.5', socks_port: 1080, socks_password_encrypted: encryptSession('pw') }
    expect(await accountProxy('acc1')).toBeNull()
  })

  it('keeps the account own proxy on every host and refuses to act while it moves between nodes', async () => {
    fake.proxyUrl = 'socks5://7.7.7.7:1080'
    fake.node = { node_id: 'eu-1', public_ip: '5.5.5.5', socks_port: 1080, socks_password_encrypted: encryptSession('pw') }
    expect(await accountProxy('acc1')).toMatchObject({ ip: '7.7.7.7' })
    fake.moving = true
    await expect(accountProxy('acc1')).rejects.toThrow(/переезжает/)
  })

  it('reuses one relay connection for an account on another node', async () => {
    fake.node = { node_id: 'eu-1', public_ip: '5.5.5.5', socks_port: 1080, socks_password_encrypted: encryptSession('pw') }
    const m = new TelegramManager(() => {})
    const { q1 } = await import('../lib/server/db')
    vi.mocked(q1).mockImplementation((async (text: string) => {
      if (text.includes('select node_id from telegram_accounts')) return { node_id: 'eu-1' }
      if (text.includes('left join worker_nodes')) return { proxy_url: null, moving: false, ...fake.node }
      if (text.includes('select session_encrypted, status from')) return { session_encrypted: encryptSession('session'), status: 'active' }
      return null
    }) as unknown as typeof q1)
    const a = await m.clients('acc1')
    const b = await m.clients('acc1')
    expect(a.client).toBe(b.client)
    expect(m.relayCount).toBe(1)
    expect(fake.clientOptions).toHaveLength(1)
    expect(fake.clientOptions[0]).toMatchObject({ proxy: { ip: '5.5.5.5', socksType: 5, username: 'tg' } })
  })
})
