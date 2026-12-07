import type { ID, Page } from '../types'

export type AuthorEntryKind = 'block' | 'exempt'

const USERNAME_RE = /^[a-z][a-z0-9_]{3,31}$/

/**
 * One author per line. Accepts what other systems export: a bare id, @username, a t.me link,
 * or several columns ("123456789;@username;Имя") — the first id and the first username on the line are used.
 */
export function parseAuthorLine(line: string): { telegramId: string | null; username: string | null } | null {
  let telegramId: string | null = null
  let username: string | null = null
  for (const raw of line.split(/[\s,;|\t]+/)) {
    const token = raw.trim().replace(/^https?:\/\//i, '').replace(/^(t|telegram)\.me\//i, '').replace(/^@/, '').replace(/\/$/, '')
    if (!token) continue
    if (/^\d{4,20}$/.test(token)) telegramId ??= token
    else if (USERNAME_RE.test(token.toLowerCase())) username ??= token.toLowerCase()
  }
  return telegramId || username ? { telegramId, username } : null
}

export interface AuthorEntry {
  id: ID
  kind: AuthorEntryKind
  telegramId: string | null
  username: string | null
  name: string
  /** null — действует во всех категориях. */
  categoryId: ID | null
  categoryName: string | null
  reason: string
  /** Сколько сообщений автора отсеяно этой записью. */
  hits: number
  lastHitAt: string | null
  createdAt: string
}

export interface AuthorEntryQuery {
  kind: AuthorEntryKind
  search?: string
  /** 'global' — только записи для всех категорий. */
  categoryId?: ID | 'global'
  page?: number
  pageSize?: number
}

export interface AuthorImportResult {
  added: number
  duplicates: number
  invalid: string[]
}

export interface GlobalStopWords {
  /** Совпадение целым словом. */
  word: string[]
  /** Совпадение частью слова — для «+7», «89» и обрывков ссылок. */
  substring: string[]
  categoriesUsing: number
  categoriesTotal: number
}

export interface GuardApi {
  listAuthorEntries(query: AuthorEntryQuery): Promise<Page<AuthorEntry>>
  /** Строки вида «123456789», «@username», «t.me/username» или «123456789;@username» — по одной на строку. */
  addAuthorEntries(input: { kind: AuthorEntryKind; text: string; categoryId: ID | null; reason: string }): Promise<AuthorImportResult>
  deleteAuthorEntry(id: ID): Promise<void>
  /** Блокирует автора сообщения и по желанию закрывает его новые заявки в той же области. */
  blockMessageAuthor(messageId: ID, input: { categoryId: ID | null; reason: string; dismissOpen: boolean }): Promise<{ entry: AuthorEntry; dismissed: number }>
  getGlobalStopWords(): Promise<GlobalStopWords>
  setGlobalStopWords(input: { word: string[]; substring: string[] }): Promise<GlobalStopWords>
}
