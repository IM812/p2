import type { LolzFilters, LolzItem } from '../api/insights'
import { sleep } from './events'

const BASE = 'https://api.lzt.market'

/** Only accounts the seller registered themselves. Brute, phishing, stealer logs and resale are never bought. */
export const ALLOWED_ORIGINS = ['autoreg', 'self_registration', 'personal'] as const

export class LolzError extends Error {
  constructor(
    message: string,
    public status: number,
  ) {
    super(message)
    this.name = 'LolzError'
  }
}

type Json = Record<string, unknown>

function errorOf(json: Json | null): string | null {
  if (!json) return null
  const e = json.errors ?? json.error ?? json.message
  if (Array.isArray(e)) return e.map(String).join('; ')
  return typeof e === 'string' ? e : null
}

export async function lolzRequest(token: string, path: string, init: { method?: 'GET' | 'POST'; params?: URLSearchParams } = {}): Promise<Json> {
  const url = new URL(path, BASE)
  if (init.params) url.search = init.params.toString()
  for (let attempt = 0; attempt < 6; attempt++) {
    const res = await fetch(url, {
      method: init.method ?? 'GET',
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
      signal: AbortSignal.timeout(30_000),
      cache: 'no-store',
    })
    const json = (await res.json().catch(() => null)) as Json | null
    const err = errorOf(json)
    // The market asks to repeat fast-buy while it verifies the account with the seller.
    if (err && /retry_request/i.test(err)) {
      await sleep(1500)
      continue
    }
    if (res.status === 429) {
      await sleep(3000)
      continue
    }
    if (!res.ok || err) throw new LolzError(err ?? `Lolz ответил ${res.status}`, res.status)
    return json ?? {}
  }
  throw new LolzError('Lolz просит повторить запрос — попробуйте через минуту', 503)
}

const num = (v: unknown): number | null => {
  const n = typeof v === 'string' ? Number(v) : v
  return typeof n === 'number' && Number.isFinite(n) ? n : null
}

const pick = (o: Json, ...keys: string[]) => keys.map((k) => o[k]).find((v) => v !== undefined && v !== null && v !== '')

const bool = (v: unknown): boolean | null => (v === undefined || v === null || v === '' ? null : v === true || v === 1 || v === '1' || v === 'yes')

export function mapLolzItem(o: Json): LolzItem {
  const published = num(pick(o, 'published_date', 'upload_date'))
  const lastSeen = num(pick(o, 'telegram_last_seen', 'last_seen'))
  return {
    itemId: num(o.item_id) ?? 0,
    title: String(pick(o, 'title', 'title_en') ?? `Аккаунт #${o.item_id}`),
    price: num(pick(o, 'price', 'rub_price')) ?? 0,
    currency: String(pick(o, 'price_currency', 'currency') ?? 'rub'),
    origin: String(o.item_origin ?? ''),
    country: (pick(o, 'telegram_country', 'country') as string | undefined) ?? null,
    premium: bool(pick(o, 'telegram_premium', 'premium')),
    spamBlock: bool(pick(o, 'telegram_spam_block', 'spam_block', 'telegram_spam')),
    chats: num(pick(o, 'telegram_chats_count', 'telegram_chats', 'chats_count')),
    contacts: num(pick(o, 'telegram_contacts_count', 'telegram_contacts', 'contacts_count')),
    lastSeenDays: lastSeen && lastSeen > 1e9 ? Math.floor((Date.now() / 1000 - lastSeen) / 86400) : null,
    publishedAt: published ? new Date(published * 1000).toISOString() : null,
  }
}

export async function searchTelegramAccounts(token: string, f: LolzFilters) {
  const p = new URLSearchParams()
  for (const o of ALLOWED_ORIGINS) p.append('origin[]', o)
  if (f.pmin) p.set('pmin', String(f.pmin))
  if (f.pmax) p.set('pmax', String(f.pmax))
  if (f.premium && f.premium !== 'nomatter') p.set('premium', f.premium)
  if (f.spam && f.spam !== 'nomatter') p.set('spam', f.spam)
  if (f.minChats) p.set('min_chats', String(f.minChats))
  p.set('order_by', f.orderBy ?? 'price_to_up')
  if (f.page && f.page > 1) p.set('page', String(f.page))
  const json = await lolzRequest(token, '/telegram', { params: p })
  const items = (Array.isArray(json.items) ? json.items : []) as Json[]
  return {
    items: items.map(mapLolzItem).filter((i) => i.itemId > 0 && (ALLOWED_ORIGINS as readonly string[]).includes(i.origin)),
    total: num(json.totalItems),
  }
}

export async function getItem(token: string, itemId: number) {
  const json = await lolzRequest(token, `/${itemId}`)
  return (json.item ?? json) as Json
}

export function loginDataOf(item: Json): { phone: string | null; password: string | null } {
  const data = (item.loginData ?? item.login_data ?? {}) as Json
  const raw = typeof data.raw === 'string' ? data.raw : ''
  const [rawLogin, rawPassword] = raw.split(':')
  const phone = String(pick(data, 'login') ?? pick(item, 'telegram_phone', 'phone') ?? rawLogin ?? '').replace(/[^\d+]/g, '')
  const password = (pick(data, 'password') as string | undefined) ?? rawPassword ?? null
  return { phone: phone.replace(/\D/g, '').length >= 7 ? phone : null, password: password?.trim() || null }
}

export async function fastBuy(token: string, itemId: number, price: number) {
  const p = new URLSearchParams({ price: String(price) })
  const json = await lolzRequest(token, `/${itemId}/fast-buy`, { method: 'POST', params: p })
  return (json.item ?? json) as Json
}

/** Login code Telegram sent to the seller's session; only codes newer than `since` are accepted. */
export async function getLoginCode(token: string, itemId: number, since: Date): Promise<string | null> {
  const json = await lolzRequest(token, `/${itemId}/telegram-login-code`)
  const candidates: { code: string; date: number | null }[] = []
  const visit = (v: unknown) => {
    if (Array.isArray(v)) return v.forEach(visit)
    if (!v || typeof v !== 'object') return
    const o = v as Json
    const code = typeof o.code === 'string' || typeof o.code === 'number' ? String(o.code) : null
    if (code && /^\d{5,6}$/.test(code)) candidates.push({ code, date: num(pick(o, 'date', 'time', 'created_at')) })
    for (const key of ['codes', 'data', 'items', 'item']) if (key in o) visit(o[key])
  }
  visit(json)
  const fresh = candidates
    .filter((c) => c.date === null || c.date * 1000 >= since.getTime() - 60_000)
    .sort((a, b) => (b.date ?? 0) - (a.date ?? 0))
  return fresh[0]?.code ?? null
}

export async function getMe(token: string) {
  const json = await lolzRequest(token, '/me')
  const user = (json.user ?? json) as Json
  return {
    username: String(pick(user, 'username') ?? ''),
    balance: num(pick(user, 'balance')) ?? 0,
    currency: String(pick(user, 'currency') ?? 'rub'),
  }
}
