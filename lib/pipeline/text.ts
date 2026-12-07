import { createHash } from 'node:crypto'
import { normalizeText } from '../filter-engine'

/** Stable hash for duplicate detection: case, ё/е and whitespace differences are ignored. */
export function textHash(text: string) {
  const canonical = normalizeText(text).replace(/\s+/g, ' ').trim()
  return createHash('sha256').update(canonical).digest('hex')
}
