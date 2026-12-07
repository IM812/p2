import 'server-only'
import { ServiceError } from '../api/service'
import type { InsightsApi, LolzPurchase, LolzStatus } from '../api/insights'
import { decryptSession, encryptSession } from '../runtime/crypto'
import { errorText, logEvent } from '../runtime/events'
import { ALLOWED_ORIGINS, LolzError, fastBuy, getItem, getLoginCode, getMe, loginDataOf, mapLolzItem, searchTelegramAccounts } from '../runtime/lolz'
import { getSecret, setSecret } from '../runtime/secrets'
import type { ID } from '../types'
import { q, q1 } from './db'
import { serverService } from './service'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const DEFAULT_DAILY_LIMIT = 1000
/** Telegram code delivery plus a manual retry or two; after that the purchase needs a human. */
const LOGIN_TIMEOUT_MS = 15 * 60_000

async function token() {
  const t = await getSecret('lolz_token')
  if (!t) throw new ServiceError('Добавьте токен Lolzteam Market API', 'token')
  return t.value
}

const maskPhone = (p: string | null) => (p ? `${p.slice(0, 4)}•••${p.slice(-2)}` : null)

function mapPurchase(r: Record<string, unknown>): LolzPurchase {
  return {
    id: r.id as ID,
    itemId: Number(r.item_id),
    title: String(r.title ?? ''),
    origin: String(r.origin ?? ''),
    price: Number(r.price),
    currency: String(r.currency ?? 'rub'),
    phoneMasked: maskPhone((r.phone as string | null) ?? null),
    state: r.state as LolzPurchase['state'],
    error: (r.error as string | null) ?? null,
    accountId: (r.account_id as ID | null) ?? null,
    categoryId: (r.category_id as ID | null) ?? null,
    createdAt: new Date(r.created_at as string).toISOString(),
    updatedAt: new Date(r.updated_at as string).toISOString(),
  }
}

async function update(id: ID, patch: Record<string, unknown>) {
  const keys = Object.keys(patch)
  const row = await q1(
    `update lolz_purchases set ${keys.map((k, i) => `${k} = $${i + 2}`).join(', ')}, updated_at = now() where id = $1 returning *`,
    [id, ...keys.map((k) => patch[k])],
  )
  return mapPurchase(row!)
}

async function dailyLimit() {
  const row = await q1<{ v: string | null }>(`select data->>'lolzDailyLimit' as v from app_settings where id = 1`)
  if (row?.v == null || row.v === '') return DEFAULT_DAILY_LIMIT
  const n = Number(row.v)
  return Number.isFinite(n) && n >= 0 ? n : DEFAULT_DAILY_LIMIT
}

async function spentToday() {
  const row = await q1<{ s: string }>(`select coalesce(sum(price), 0)::text as s from lolz_purchases where created_at >= date_trunc('day', now())`)
  return Number(row?.s ?? 0)
}

const friendly = (err: unknown) => (err instanceof LolzError || err instanceof ServiceError ? err.message : errorText(err))

export const lolzService: Pick<
  InsightsApi,
  'getLolzStatus' | 'setLolzSettings' | 'searchLolz' | 'buyLolzAccount' | 'advanceLolzPurchase' | 'listLolzPurchases'
> = {
  async getLolzStatus() {
    const [t, limit, spent] = await Promise.all([getSecret('lolz_token'), dailyLimit(), spentToday()])
    const status: LolzStatus = { configured: Boolean(t), user: null, error: null, dailyLimit: limit, spentToday: spent, allowedOrigins: [...ALLOWED_ORIGINS] }
    if (!t) return status
    try {
      status.user = await getMe(t.value)
    } catch (err) {
      status.error = friendly(err)
    }
    return status
  },

  async setLolzSettings(patch) {
    if (patch?.token !== undefined) {
      const v = patch.token === null ? '' : String(patch.token).trim()
      if (v && (v.length < 20 || v.length > 4000 || /\s/.test(v))) throw new ServiceError('Токен Lolz — длинная строка без пробелов', 'token')
      if (v) {
        try {
          await getMe(v)
        } catch (err) {
          throw new ServiceError(`Lolz не принял токен: ${friendly(err)}`, 'token')
        }
      }
      await setSecret('lolz_token', v || null)
    }
    if (patch?.dailyLimit !== undefined) {
      const n = Math.floor(Number(patch.dailyLimit))
      if (!Number.isFinite(n) || n < 0 || n > 1_000_000) throw new ServiceError('Лимит — число от 0 до 1 000 000', 'dailyLimit')
      await q(`update app_settings set data = data || jsonb_build_object('lolzDailyLimit', $1::int), updated_at = now() where id = 1`, [n])
    }
    return lolzService.getLolzStatus()
  },

  async searchLolz(filters) {
    const f = filters ?? {}
    const n = (v: unknown, max: number) => (v === undefined || v === null || v === '' ? undefined : Math.min(max, Math.max(0, Number(v) || 0)))
    try {
      return await searchTelegramAccounts(await token(), {
        pmin: n(f.pmin, 1_000_000),
        pmax: n(f.pmax, 1_000_000),
        premium: f.premium,
        spam: f.spam,
        minChats: n(f.minChats, 100_000),
        orderBy: f.orderBy,
        page: n(f.page, 100),
      })
    } catch (err) {
      throw new ServiceError(friendly(err))
    }
  },

  async buyLolzAccount(input) {
    const itemId = Math.floor(Number(input?.itemId))
    const price = Number(input?.price)
    if (!Number.isFinite(itemId) || itemId <= 0) throw new ServiceError('Некорректный номер лота')
    if (!Number.isFinite(price) || price <= 0) throw new ServiceError('Некорректная цена')
    const categoryId = input?.categoryId ?? null
    if (categoryId !== null && (typeof categoryId !== 'string' || !UUID_RE.test(categoryId))) throw new ServiceError('Категория не найдена')
    const t = await token()

    const [limit, spent] = await Promise.all([dailyLimit(), spentToday()])
    if (spent + price > limit) throw new ServiceError(`Дневной лимит ${limit} ₽: сегодня уже потрачено ${spent} ₽`, 'dailyLimit')

    let item
    try {
      item = mapLolzItem(await getItem(t, itemId))
    } catch (err) {
      throw new ServiceError(`Лот не найден: ${friendly(err)}`)
    }
    if (!(ALLOWED_ORIGINS as readonly string[]).includes(item.origin)) {
      throw new ServiceError(`Происхождение аккаунта «${item.origin || 'не указано'}» не разрешено — покупаются только авторег и личные аккаунты`)
    }
    if (item.price > price) throw new ServiceError(`Цена лота выросла до ${item.price} — обновите список`)

    // The unique item_id row is the lock: a double click or a second tab cannot buy the same lot twice.
    const row = await q1(
      `insert into lolz_purchases (item_id, title, origin, price, currency, proxy_url, category_id)
       values ($1, $2, $3, $4, $5, $6, $7) on conflict (item_id) do nothing returning *`,
      [itemId, item.title.slice(0, 300), item.origin, item.price, item.currency, input?.proxyUrl?.trim() || null, categoryId],
    )
    if (!row) throw new ServiceError('Этот лот уже покупался — смотрите историю покупок')

    let bought
    try {
      bought = await fastBuy(t, itemId, item.price)
    } catch (err) {
      // Nothing was charged: free the lot so it can be retried.
      await q('delete from lolz_purchases where id = $1', [row.id])
      throw new ServiceError(`Покупка не прошла: ${friendly(err)}`)
    }
    await logEvent({ level: 'info', type: 'settings_changed', summary: `Куплен аккаунт Lolz #${itemId} за ${item.price} ${item.currency}` })

    let login = loginDataOf(bought)
    if (!login.phone) login = loginDataOf(await getItem(t, itemId).catch(() => ({})))
    if (!login.phone) {
      return update(row.id as ID, { state: 'failed', error: 'Lolz не вернул номер телефона — откройте покупку на сайте и добавьте аккаунт вручную' })
    }
    await update(row.id as ID, {
      state: 'purchased',
      phone: login.phone,
      password_encrypted: login.password ? encryptSession(login.password) : null,
    })
    return lolzService.advanceLolzPurchase(row.id as ID)
  },

  async advanceLolzPurchase(id) {
    if (typeof id !== 'string' || !UUID_RE.test(id)) throw new ServiceError('Покупка не найдена')
    const r = await q1('select * from lolz_purchases where id = $1', [id])
    if (!r) throw new ServiceError('Покупка не найдена')
    const p = mapPurchase(r)
    if (p.state === 'done' || p.state === 'failed' || p.state === 'buying') return p

    try {
      if (p.state === 'purchased') {
        const account = await serverService.createAccount({
          displayName: `Lolz #${p.itemId}`,
          phone: r.phone as string,
          proxyUrl: (r.proxy_url as string | null) ?? undefined,
          workCategoryId: p.categoryId ?? undefined,
        } as Parameters<typeof serverService.createAccount>[0])
        return update(id, { state: 'code_wait', account_id: account.id })
      }

      if (Date.now() - new Date(p.updatedAt).getTime() > LOGIN_TIMEOUT_MS && Date.now() - new Date(p.createdAt).getTime() > LOGIN_TIMEOUT_MS) {
        return update(id, { state: 'failed', error: 'Вход не завершился за 15 минут — откройте аккаунт и введите код вручную' })
      }

      const acc = await q1<{ status: string; last_error: string | null }>('select status, last_error from telegram_accounts where id = $1', [p.accountId])
      if (!acc) return update(id, { state: 'failed', error: 'Аккаунт удалён из панели' })
      if (acc.status === 'active') {
        await logEvent({ level: 'info', type: 'account_connected', accountId: p.accountId, summary: `Аккаунт Lolz #${p.itemId} подключён автоматически` })
        return update(id, { state: 'done', error: null })
      }

      if (acc.status === 'code_required') {
        const code = await getLoginCode(await token(), p.itemId, new Date(p.createdAt))
        if (!code || code === r.last_code) return p
        if (Number(r.code_attempts) >= 4) return update(id, { state: 'failed', error: 'Telegram не принял коды от Lolz — введите код вручную' })
        await q('update lolz_purchases set last_code = $2, code_attempts = code_attempts + 1, updated_at = now() where id = $1', [id, code])
        await serverService.submitAuthCode(p.accountId!, code)
        return mapPurchase((await q1('select * from lolz_purchases where id = $1', [id]))!)
      }

      if (acc.status === 'password_required') {
        if (p.state === 'password_wait') {
          return acc.last_error ? update(id, { state: 'failed', error: `Пароль от Lolz не подошёл: ${acc.last_error}` }) : p
        }
        if (!r.password_encrypted) return update(id, { state: 'failed', error: 'У аккаунта облачный пароль, а Lolz его не передал — введите вручную' })
        await serverService.submitAuthPassword(p.accountId!, decryptSession(r.password_encrypted as string))
        return update(id, { state: 'password_wait' })
      }

      if (acc.status === 'error' || acc.status === 'auth_required' || acc.status === 'disconnected') {
        return update(id, { state: 'failed', error: acc.last_error ?? 'Telegram отклонил вход' })
      }
      return p
    } catch (err) {
      return update(id, { state: 'failed', error: friendly(err) })
    }
  },

  async listLolzPurchases() {
    const rows = await q('select * from lolz_purchases order by created_at desc limit 50')
    return rows.map(mapPurchase)
  },
}
