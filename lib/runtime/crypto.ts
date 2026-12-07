import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto'

const MIN_PASSPHRASE = 16

function key() {
  const raw = (process.env.SESSION_ENCRYPTION_KEY ?? '').trim().replace(/^["']|["']$/g, '')
  const buf = /^[0-9a-f]{64}$/i.test(raw) ? Buffer.from(raw, 'hex') : Buffer.from(raw, 'base64')
  if (buf.length === 32) return buf
  // Any long enough phrase works too, so a hand-typed value never blocks sign-in; 32-byte keys above keep their meaning.
  if (raw.length >= MIN_PASSPHRASE) return createHash('sha256').update(raw, 'utf8').digest()
  throw new Error(`SESSION_ENCRYPTION_KEY пуст или короче ${MIN_PASSPHRASE} символов. Укажите любую длинную строку или ключ: openssl rand -base64 32`)
}

export function assertEncryptionKey() {
  key()
}

/** AES-256-GCM. Format: v1.<iv>.<tag>.<ciphertext>, base64url parts. */
export function encryptSession(plain: string) {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key(), iv)
  const enc = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()])
  return ['v1', iv.toString('base64url'), cipher.getAuthTag().toString('base64url'), enc.toString('base64url')].join('.')
}

export function decryptSession(payload: string) {
  const [v, iv, tag, data] = payload.split('.')
  if (v !== 'v1' || !iv || !tag || !data) throw new Error('Неизвестный формат зашифрованной сессии')
  const decipher = createDecipheriv('aes-256-gcm', key(), Buffer.from(iv, 'base64url'))
  decipher.setAuthTag(Buffer.from(tag, 'base64url'))
  return Buffer.concat([decipher.update(Buffer.from(data, 'base64url')), decipher.final()]).toString('utf8')
}
