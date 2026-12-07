import net from 'node:net'
import type { AddressInfo } from 'node:net'
import { SocksClient } from 'socks'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { type RelaySession, isTelegramAddress, startRelay } from '../worker/socks-relay'

let echo: net.Server
let relay: net.Server
let open: net.Server
const port = (s: net.Server) => (s.address() as AddressInfo).port
const sessions: RelaySession[] = []
const nextSession = async () => {
  const start = sessions.length
  for (let i = 0; i < 100 && sessions.length === start; i++) await new Promise((r) => setTimeout(r, 20))
  return sessions[start]
}

beforeAll(async () => {
  echo = net.createServer((s) => s.pipe(s)).listen(0, '127.0.0.1')
  relay = startRelay({
    port: 0,
    host: '127.0.0.1',
    username: 'tg',
    password: 'secret',
    allowedClients: [],
    allowDestination: (ip) => ip === '127.0.0.1',
    onSession: (s) => sessions.push(s),
  })
  open = startRelay({ port: 0, host: '127.0.0.1', username: 'tg', password: 'secret', allowedClients: [], onSession: (s) => sessions.push(s) })
  await Promise.all([echo, relay, open].map((s) => new Promise((r) => (s.listening ? r(null) : s.once('listening', r)))))
})
afterAll(() => [echo, relay, open].forEach((s) => s.close()))

const connect = (proxyPort: number, password: string) =>
  SocksClient.createConnection({
    proxy: { host: '127.0.0.1', port: proxyPort, type: 5, userId: 'tg', password },
    command: 'connect',
    destination: { host: '127.0.0.1', port: port(echo) },
    timeout: 3000,
  })

describe('node SOCKS5 relay', () => {
  it('knows Telegram data centers and nothing else', () => {
    expect(isTelegramAddress('149.154.167.51')).toBe(true)
    expect(isTelegramAddress('91.108.56.130')).toBe(true)
    expect(isTelegramAddress('2001:67c:4e8:f002::a')).toBe(true)
    expect(isTelegramAddress('8.8.8.8')).toBe(false)
    expect(isTelegramAddress('127.0.0.1')).toBe(false)
  })

  it('relays bytes both ways after authentication and reports the session', async () => {
    const { socket } = await connect(port(relay), 'secret')
    const got = new Promise<string>((r) => socket.once('data', (d) => r(d.toString())))
    socket.write('ping')
    expect(await got).toBe('ping')
    const reported = nextSession()
    socket.destroy()
    const s = await reported
    expect(s.outcome).toBe('ok')
    expect(s.destination).toBe(`127.0.0.1:${port(echo)}`)
    expect(s.bytesUp).toBe(4)
    expect(s.bytesDown).toBe(4)
  })

  it('rejects a wrong password and reports why', async () => {
    const reported = nextSession()
    await expect(connect(port(relay), 'nope')).rejects.toThrow()
    expect((await reported).outcome).toBe('auth_failed')
  })

  it('refuses destinations outside Telegram and reports it', async () => {
    const reported = nextSession()
    await expect(connect(port(open), 'secret')).rejects.toThrow()
    const s = await reported
    expect(s.outcome).toBe('blocked_destination')
    expect(s.destination).toBe(`127.0.0.1:${port(echo)}`)
  })

  it('reports a client that drops before the handshake', async () => {
    const reported = nextSession()
    const c = net.connect(port(relay), '127.0.0.1')
    await new Promise((r) => c.once('connect', r))
    c.destroy()
    expect((await reported).outcome).toBe('handshake_failed')
  })
})

import { JOURNAL_THROTTLE_MS, resetNodeLogThrottle, takeJournalSlot } from '../lib/runtime/node-log'

describe('node log throttling', () => {
  it('lets one entry per problem through each window and counts the repeats', () => {
    resetNodeLogThrottle()
    expect(takeJournalSlot('eu-1|relay|x', 0)).toBe(0)
    expect(takeJournalSlot('eu-1|relay|x', 1000)).toBeNull()
    expect(takeJournalSlot('eu-1|relay|x', 2000)).toBeNull()
    expect(takeJournalSlot('eu-2|relay|x', 2000)).toBe(0)
    expect(takeJournalSlot('eu-1|relay|x', JOURNAL_THROTTLE_MS + 1)).toBe(2)
  })
})

import { planDistribution } from '../lib/api/nodes'

describe('distributing accounts over nodes', () => {
  it('fills nodes of different sizes evenly and respects their limits', () => {
    const plan = planDistribution(
      [
        { id: 'a', assigned: 0, max: 100 },
        { id: 'b', assigned: 50, max: 100 },
        { id: 'c', assigned: 0, max: 0 },
      ],
      Array.from({ length: 160 }, (_, i) => `acc${i}`),
    )
    const count = (id: string) => [...plan.values()].filter((n) => n === id).length
    expect(count('a')).toBe(100)
    expect(count('b')).toBe(50)
    expect(count('c')).toBe(0)
    expect(plan.size).toBe(150)
  })
})
