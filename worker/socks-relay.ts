import { timingSafeEqual } from 'node:crypto'
import net from 'node:net'

/**
 * Minimal SOCKS5 server (RFC 1928 CONNECT + RFC 1929 username/password) on a node, so the primary worker acts for the
 * node's accounts from the node's IP. It is not a general proxy: only Telegram data centers are reachable, and only
 * from the allowed client IPs (ufw enforces the same at the firewall).
 */

// https://core.telegram.org/resources/cidr.txt
const TELEGRAM_V4 = ['91.108.56.0/22', '91.108.4.0/22', '91.108.8.0/22', '91.108.16.0/22', '91.108.12.0/22', '149.154.160.0/20', '91.105.192.0/23', '91.108.20.0/22', '185.76.151.0/24', '95.161.64.0/20']
const TELEGRAM_V6 = ['2001:b28:f23d::/48', '2001:b28:f23f::/48', '2001:67c:4e8::/48', '2001:b28:f23c::/48', '2a0a:f280::/32']

const telegram = new net.BlockList()
for (const c of TELEGRAM_V4) telegram.addSubnet(c.split('/')[0], Number(c.split('/')[1]), 'ipv4')
for (const c of TELEGRAM_V6) telegram.addSubnet(c.split('/')[0], Number(c.split('/')[1]), 'ipv6')

export const isTelegramAddress = (ip: string) => {
  const family = net.isIP(ip)
  return family === 4 ? telegram.check(ip, 'ipv4') : family === 6 ? telegram.check(ip, 'ipv6') : false
}

const normalizeClientIp = (ip: string | undefined) => (ip ?? '').replace(/^::ffff:/, '')

export interface RelayOptions {
  port: number
  host?: string
  username: string
  password: string
  /** Empty — any client IP (the firewall still applies). */
  allowedClients: string[]
  /** Destination filter; Telegram data centers only unless a test overrides it. */
  allowDestination?: (ip: string) => boolean
  log?: (line: string) => void
  /** Called once per client connection when it closes, whatever the outcome. */
  onSession?: (s: RelaySession) => void
}

export type RelayOutcome =
  | 'ok'
  | 'refused_client'
  | 'auth_failed'
  | 'blocked_destination'
  | 'unsupported'
  | 'upstream_failed'
  | 'handshake_timeout'
  | 'handshake_failed'

export interface RelaySession {
  client: string
  destination: string | null
  outcome: RelayOutcome
  error: string | null
  durationMs: number
  /** Bytes from the primary worker to Telegram, and back. */
  bytesUp: number
  bytesDown: number
}

interface SessionState {
  destination: string | null
  outcome: RelayOutcome | null
  error: string | null
  upstream: net.Socket | null
}

const HANDSHAKE_TIMEOUT_MS = 10_000

function safeEqual(a: string, b: string) {
  const x = Buffer.from(a)
  const y = Buffer.from(b)
  return x.length === y.length && timingSafeEqual(x, y)
}

/** Reads exactly n bytes from the socket during the handshake. */
function reader(socket: net.Socket) {
  let buf = Buffer.alloc(0)
  let wake: (() => void) | null = null
  let failed: Error | null = null
  socket.on('data', (chunk) => {
    buf = Buffer.concat([buf, chunk])
    wake?.()
  })
  const fail = (err: Error) => {
    failed = err
    wake?.()
  }
  socket.once('error', fail)
  socket.once('close', () => fail(new Error('closed')))
  const read = async (n: number): Promise<Buffer> => {
    while (buf.length < n) {
      if (failed) throw failed
      await new Promise<void>((resolve) => (wake = resolve))
      wake = null
    }
    const out = buf.subarray(0, n)
    buf = buf.subarray(n)
    return out
  }
  /** Stops buffering and hands back what arrived after the handshake. */
  const detach = () => {
    socket.removeAllListeners('data')
    const rest = buf
    buf = Buffer.alloc(0)
    return rest
  }
  return { read, detach }
}

async function handle(socket: net.Socket, opts: RelayOptions, state: SessionState) {
  const { read, detach } = reader(socket)
  const reply = (code: number) => socket.end(Buffer.from([0x05, code, 0x00, 0x01, 0, 0, 0, 0, 0, 0]))
  const fail = (outcome: RelayOutcome, error: string) => {
    state.outcome = outcome
    state.error = error
  }

  const [ver, nMethods] = await read(2)
  if (ver !== 0x05) {
    fail('unsupported', `not a SOCKS5 client (version byte ${ver})`)
    return void socket.destroy()
  }
  const methods = await read(nMethods)
  if (!methods.includes(0x02)) {
    fail('auth_failed', 'client offered no username/password auth')
    return void socket.end(Buffer.from([0x05, 0xff]))
  }
  socket.write(Buffer.from([0x05, 0x02]))

  const [authVer, uLen] = await read(2)
  const user = (await read(uLen)).toString()
  const [pLen] = await read(1)
  const pass = (await read(pLen)).toString()
  if (authVer !== 0x01 || !safeEqual(user, opts.username) || !safeEqual(pass, opts.password)) {
    opts.log?.(`[relay] rejected credentials from ${normalizeClientIp(socket.remoteAddress)}`)
    fail('auth_failed', 'wrong relay username or password')
    return void socket.end(Buffer.from([0x01, 0x01]))
  }
  socket.write(Buffer.from([0x01, 0x00]))

  const [, cmd, , atyp] = await read(4)
  let host: string
  if (atyp === 0x01) host = [...(await read(4))].join('.')
  else if (atyp === 0x04) host = formatV6(await read(16))
  else if (atyp === 0x03) {
    const [len] = await read(1)
    state.destination = (await read(len)).toString()
    fail('unsupported', 'domain-name destinations are not relayed')
    return reply(0x08) // domain names are never needed for Telegram DCs
  } else {
    fail('unsupported', `address type ${atyp}`)
    return reply(0x08)
  }
  const port = (await read(2)).readUInt16BE(0)
  state.destination = `${host}:${port}`
  if (cmd !== 0x01) {
    fail('unsupported', `SOCKS command ${cmd}`)
    return reply(0x07)
  }
  if (!(opts.allowDestination ?? isTelegramAddress)(host)) {
    opts.log?.(`[relay] blocked non-Telegram destination ${host}:${port}`)
    fail('blocked_destination', 'not a Telegram data center')
    return reply(0x02)
  }

  const upstream = net.connect({ host, port })
  state.upstream = upstream
  upstream.setNoDelay(true)
  upstream.once('error', (err: NodeJS.ErrnoException) => {
    fail('upstream_failed', `connect to Telegram failed: ${err.code ?? err.message}`)
    if (!socket.destroyed) reply(0x05)
  })
  upstream.once('connect', () => {
    upstream.removeAllListeners('error')
    state.outcome = 'ok'
    socket.setTimeout(0)
    const head = Buffer.from([0x05, 0x00, 0x00, 0x01, 0, 0, 0, 0, 0, 0])
    socket.write(head)
    const rest = detach()
    if (rest.length) upstream.write(rest)
    socket.pipe(upstream)
    upstream.pipe(socket)
    const close = () => {
      socket.destroy()
      upstream.destroy()
    }
    socket.once('close', close)
    upstream.once('close', close)
    socket.on('error', close)
    upstream.on('error', (err: NodeJS.ErrnoException) => {
      state.error ??= `Telegram side: ${err.code ?? err.message}`
      close()
    })
  })
}

function formatV6(b: Buffer) {
  const parts: string[] = []
  for (let i = 0; i < 16; i += 2) parts.push(b.readUInt16BE(i).toString(16))
  return parts.join(':')
}

export function startRelay(opts: RelayOptions) {
  const allowed = new Set(opts.allowedClients.map((ip) => ip.trim()).filter(Boolean))
  const server = net.createServer((socket) => {
    const ip = normalizeClientIp(socket.remoteAddress)
    const startedAt = Date.now()
    const state: SessionState = { destination: null, outcome: null, error: null, upstream: null }
    socket.once('close', () => {
      opts.onSession?.({
        client: ip,
        destination: state.destination,
        outcome: state.outcome ?? 'handshake_failed',
        error: state.error ?? (state.outcome ? null : 'client closed before the handshake finished'),
        durationMs: Date.now() - startedAt,
        bytesUp: state.upstream?.bytesWritten ?? 0,
        bytesDown: state.upstream?.bytesRead ?? 0,
      })
    })
    if (allowed.size > 0 && !allowed.has(ip)) {
      opts.log?.(`[relay] refused client ${ip}`)
      state.outcome = 'refused_client'
      state.error = 'client IP is not in NODE_ALLOWED_IPS'
      return void socket.destroy()
    }
    socket.setNoDelay(true)
    socket.setTimeout(HANDSHAKE_TIMEOUT_MS, () => {
      state.outcome ??= 'handshake_timeout'
      state.error ??= `no complete handshake within ${HANDSHAKE_TIMEOUT_MS / 1000} s`
      socket.destroy()
    })
    // Errors during the handshake (reset, closed mid-way) only end this connection; the session line records them.
    socket.on('error', (err: NodeJS.ErrnoException) => {
      state.error ??= err.code ?? err.message
    })
    handle(socket, opts, state).catch((err) => {
      state.error ??= err instanceof Error ? err.message : String(err)
      socket.destroy()
    })
  })
  server.on('error', (err) => opts.log?.(`[relay] server error: ${err.message}`))
  server.listen(opts.port, opts.host ?? '0.0.0.0')
  return server
}
