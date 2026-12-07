import 'server-only'
import { randomInt } from 'node:crypto'
import { fetch, type Dispatcher } from 'undici'
import { telegramDispatcher } from './telegram-connect'

/**
 * A pool of free public proxies gathered from several open lists, checked live against my.telegram.org.
 * Free proxies die quickly, so every lookup re-tests candidates and only returns ones that answered just now.
 * Traffic stays TLS-encrypted end to end (CONNECT / SOCKS tunnel), so the proxy cannot read codes or cookies.
 */

export interface PoolProxy {
  url: string
  label: string
  latencyMs: number
}

const LIST_TTL_MS = 10 * 60_000
const CHECK_TIMEOUT_MS = 7_000
const BATCH = 250
const MAX_CANDIDATES = 900

const COMMON_SOURCES: { url: string; protocol?: 'socks5' | 'socks4' | 'http' }[] = [
  { url: 'https://raw.githubusercontent.com/monosans/proxy-list/main/proxies/socks5.txt', protocol: 'socks5' },
  { url: 'https://raw.githubusercontent.com/monosans/proxy-list/main/proxies/http.txt', protocol: 'http' },
  { url: 'https://raw.githubusercontent.com/TheSpeedX/PROXY-List/master/socks5.txt', protocol: 'socks5' },
  { url: 'https://raw.githubusercontent.com/vakhov/fresh-proxy-list/master/socks5.txt', protocol: 'socks5' },
  { url: 'https://raw.githubusercontent.com/vakhov/fresh-proxy-list/master/http.txt', protocol: 'http' },
  { url: 'https://raw.githubusercontent.com/hookzof/socks5_list/master/proxy.txt', protocol: 'socks5' },
]

const countrySource = (cc: string) => `https://raw.githubusercontent.com/proxifly/free-proxy-list/main/proxies/countries/${cc}/data.txt`

/** Longest-prefix match of the phone's calling code to an ISO country, to prefer proxies from the number's country. */
const CALLING_CODES: [string, string][] = [
  ['76', 'KZ'], ['77', 'KZ'], ['7', 'RU'], ['380', 'UA'], ['375', 'BY'], ['998', 'UZ'], ['996', 'KG'], ['992', 'TJ'],
  ['993', 'TM'], ['994', 'AZ'], ['995', 'GE'], ['374', 'AM'], ['373', 'MD'], ['370', 'LT'], ['371', 'LV'], ['372', 'EE'],
  ['1', 'US'], ['44', 'GB'], ['49', 'DE'], ['33', 'FR'], ['39', 'IT'], ['34', 'ES'], ['48', 'PL'], ['90', 'TR'],
  ['91', 'IN'], ['62', 'ID'], ['55', 'BR'], ['52', 'MX'], ['84', 'VN'], ['66', 'TH'], ['63', 'PH'], ['20', 'EG'],
  ['234', 'NG'], ['98', 'IR'], ['971', 'AE'], ['966', 'SA'], ['972', 'IL'], ['31', 'NL'], ['86', 'CN'], ['81', 'JP'],
  ['82', 'KR'], ['420', 'CZ'], ['40', 'RO'], ['359', 'BG'], ['36', 'HU'], ['43', 'AT'], ['41', 'CH'], ['46', 'SE'],
  ['47', 'NO'], ['358', 'FI'], ['45', 'DK'], ['32', 'BE'], ['351', 'PT'], ['30', 'GR'], ['54', 'AR'], ['57', 'CO'],
  ['56', 'CL'], ['51', 'PE'], ['58', 'VE'], ['60', 'MY'], ['65', 'SG'], ['92', 'PK'], ['880', 'BD'], ['27', 'ZA'],
]

export function phoneCountry(phone: string) {
  const digits = phone.replace(/\D/g, '')
  let best: [string, string] | null = null
  for (const entry of CALLING_CODES) if (digits.startsWith(entry[0]) && (!best || entry[0].length > best[0].length)) best = entry
  return best?.[1] ?? null
}

const listCache = new Map<string, { at: number; urls: string[] }>()

/** Downloads one list and normalises lines to protocol://host:port; failures just yield an empty list. */
async function loadSource(url: string, protocol?: string): Promise<string[]> {
  const cached = listCache.get(url)
  if (cached && Date.now() - cached.at < LIST_TTL_MS) return cached.urls
  let urls: string[] = []
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(8_000) })
    if (res.ok) {
      urls = (await res.text())
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean)
        .map((line) => (line.includes('://') ? line : protocol ? `${protocol}://${line}` : ''))
        .filter((line) => /^(socks[45]|https?):\/\/[\w.-]+:\d{2,5}$/i.test(line))
    }
  } catch (err) {
    console.error('[free-proxies] list failed', url, err instanceof Error ? err.message : err)
  }
  if (urls.length) listCache.set(url, { at: Date.now(), urls })
  return urls
}

function shuffle<T>(items: T[]) {
  for (let i = items.length - 1; i > 0; i--) {
    const j = randomInt(i + 1)
    ;[items[i], items[j]] = [items[j], items[i]]
  }
  return items
}

/** Country-matched proxies first, then the rest; one per /24 so a dead subnet does not eat the whole batch. */
async function candidates(country: string | null, exclude: Set<string>) {
  const [local, ...common] = await Promise.all([
    country ? loadSource(countrySource(country)) : Promise.resolve([]),
    ...COMMON_SOURCES.map((s) => loadSource(s.url, s.protocol)),
  ])
  const seenSubnets = new Set<string>()
  const out: { url: string; country: string | null }[] = []
  const add = (url: string, cc: string | null) => {
    if (exclude.has(url) || out.length >= MAX_CANDIDATES) return
    const host = new URL(url).hostname
    const subnet = host.split('.').slice(0, 3).join('.')
    if (seenSubnets.has(subnet)) return
    seenSubnets.add(subnet)
    out.push({ url, country: cc })
  }
  for (const url of shuffle([...local])) add(url, country)
  for (const url of shuffle(common.flat())) add(url, null)
  return out
}

/** All my.telegram.org traffic, with or without a proxy, goes to the pinned Telegram IP. */
export function proxyDispatcher(proxyUrl: string | null, timeoutMs: number): Dispatcher {
  return telegramDispatcher(proxyUrl, timeoutMs)
}

/** Resolves to the latency when the proxy fetched the real my.telegram.org login page, otherwise null. */
async function check(proxyUrl: string): Promise<number | null> {
  const started = Date.now()
  const dispatcher = proxyDispatcher(proxyUrl, CHECK_TIMEOUT_MS)
  // SOCKS handshakes can ignore the abort signal, so a hard timer guarantees the check ends.
  const hardStop = new Promise<null>((resolve) => setTimeout(() => resolve(null), CHECK_TIMEOUT_MS + 1_500))
  const attempt = (async () => {
    try {
      const res = await fetch('https://my.telegram.org/auth', {
        dispatcher,
        headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Safari/537.36' },
        signal: AbortSignal.timeout(CHECK_TIMEOUT_MS),
      })
      const text = await res.text()
      return res.status === 200 && text.includes('<title>Authorization') ? Date.now() - started : null
    } catch {
      return null
    }
  })()
  const result = await Promise.race([attempt, hardStop])
  void dispatcher.destroy().catch(() => {})
  return result
}

function label(url: string, country: string | null) {
  const u = new URL(url)
  const kind = u.protocol.startsWith('socks') ? u.protocol.replace(':', '').toUpperCase() : 'HTTP'
  return `бесплатный ${kind}${country ? ` · ${country}` : ''} · ${u.hostname}:${u.port}`
}

/**
 * Finds `want` proxies that can reach my.telegram.org right now, testing candidates in parallel batches
 * and stopping as soon as enough answered or the deadline passes.
 */
export async function findWorkingProxies(opts: { phone: string; want?: number; exclude?: Iterable<string>; deadlineMs?: number }): Promise<PoolProxy[]> {
  const want = opts.want ?? 5
  const deadline = Date.now() + (opts.deadlineMs ?? 45_000)
  const country = phoneCountry(opts.phone)
  const list = await candidates(country, new Set(opts.exclude ?? []))
  const found: PoolProxy[] = []

  for (let i = 0; i < list.length && found.length < want && Date.now() < deadline; i += BATCH) {
    const batch = list.slice(i, i + BATCH)
    await new Promise<void>((resolve) => {
      let pending = batch.length
      if (!pending) return resolve()
      for (const c of batch) {
        void check(c.url).then((latency) => {
          // Same-country proxies get a large bonus so they are used before faster foreign ones.
          if (latency !== null && found.length < want) found.push({ url: c.url, label: label(c.url, c.country), latencyMs: latency - (c.country ? 60_000 : 0) })
          pending -= 1
          if (found.length >= want || pending === 0) resolve()
        })
      }
    })
  }

  console.log('[free-proxies] found', found.length, 'of', list.length, 'candidates', country ? `(country ${country})` : '')
  return found.sort((a, b) => a.latencyMs - b.latencyMs)
}
