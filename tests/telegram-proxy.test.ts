import { afterEach, describe, expect, it } from 'vitest'
import { describeProxy, parseProxyUrl, proxyKey, toGramProxy } from '../lib/telegram-proxy'
import { resolveProxy } from '../worker/telegram'

const SECRET = '0123456789abcdef0123456789abcdef'

describe('parseProxyUrl', () => {
  it('parses tg://proxy MTProxy links', () => {
    const p = parseProxyUrl(`tg://proxy?server=1.2.3.4&port=443&secret=${SECRET}`)
    expect(toGramProxy(p)).toEqual({ ip: '1.2.3.4', port: 443, secret: SECRET, MTProxy: true, timeout: 10 })
  })

  it('parses https://t.me/proxy links and dd-secrets', () => {
    const p = parseProxyUrl(`https://t.me/proxy?server=proxy.example.com&port=8443&secret=dd${SECRET}`)
    expect(p).toMatchObject({ kind: 'mtproto', ip: 'proxy.example.com', port: 8443, secret: `dd${SECRET}` })
  })

  it('accepts base64url secrets and normalizes them to hex', () => {
    const b64 = Buffer.from(SECRET, 'hex').toString('base64url')
    expect(parseProxyUrl(`tg://proxy?server=h&port=1&secret=${b64}`)).toMatchObject({ secret: SECRET })
  })

  it('rejects Fake TLS secrets that GramJS cannot use, with a clear message', () => {
    expect(() => parseProxyUrl(`tg://proxy?server=h&port=443&secret=ee${SECRET}676f6f676c652e636f6d`)).toThrow(/Fake TLS/)
  })

  it('rejects malformed links', () => {
    expect(() => parseProxyUrl('not a url')).toThrow(/разобрать/)
    expect(() => parseProxyUrl(`tg://proxy?server=h&port=99999&secret=${SECRET}`)).toThrow(/порт/)
    expect(() => parseProxyUrl('tg://proxy?server=h&port=443')).toThrow(/secret/)
    expect(() => parseProxyUrl('tg://proxy?server=h&port=443&secret=abcd')).toThrow(/16 байт/)
    expect(() => parseProxyUrl('http://example.com:8080')).toThrow(/Неподдерживаемый/)
  })

  it('parses SOCKS5 with credentials', () => {
    const p = parseProxyUrl('socks5://user:p%40ss@10.0.0.1:1080')
    expect(toGramProxy(p)).toEqual({ ip: '10.0.0.1', port: 1080, socksType: 5, username: 'user', password: 'p@ss', timeout: 10 })
  })

  it('never exposes the secret in the display string', () => {
    const p = parseProxyUrl(`tg://proxy?server=1.2.3.4&port=443&secret=${SECRET}`)
    expect(describeProxy(p)).toBe('MTProxy · 1.2.3.4:443')
    expect(describeProxy(p)).not.toContain(SECRET)
  })

  it('changes the key when the secret changes so the worker reconnects', () => {
    const a = parseProxyUrl(`tg://proxy?server=h&port=443&secret=${SECRET}`)
    const b = parseProxyUrl(`tg://proxy?server=h&port=443&secret=dd${SECRET}`)
    expect(proxyKey(a)).not.toBe(proxyKey(b))
    expect(proxyKey(null)).toBe('direct')
  })
})

describe('resolveProxy', () => {
  afterEach(() => {
    delete process.env.TELEGRAM_PROXY
  })

  it('prefers the account proxy over TELEGRAM_PROXY', () => {
    process.env.TELEGRAM_PROXY = `tg://proxy?server=default&port=443&secret=${SECRET}`
    expect(resolveProxy(`tg://proxy?server=own&port=443&secret=${SECRET}`)).toMatchObject({ ip: 'own' })
    expect(resolveProxy(null)).toMatchObject({ ip: 'default' })
  })

  it('connects directly only when no proxy is configured anywhere', () => {
    expect(resolveProxy(null)).toBeNull()
  })

  it('refuses to fall back to a direct connection when the configured proxy is invalid', () => {
    process.env.TELEGRAM_PROXY = 'tg://proxy?server=h&port=443&secret=bad'
    expect(() => resolveProxy(null)).toThrow(/Некорректный TELEGRAM_PROXY/)
  })
})
