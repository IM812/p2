import { q, q1 } from '../server/db'
import type { ID } from '../types'
import { type AiConfig, loadAiConfig } from './ai-runner'

export type AiCallStage =
  | 'qualification'
  | 'routing'
  | 'reply'
  | 'test'
  | 'neurocomment'
  | 'neurocomment_analysis'
  | 'neurocomment_quality'
  | 'dialog'
  | 'provocation'
  | 'tagging'
  | 'report_agent'
  | 'reply_check'
  | 'lead_analysis'
  | 'base_message'
  | 'vk_check'
  | 'vk_reply'
  | 'join_comment'
  | 'chat_activity'
  | 'channel_boost'

export async function recordAiCall(c: {
  stage: AiCallStage
  model: string
  categoryId?: ID | null
  cached?: boolean
  usage?: { inputTokens: number | null; outputTokens: number | null } | null
}) {
  try {
    await q(
      `insert into ai_calls (stage, model, category_id, cached, input_tokens, output_tokens) values ($1, $2, $3, $4, $5, $6)`,
      [c.stage, c.model, c.categoryId ?? null, !!c.cached, c.usage?.inputTokens ?? null, c.usage?.outputTokens ?? null],
    )
  } catch (err) {
    console.error('[ai-usage] failed to record call', err instanceof Error ? err.message : err)
  }
}

export interface ProviderBalance {
  balance: number
  currency: string
}

async function getJson(url: string, apiKey?: string) {
  const res = await fetch(url, { headers: apiKey ? { Authorization: `Bearer ${apiKey}` } : {}, signal: AbortSignal.timeout(8_000) })
  if (!res.ok) {
    const body = (await res.text().catch(() => '')).replace(/\s+/g, ' ').slice(0, 160)
    throw new Error(`HTTP ${res.status}${body ? `: ${body}` : ''}`)
  }
  return (await res.json()) as Record<string, unknown>
}

const num = (v: unknown) => (v === null || v === undefined || v === '' ? NaN : Number(String(v).replace(',', '.').replace(/\s/g, '')))

/** Last reason the provider balance could not be read; shown in the panel instead of a silent "—". */
let lastBalanceError: string | null = null
export const balanceError = () => lastBalanceError

/** Balance from the provider's own endpoint; null when the provider has none we know of. */
export async function fetchProviderBalance(config?: AiConfig): Promise<ProviderBalance | null> {
  const c = config ?? (await loadAiConfig())
  if (c.provider === 'openai-compatible') {
    if (!c.apiKey || !c.baseUrl) return null
    const base = c.baseUrl.replace(/\/+$/, '')
    if (/vsegpt\.ru/i.test(base)) {
      const json = await getJson(`${new URL(base).origin}/v1/balance`, c.apiKey)
      const data = (json.data ?? json) as Record<string, unknown>
      const credits = num(data?.credits ?? data?.balance)
      if (!Number.isFinite(credits)) throw new Error(`VseGPT не вернул баланс: ${JSON.stringify(json).slice(0, 160)}`)
      return { balance: credits, currency: '₽' }
    }
    if (/openrouter\.ai/i.test(base)) {
      const json = await getJson(`${new URL(base).origin}/api/v1/credits`, c.apiKey)
      const d = json.data as Record<string, unknown> | undefined
      const left = num(d?.total_credits) - num(d?.total_usage)
      return Number.isFinite(left) ? { balance: left, currency: '$' } : null
    }
    return null
  }
  const key = c.apiKey ?? process.env.VERCEL_OIDC_TOKEN
  if (!key) return null
  const json = await getJson('https://ai-gateway.vercel.sh/v1/credits', key)
  const balance = num(json.balance)
  return Number.isFinite(balance) ? { balance, currency: '$' } : null
}

/** Records the balance at most every `minMinutes`; returns the latest known snapshot. */
export async function snapshotBalance(minMinutes = 10) {
  const last = await q1<{ at: Date; balance: string; currency: string }>('select at, balance::text, currency from ai_balance_snapshots order by at desc limit 1')
  if (last && Date.now() - last.at.getTime() < minMinutes * 60_000) return { balance: Number(last.balance), currency: last.currency, at: last.at }
  try {
    const b = await fetchProviderBalance()
    if (!b) return last ? { balance: Number(last.balance), currency: last.currency, at: last.at } : null
    lastBalanceError = null
    const row = await q1<{ at: Date }>('insert into ai_balance_snapshots (balance, currency) values ($1, $2) on conflict (at) do nothing returning at', [b.balance, b.currency])
    await q(`delete from ai_balance_snapshots where at < now() - interval '400 days'`)
    await q(`delete from ai_calls where at < now() - interval '120 days'`)
    return { ...b, at: row?.at ?? new Date() }
  } catch (err) {
    lastBalanceError = err instanceof Error ? err.message : String(err)
    console.error('[ai-usage] balance check failed', lastBalanceError)
    return last ? { balance: Number(last.balance), currency: last.currency, at: last.at } : null
  }
}

interface ModelPrice {
  input: number
  output: number
}

interface PriceList {
  currency: string
  prices: Map<string, ModelPrice>
  loadedAt: number
}

let priceCache: { key: string; list: PriceList } | null = null
const PRICE_TTL_MS = 6 * 60 * 60_000

/** Per-token prices from the provider's public model list (VseGPT: ₽ per 1K tokens, OpenRouter: $ per token). */
export async function loadPriceList(): Promise<PriceList | null> {
  const c = await loadAiConfig()
  if (c.provider !== 'openai-compatible' || !c.baseUrl) return null
  const base = c.baseUrl.replace(/\/+$/, '')
  if (priceCache?.key === base && Date.now() - priceCache.list.loadedAt < PRICE_TTL_MS) return priceCache.list
  let url: string
  let perToken: number
  let currency: string
  if (/vsegpt\.ru/i.test(base)) {
    url = `${base}/models`
    perToken = 1 / 1000
    currency = '₽'
  } else if (/openrouter\.ai/i.test(base)) {
    url = `${new URL(base).origin}/api/v1/models`
    perToken = 1
    currency = '$'
  } else {
    return null
  }
  try {
    const json = await getJson(url)
    const prices = new Map<string, ModelPrice>()
    for (const m of (json.data as Array<Record<string, unknown>> | undefined) ?? []) {
      const p = m.pricing as Record<string, unknown> | undefined
      const input = num(p?.prompt)
      const output = num(p?.completion)
      if (typeof m.id === 'string' && Number.isFinite(input) && Number.isFinite(output)) {
        prices.set(m.id, { input: input * perToken, output: output * perToken })
      }
    }
    const list = { currency, prices, loadedAt: Date.now() }
    priceCache = { key: base, list }
    return list
  } catch (err) {
    console.error('[ai-usage] price list failed', err instanceof Error ? err.message : err)
    return priceCache?.key === base ? priceCache.list : null
  }
}

export interface UsageBucket {
  calls: number
  cached: number
  tokens: number
  /** Money spent: balance drops when known, otherwise tokens × provider prices. */
  spend: number | null
  /** True when `spend` is a token-based estimate rather than a measured balance drop. */
  estimated: boolean
  /** cached × average price of a real call. */
  saved: number | null
}

/** Spend estimated from recorded tokens and the provider's price list. */
async function estimateSpend(since: Date) {
  const [list, rows] = await Promise.all([
    loadPriceList(),
    q<{ model: string; input: string; output: string }>(
      `select model, coalesce(sum(input_tokens), 0)::text as input, coalesce(sum(output_tokens), 0)::text as output
       from ai_calls where at >= $1 and not cached group by model`,
      [since],
    ),
  ])
  if (!list) return null
  let total = 0
  let priced = false
  for (const r of rows) {
    const price = list.prices.get(r.model) ?? list.prices.get(r.model.replace(/^[^/]+\//, ''))
    if (!price) continue
    priced = true
    total += Number(r.input) * price.input + Number(r.output) * price.output
  }
  return { spend: priced || rows.length === 0 ? total : null, currency: list.currency }
}

/** Calls and spend since `since`. */
export async function usageSince(since: Date): Promise<UsageBucket & { currency: string | null }> {
  const [calls, spend, estimate] = await Promise.all([
    q1<{ calls: number; cached: number; tokens: number; paid_qual: number }>(
      `select count(*) filter (where not cached and stage <> 'test')::int as calls,
              count(*) filter (where cached)::int as cached,
              coalesce(sum(coalesce(input_tokens, 0) + coalesce(output_tokens, 0)), 0)::int as tokens,
              count(*) filter (where not cached and stage = 'qualification')::int as paid_qual
       from ai_calls where at >= $1`,
      [since],
    ),
    q1<{ spend: string | null; n: number }>(
      `select sum(greatest(prev - balance, 0))::text as spend, count(prev)::int as n from (
         select at, balance, lag(balance) over (order by at) as prev from ai_balance_snapshots
         where at >= $1::timestamptz - interval '1 day'
       ) s where at >= $1 and prev is not null`,
      [since],
    ),
    estimateSpend(since).catch(() => null),
  ])
  const c = calls ?? { calls: 0, cached: 0, tokens: 0, paid_qual: 0 }
  const measured = spend && spend.n > 0 ? Number(spend.spend ?? 0) : null
  // A balance drop is real money; the token estimate fills the gap before two snapshots exist.
  const useMeasured = measured !== null && measured > 0
  const spent = useMeasured ? measured : (estimate?.spend ?? measured)
  const estimated = !useMeasured && estimate?.spend != null
  const perCall = spent !== null && c.calls > 0 ? spent / c.calls : null
  return {
    calls: c.calls,
    cached: c.cached,
    tokens: c.tokens,
    spend: spent,
    estimated,
    saved: perCall !== null ? perCall * c.cached : null,
    currency: estimated ? (estimate?.currency ?? null) : null,
  }
}

export async function localDayStart(tz: string, daysBack = 0) {
  const row = await q1<{ since: Date }>(
    `select (date_trunc('day', now() at time zone $1) - make_interval(days => $2)) at time zone $1 as since`,
    [tz, daysBack],
  )
  return row!.since
}

export async function localMonthStart(tz: string) {
  const row = await q1<{ since: Date }>(`select date_trunc('month', now() at time zone $1) at time zone $1 as since`, [tz])
  return row!.since
}

export const formatMoney = (v: number | null, currency: string) =>
  v === null ? '—' : `${v.toLocaleString('ru-RU', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${currency}`.trim()
