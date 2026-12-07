import 'server-only'
import { randomInt } from 'node:crypto'
import { fetch, type Dispatcher } from 'undici'
import { ServiceError } from '../api/service'
import { findWorkingProxies, proxyDispatcher } from './free-proxies'
import { MY_TELEGRAM_IP } from './telegram-connect'
import { agentOnline, relayRequest } from '../server/local-agent'

/**
 * Screen-scrapes my.telegram.org (it has no public API) with the same requests its own pages make, keeping the
 * full cookie session like a browser does. Telegram refuses to create apps from datacenter IPs, so requests go
 * through a proxy: one the user entered, the account's own, or — by default — free public proxies that are
 * tested live and rotated until one gets through.
 */
const BASE = 'https://my.telegram.org'
const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Safari/537.36'
const TIMEOUT_MS = 25_000
const FREE_TIMEOUT_MS = 15_000
const CREATE_ATTEMPTS = ['desktop', 'android', 'other'] as const
/** Keeps the whole confirm step inside the route's 300 s limit. */
const CONFIRM_BUDGET_MS = 230_000

export interface WebProxy {
  url: string
  label: string
  free?: boolean
}

/** Accepts socks5://, socks4://, http:// and https:// proxy URLs (MTProxy cannot carry web traffic). */
export function parseWebProxy(raw: string, field = 'apiProxy'): WebProxy {
  let url: URL
  try {
    url = new URL(raw.trim())
  } catch {
    throw new ServiceError('Не удалось разобрать прокси. Пример: socks5://логин:пароль@1.2.3.4:1080', field)
  }
  const protocol = url.protocol.replace(':', '').toLowerCase()
  if (!['socks5', 'socks', 'socks4', 'http', 'https'].includes(protocol)) {
    throw new ServiceError('Для my.telegram.org нужен SOCKS5- или HTTP-прокси (MTProxy не подходит)', field)
  }
  if (!url.hostname || !url.port) throw new ServiceError('Укажите хост и порт прокси', field)
  const kind = protocol.startsWith('socks') ? (protocol === 'socks4' ? 'SOCKS4' : 'SOCKS5') : protocol.toUpperCase()
  return { url: url.toString(), label: `${kind} · ${url.hostname}:${url.port}` }
}

/** The proxy (or the network path to it) failed — as opposed to my.telegram.org answering with an error. */
class ProxyNetworkError extends ServiceError {}

const tooMany = 'my.telegram.org временно ограничил попытки для этого номера. Подождите 30–60 минут без новых запросов кода и повторите.'

class Session {
  readonly cookies = new Map<string, string>()
  private readonly dispatcher: Dispatcher
  private readonly timeoutMs: number

  constructor(
    readonly proxy: WebProxy | null,
    cookies?: Record<string, string> | Map<string, string>,
    /** Send requests through the user's local agent (home IP) instead of from the server. */
    readonly viaAgent = false,
  ) {
    this.timeoutMs = proxy?.free ? FREE_TIMEOUT_MS : TIMEOUT_MS
    this.dispatcher = proxyDispatcher(proxy?.url ?? null, this.timeoutMs)
    for (const [k, v] of cookies instanceof Map ? cookies : Object.entries(cookies ?? {})) this.cookies.set(k, v)
  }

  get routeLabel() {
    return this.viaAgent ? 'агент на вашем компьютере' : (this.proxy?.label ?? 'direct')
  }

  close() {
    void this.dispatcher.destroy().catch(() => {})
  }

  async request(path: string, init: { method?: 'GET' | 'POST'; form?: Record<string, string>; referer?: string; html?: boolean } = {}) {
    const headers: Record<string, string> = {
      'User-Agent': USER_AGENT,
      'Accept-Language': 'ru-RU,ru;q=0.9,en-US;q=0.8,en;q=0.7',
      Accept: init.html ? 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8' : 'application/json, text/javascript, */*; q=0.01',
      Referer: init.referer ?? `${BASE}/auth`,
    }
    if (init.form) {
      headers['Content-Type'] = 'application/x-www-form-urlencoded; charset=UTF-8'
      headers['X-Requested-With'] = 'XMLHttpRequest'
      headers.Origin = BASE
    }
    if (this.cookies.size) headers.Cookie = [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; ')
    const method = init.method ?? (init.form ? 'POST' : 'GET')
    const body = init.form ? new URLSearchParams(init.form).toString() : undefined
    if (this.viaAgent) {
      let relayed: Awaited<ReturnType<typeof relayRequest>>
      try {
        relayed = await relayRequest({ method, path, headers, body }, 40_000)
      } catch (err) {
        const reason = err instanceof Error ? err.message : String(err)
        console.error('[my-telegram] agent request failed', path, reason)
        throw new ProxyNetworkError(`Локальный агент: ${reason}. Проверьте, что окно Терминала с агентом открыто и интернет работает.`)
      }
      this.applyCookies(relayed.setCookies)
      return { status: relayed.status, text: relayed.text }
    }
    const run = async () => {
      const res = await fetch(`${BASE}${path}`, {
        method,
        headers,
        body,
        redirect: 'manual',
        dispatcher: this.dispatcher,
        signal: AbortSignal.timeout(this.timeoutMs),
      })
      return { res, text: (await res.text()).trim() }
    }
    let out: Awaited<ReturnType<typeof run>>
    try {
      // SOCKS handshakes can ignore the abort signal, so a hard timer guarantees the request ends.
      out = await Promise.race([
        run(),
        new Promise<never>((_, reject) => setTimeout(() => reject(new Error('timeout')), this.timeoutMs + 2_000)),
      ])
    } catch (err) {
      const reason = err instanceof Error ? (err.cause instanceof Error ? err.cause.message : err.message) : String(err)
      console.error('[my-telegram] request failed', path, this.proxy?.label ?? 'direct', reason)
      throw new ProxyNetworkError(
        this.proxy
          ? `Не удалось подключиться к my.telegram.org через ${this.proxy.label}: ${reason}`
          : 'my.telegram.org не отвечает. Повторите через минуту.',
        this.proxy && !this.proxy.free ? 'apiProxy' : undefined,
      )
    }
    this.applyCookies(out.res.headers.getSetCookie())
    return { status: out.res.status, text: out.text }
  }

  private applyCookies(setCookies: string[]) {
    for (const c of setCookies) {
      const m = c.match(/^\s*([^=;\s]+)=([^;]*)/)
      if (!m) continue
      if (!m[2] || m[2] === 'deleted') this.cookies.delete(m[1])
      else this.cookies.set(m[1], m[2])
    }
  }
}

interface Ticket {
  h: string
  c: Record<string, string>
  /** Free proxy the code was requested through, plus spare working ones for later steps. */
  p?: WebProxy
  s?: WebProxy[]
  /** The code was requested through the local agent, so the confirm step must use it too (same IP). */
  a?: 1
}

/** The opaque value handed to the browser between "send code" and "confirm". */
function encodeTicket(t: Ticket) {
  return Buffer.from(JSON.stringify(t)).toString('base64url')
}

function asFreeProxy(v: unknown): WebProxy | null {
  if (!v || typeof v !== 'object') return null
  const { url, label } = v as Record<string, unknown>
  if (typeof url !== 'string' || typeof label !== 'string') return null
  try {
    return { ...parseWebProxy(url), label: label.slice(0, 120), free: true }
  } catch {
    return null
  }
}

function decodeTicket(ticket: string): Ticket {
  try {
    const v = JSON.parse(Buffer.from(ticket, 'base64url').toString('utf8'))
    if (typeof v?.h === 'string' && v.h && v.c && typeof v.c === 'object') {
      const spares = Array.isArray(v.s) ? v.s.map(asFreeProxy).filter((p: WebProxy | null): p is WebProxy => !!p).slice(0, 8) : []
      return { h: v.h, c: v.c, p: asFreeProxy(v.p) ?? undefined, s: spares, a: v.a === 1 ? 1 : undefined }
    }
  } catch {}
  throw new ServiceError('Сначала запросите код', 'apiCode')
}

async function requestCode(s: Session, phone: string) {
  await s.request('/auth', { html: true, referer: `${BASE}/` })
  const { status, text } = await s.request('/auth/send_password', { form: { phone } })
  if (/too many tries/i.test(text)) throw new ServiceError(tooMany, 'apiCode')
  let randomHash: unknown = null
  try {
    randomHash = (JSON.parse(text) as { random_hash?: unknown }).random_hash
  } catch {}
  if (typeof randomHash !== 'string' || !randomHash) {
    console.error('[my-telegram] unexpected send_password response', s.proxy?.label ?? 'direct', status, text.slice(0, 200))
    // A proxy that returns its own error page is just a broken proxy; my.telegram.org's own errors are short text.
    if (s.proxy?.free && (status >= 400 || /<html/i.test(text))) throw new ProxyNetworkError('Прокси вернул чужую страницу')
    throw new ServiceError(
      /invalid phone/i.test(text)
        ? 'my.telegram.org не принял номер: проверьте, что на нём зарегистрирован Telegram'
        : `my.telegram.org не отправил код (ответ: ${text.slice(0, 80) || status}). Повторите через минуту.`,
      'phone',
    )
  }
  return randomHash
}

/**
 * Requests the my.telegram.org code. With 'auto' it walks through live-tested free proxies until one delivers the
 * request, and keeps the other working ones in the ticket as spares for the confirm step.
 */
export async function sendMyTelegramCode(phone: string, proxy: WebProxy | null | 'auto'): Promise<{ ticket: string; via: string }> {
  if (proxy !== 'auto') {
    const viaAgent = !proxy && (await agentOnline().catch(() => false))
    const s = new Session(proxy, undefined, viaAgent)
    try {
      const h = await requestCode(s, phone)
      return {
        ticket: encodeTicket({ h, c: Object.fromEntries(s.cookies), a: viaAgent ? 1 : undefined }),
        via: viaAgent ? 'через агент на вашем компьютере' : (proxy?.label ?? `напрямую с сервера · ${MY_TELEGRAM_IP}`),
      }
    } finally {
      s.close()
    }
  }

  const pool = (await findWorkingProxies({ phone, want: 5, deadlineMs: 35_000 })).map((p) => ({ url: p.url, label: p.label, free: true }))
  for (let i = 0; i < pool.length; i++) {
    const s = new Session(pool[i])
    try {
      const h = await requestCode(s, phone)
      return { ticket: encodeTicket({ h, c: Object.fromEntries(s.cookies), p: pool[i], s: pool.slice(i + 1) }), via: pool[i].label }
    } catch (err) {
      if (!(err instanceof ProxyNetworkError)) throw err
    } finally {
      s.close()
    }
  }
  throw new ServiceError('Не нашлось ни одного живого бесплатного прокси до my.telegram.org. Списки обновляются каждые несколько минут — нажмите «Получить код» ещё раз.')
}

function parseCredentials(html: string) {
  const id = html.match(/for="app_id"[\s\S]*?<strong>\s*(\d+)\s*<\/strong>/)?.[1]
  const hash = html.match(/for="app_hash"[\s\S]*?>\s*([0-9a-f]{32})\s*</i)?.[1]
  return id && hash ? { apiId: Number(id), apiHash: hash.toLowerCase() } : null
}

function decodeEntities(s: string) {
  return s.replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#0?39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>')
}

const WORDS_A = ['Amber', 'Cedar', 'Harbor', 'Lumen', 'Maple', 'Nimbus', 'Orbit', 'Pine', 'Quartz', 'Willow', 'Coral', 'Delta']
const WORDS_B = ['Notes', 'Desk', 'Reader', 'Board', 'Studio', 'Mate', 'Kit', 'Pad', 'Flow', 'Lab']

/** Telegram rejects generic or trademark-like names, so each attempt uses a fresh, ordinary-looking one. */
function appName() {
  const a = WORDS_A[randomInt(WORDS_A.length)]
  const b = WORDS_B[randomInt(WORDS_B.length)]
  const n = randomInt(100, 9999)
  return { title: `${a} ${b}`, shortname: `${a}${b}${n}`.toLowerCase().slice(0, 32) }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

class SessionLost extends Error {}

async function appsPage(s: Session) {
  const page = await s.request('/apps', { html: true, referer: `${BASE}/` })
  if (page.status >= 300 && page.status < 400) throw new SessionLost()
  return page.text
}

/** Reads the app or tries to create it through one session. Returns credentials, or null when Telegram refused. */
async function readOrCreate(s: Session, platforms: readonly string[], log: string[]) {
  let html = await appsPage(s)
  const existing = parseCredentials(html)
  if (existing) return { ...existing, created: false }
  for (const platform of platforms) {
    const createHash = html.match(/<input[^>]*name="hash"[^>]*value="([^"]+)"/)?.[1]
    if (!createHash) {
      console.error('[my-telegram] apps page has neither credentials nor create form', html.slice(0, 300))
      return null
    }
    const name = appName()
    const res = await s.request('/apps/create', {
      form: { hash: decodeEntities(createHash), app_title: name.title, app_shortname: name.shortname, app_url: '', app_platform: platform, app_desc: '' },
      referer: `${BASE}/apps`,
    })
    log.push(`${s.proxy?.label ?? 'direct'} ${platform}: ${res.status} ${res.text.slice(0, 40) || '(пусто)'}`)
    // The site sometimes reports ERROR even though the app was saved, so always re-read the page.
    await sleep(1500)
    html = await appsPage(s)
    const created = parseCredentials(html)
    if (created) return { ...created, created: true }
  }
  return null
}

/**
 * Logs in with the code and returns the account's application, creating it if needed. In free-proxy mode a
 * refusal or a dead proxy moves on to the next working proxy with the same logged-in cookies, and fresh proxies
 * are fetched when the spares run out — the one-time code is never wasted on a single bad IP.
 */
export async function fetchMyTelegramApp(phone: string, ticket: string, code: string, explicit: WebProxy | null) {
  const started = Date.now()
  const t = decodeTicket(ticket)
  const free = !explicit && !!t.p
  const route: (WebProxy | null)[] = explicit ? [explicit] : t.p ? [t.p, ...(t.s ?? [])] : [null]
  const tried = new Set<string>()
  const viaAgent = !explicit && t.a === 1
  if (viaAgent && !(await agentOnline())) {
    throw new ServiceError('Код запрашивался через агент на вашем компьютере, но он сейчас не в сети. Запустите его снова и нажмите «Подтвердить».', 'apiCode')
  }

  let session: Session | null = null
  let login: { status: number; text: string } | null = null
  while (route.length && !session) {
    const proxy = route.shift() ?? null
    if (proxy) tried.add(proxy.url)
    const s = new Session(proxy, t.c, viaAgent)
    try {
      login = await s.request('/auth/login', { form: { phone, random_hash: t.h, password: code, remember: '1' } })
      session = s
    } catch (err) {
      s.close()
      if (!(err instanceof ProxyNetworkError) || !free || !route.length) throw err
    }
  }
  if (!session || !login) throw new ServiceError('Не удалось войти на my.telegram.org. Запросите код ещё раз.', 'apiCode')

  if (/invalid confirmation code/i.test(login.text)) throw new ServiceError('Неверный код. Скопируйте его из сообщения Telegram целиком — он из букв и цифр.', 'apiCode')
  if (/too many tries/i.test(login.text)) throw new ServiceError(tooMany, 'apiCode')
  if (login.text !== 'true' || !session.cookies.has('stel_token')) {
    console.error('[my-telegram] unexpected login response', login.status, login.text.slice(0, 200))
    session.close()
    throw new ServiceError('Код устарел или уже использован. Запросите новый.', 'apiCode')
  }

  const cookies = new Map(session.cookies)
  const log: string[] = []
  let current: Session | null = session
  // From a home IP refusals are usually transient, so the agent gets a second round of attempts.
  let platforms: readonly string[] = viaAgent ? [...CREATE_ATTEMPTS, ...CREATE_ATTEMPTS] : CREATE_ATTEMPTS
  let refilled = false

  while (current) {
    try {
      const result = await readOrCreate(current, platforms, log)
      if (result) return result
    } catch (err) {
      if (err instanceof SessionLost) {
        console.error('[my-telegram] login session not accepted via', current.proxy?.label ?? 'direct')
        if (current === session) throw new ServiceError('my.telegram.org сбросил вход. Запросите код ещё раз.', 'apiCode')
      } else if (!(err instanceof ProxyNetworkError)) {
        throw err
      }
    } finally {
      for (const [k, v] of current.cookies) cookies.set(k, v)
      current.close()
    }
    current = null
    if (!free || Date.now() - started > CONFIRM_BUDGET_MS) break

    if (!route.length && !refilled) {
      refilled = true
      const fresh = await findWorkingProxies({ phone, want: 6, exclude: tried, deadlineMs: 40_000 })
      route.push(...fresh.map((p) => ({ url: p.url, label: p.label, free: true })))
    }
    const next = route.shift()
    if (next) {
      tried.add(next.url)
      current = new Session(next, cookies)
      // Each extra IP gets one quick attempt so many IPs fit into the time budget.
      platforms = [CREATE_ATTEMPTS[randomInt(CREATE_ATTEMPTS.length)]]
    }
  }

  console.error('[my-telegram] app create failed', `tried ${tried.size || 1} IP`, log.join(' | '))
  throw new ServiceError(
    viaAgent
      ? 'Telegram ответил ERROR даже с вашего IP. Проверьте, что на компьютере выключен VPN, и повторите через 10–15 минут. Если номер зарегистрирован недавно, Telegram может не давать создать приложение первые сутки.'
      : free
        ? `Telegram отклонил создание приложения со всех ${tried.size} бесплатных прокси, что удалось найти. Запросите код ещё раз.`
        : explicit
          ? `Telegram отклонил создание приложения через ${explicit.label}. Нужен резидентный прокси той же страны, что и номер, или оставьте поле пустым и запустите агент на своём компьютере.`
          : `Telegram ответил ERROR: с IP сервера приложения не создаются. Запустите агент на своём компьютере (блок выше) — тогда запросы пойдут с вашего домашнего IP.`,
    viaAgent || free ? 'apiCode' : explicit ? 'apiProxy' : 'apiManual',
  )
}
