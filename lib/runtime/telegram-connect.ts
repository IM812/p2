import 'server-only'
import net from 'node:net'
import tls from 'node:tls'
import { SocksClient } from 'socks'
import { Agent, type buildConnector, type Dispatcher } from 'undici'

/**
 * The code equivalent of a hosts-file line: connections to my.telegram.org go to a fixed Telegram frontend IP
 * instead of whatever DNS returns, while TLS still verifies the certificate for the real domain name.
 * Works for direct connections and through SOCKS / HTTP CONNECT tunnels (the proxy is asked for the IP, not the name).
 */
export const MY_TELEGRAM_HOST = 'my.telegram.org'
export const MY_TELEGRAM_IP = process.env.MY_TELEGRAM_IP?.trim() || '149.154.167.220'

const resolveTarget = (host: string) => (host === MY_TELEGRAM_HOST ? MY_TELEGRAM_IP : host)

function socksTunnel(proxy: URL, host: string, port: number, timeout: number) {
  return SocksClient.createConnection({
    proxy: {
      host: proxy.hostname,
      port: Number(proxy.port),
      type: proxy.protocol === 'socks4:' ? 4 : 5,
      userId: proxy.username ? decodeURIComponent(proxy.username) : undefined,
      password: proxy.password ? decodeURIComponent(proxy.password) : undefined,
    },
    command: 'connect',
    destination: { host, port },
    timeout,
  }).then((r) => r.socket)
}

function httpTunnel(proxy: URL, host: string, port: number): Promise<net.Socket> {
  return new Promise((resolve, reject) => {
    const proxyPort = Number(proxy.port) || (proxy.protocol === 'https:' ? 443 : 80)
    const socket: net.Socket =
      proxy.protocol === 'https:' ? tls.connect({ host: proxy.hostname, port: proxyPort, servername: net.isIP(proxy.hostname) ? undefined : proxy.hostname }) : net.connect({ host: proxy.hostname, port: proxyPort })
    const auth = proxy.username
      ? `Proxy-Authorization: Basic ${Buffer.from(`${decodeURIComponent(proxy.username)}:${decodeURIComponent(proxy.password)}`).toString('base64')}\r\n`
      : ''
    let buffer = Buffer.alloc(0)
    const onData = (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk])
      const end = buffer.indexOf('\r\n\r\n')
      if (end === -1) {
        if (buffer.length > 16_384) fail(new Error('proxy CONNECT response too large'))
        return
      }
      socket.off('data', onData)
      socket.off('error', fail)
      const status = buffer.subarray(0, buffer.indexOf('\r\n')).toString()
      if (!/^HTTP\/1\.[01] 200/.test(status)) return fail(new Error(`proxy CONNECT refused: ${status}`))
      const rest = buffer.subarray(end + 4)
      if (rest.length) socket.unshift(rest)
      resolve(socket)
    }
    const fail = (err: Error) => {
      socket.destroy()
      reject(err)
    }
    socket.once(proxy.protocol === 'https:' ? 'secureConnect' : 'connect', () => {
      socket.write(`CONNECT ${host}:${port} HTTP/1.1\r\nHost: ${host}:${port}\r\n${auth}\r\n`)
    })
    socket.on('data', onData)
    socket.once('error', fail)
  })
}

function directSocket(host: string, port: number): Promise<net.Socket> {
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host, port })
    socket.once('connect', () => {
      socket.off('error', reject)
      resolve(socket)
    })
    socket.once('error', reject)
  })
}

function connector(proxyUrl: string | null, timeoutMs: number): buildConnector.connector {
  const proxy = proxyUrl ? new URL(proxyUrl) : null
  return (opts, callback) => {
    const host = opts.hostname
    const port = Number(opts.port) || (opts.protocol === 'https:' ? 443 : 80)
    const target = resolveTarget(host)
    let settled = false
    let pending: net.Socket | null = null
    const done = (err: Error | null, socket?: net.Socket) => {
      if (settled) return socket?.destroy()
      settled = true
      clearTimeout(timer)
      if (err) callback(err, null)
      else callback(null, socket as tls.TLSSocket)
    }
    const timer = setTimeout(() => {
      pending?.destroy()
      done(new Error(`connect timeout after ${timeoutMs} ms`))
    }, timeoutMs)

    const raw = !proxy
      ? directSocket(target, port)
      : proxy.protocol.startsWith('socks')
        ? socksTunnel(proxy, target, port, timeoutMs)
        : httpTunnel(proxy, target, port)

    raw.then(
      (socket) => {
        pending = socket
        if (settled) return socket.destroy()
        if (opts.protocol !== 'https:') return done(null, socket)
        const servername = opts.servername || host
        const secure = tls.connect({ socket, servername: net.isIP(servername) ? undefined : servername, ALPNProtocols: ['http/1.1'] })
        pending = secure
        secure.once('secureConnect', () => done(null, secure))
        secure.once('error', (err) => {
          secure.destroy()
          done(err)
        })
      },
      (err: Error) => done(err),
    )
  }
}

/** Dispatcher for talking to my.telegram.org through the pinned IP, optionally via a SOCKS4/5 or HTTP(S) proxy. */
export function telegramDispatcher(proxyUrl: string | null, timeoutMs: number): Dispatcher {
  return new Agent({ connect: connector(proxyUrl, timeoutMs) })
}
