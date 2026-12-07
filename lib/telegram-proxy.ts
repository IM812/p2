/**
 * Parses Telegram proxy links into the shape GramJS expects. Shared by the API (validation) and the Worker (connection).
 *
 * Supported:
 *   tg://proxy?server=HOST&port=PORT&secret=SECRET        (MTProxy)
 *   https://t.me/proxy?server=HOST&port=PORT&secret=SECRET (MTProxy)
 *   socks5://[user:pass@]HOST:PORT, socks4://HOST:PORT     (SOCKS)
 */

export type ParsedProxy =
  | { kind: 'mtproto'; ip: string; port: number; secret: string; MTProxy: true; timeout: number }
  | { kind: 'socks'; ip: string; port: number; socksType: 4 | 5; username?: string; password?: string; timeout: number }

export class ProxyParseError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ProxyParseError'
  }
}

const TIMEOUT_SECONDS = 10

function parsePort(raw: string | null) {
  const port = Number(raw)
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new ProxyParseError('Некорректный порт прокси')
  return port
}

function parseHost(raw: string | null) {
  const host = (raw ?? '').trim().replace(/^\[|\]$/g, '')
  if (!host || /[\s/?#@]/.test(host)) throw new ProxyParseError('Некорректный адрес сервера прокси')
  return host
}

/** Returns the secret as hex. GramJS accepts 16 bytes, or 17 bytes prefixed with 0xdd (random padding). */
function normalizeSecret(raw: string | null) {
  const s = (raw ?? '').trim()
  if (!s) throw new ProxyParseError('В ссылке MTProxy нет параметра secret')
  const bytes = /^[0-9a-f]+$/i.test(s) && s.length % 2 === 0 ? Buffer.from(s, 'hex') : Buffer.from(s.replace(/-/g, '+').replace(/_/g, '/'), 'base64')
  if (bytes[0] === 0xee) {
    throw new ProxyParseError('Секреты Fake TLS (начинаются с «ee») не поддерживаются клиентом GramJS. Используйте секрет без префикса или с префиксом «dd», либо SOCKS5-прокси.')
  }
  if (bytes.length === 16 || (bytes.length === 17 && bytes[0] === 0xdd)) return bytes.toString('hex')
  throw new ProxyParseError('Некорректный secret MTProxy: ожидается 16 байт (32 hex-символа) или «dd» + 32 hex-символа')
}

export function parseProxyUrl(input: string): ParsedProxy {
  const raw = input.trim()
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    throw new ProxyParseError('Не удалось разобрать ссылку прокси. Пример: tg://proxy?server=1.2.3.4&port=443&secret=…')
  }
  const protocol = url.protocol.toLowerCase()

  const isTgLink = protocol === 'tg:' && (url.hostname === 'proxy' || url.pathname.replace(/^\/+/, '') === 'proxy')
  const isWebLink = (protocol === 'https:' || protocol === 'http:') && /^(www\.)?(t\.me|telegram\.me)$/i.test(url.hostname) && url.pathname.replace(/\/+$/, '') === '/proxy'
  if (isTgLink || isWebLink) {
    return {
      kind: 'mtproto',
      ip: parseHost(url.searchParams.get('server')),
      port: parsePort(url.searchParams.get('port')),
      secret: normalizeSecret(url.searchParams.get('secret')),
      MTProxy: true,
      timeout: TIMEOUT_SECONDS,
    }
  }

  if (protocol === 'tg:' && url.hostname === 'socks') {
    throw new ProxyParseError('Ссылки tg://socks не поддерживаются, укажите прокси в виде socks5://логин:пароль@хост:порт')
  }

  if (protocol === 'socks5:' || protocol === 'socks4:' || protocol === 'socks:') {
    return {
      kind: 'socks',
      ip: parseHost(url.hostname),
      port: parsePort(url.port),
      socksType: protocol === 'socks4:' ? 4 : 5,
      username: url.username ? decodeURIComponent(url.username) : undefined,
      password: url.password ? decodeURIComponent(url.password) : undefined,
      timeout: TIMEOUT_SECONDS,
    }
  }

  throw new ProxyParseError('Неподдерживаемый тип прокси. Используйте tg://proxy?…, https://t.me/proxy?… или socks5://…')
}

/** Safe-to-display description: never includes the secret or credentials. */
export function describeProxy(p: ParsedProxy) {
  return p.kind === 'mtproto' ? `MTProxy · ${p.ip}:${p.port}` : `SOCKS${p.socksType} · ${p.ip}:${p.port}`
}

/** Stable identity for "did the effective proxy change?" checks. */
export function proxyKey(p: ParsedProxy | null) {
  if (!p) return 'direct'
  return p.kind === 'mtproto' ? `mt:${p.ip}:${p.port}:${p.secret}` : `s${p.socksType}:${p.ip}:${p.port}:${p.username ?? ''}:${p.password ?? ''}`
}

/** GramJS `proxy` option, without our `kind` discriminator. */
export function toGramProxy(p: ParsedProxy) {
  if (p.kind === 'mtproto') return { ip: p.ip, port: p.port, secret: p.secret, MTProxy: true as const, timeout: p.timeout }
  return { ip: p.ip, port: p.port, socksType: p.socksType, username: p.username, password: p.password, timeout: p.timeout }
}
