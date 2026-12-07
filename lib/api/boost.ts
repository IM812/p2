import type { ID, Page } from '../types'

export type BoostAction = 'subscribe' | 'view' | 'react' | 'comment'
export type BoostTaskStatus = 'scheduled' | 'done' | 'failed' | 'skipped' | 'cancelled'

export interface BoostSettings {
  view: { enabled: boolean; /** % подписчиков, которые заходят в канал за день. */ share: number; /** Сколько свежих постов просматривается за заход. */ posts: number }
  react: { enabled: boolean; share: number; /** Не больше реакций на канал в сутки. */ perDay: number; emojis: string[] }
  comment: { enabled: boolean; perDay: number; prompt: string; model: string }
  /** Часы активности по часовому поясу панели: [from, to). */
  hours: { from: number; to: number }
}

export const DEFAULT_COMMENT_PROMPT = `Ты обычный подписчик Telegram-канала и пишешь короткий комментарий под постом.
- 1–2 предложения, разговорно, по сути поста: согласие, мнение, уточняющий вопрос или свой опыт.
- Без рекламы, ссылок, хештегов и эмодзи, без восторгов вроде «отличный пост».
- Не пересказывай пост и не обращайся к автору по имени.`

export const DEFAULT_BOOST_SETTINGS: BoostSettings = {
  view: { enabled: true, share: 60, posts: 2 },
  react: { enabled: true, share: 15, perDay: 8, emojis: ['👍', '🔥', '❤', '👏'] },
  comment: { enabled: false, perDay: 2, prompt: DEFAULT_COMMENT_PROMPT, model: '' },
  hours: { from: 9, to: 23 },
}

/** Наши каналы раскачиваются тише обычного: свои же аккаунты не должны выглядеть накруткой. */
export const MUTUAL_BOOST_SETTINGS: BoostSettings = {
  view: { enabled: true, share: 35, posts: 2 },
  react: { enabled: true, share: 10, perDay: 4, emojis: DEFAULT_BOOST_SETTINGS.react.emojis },
  comment: { ...DEFAULT_BOOST_SETTINGS.comment, enabled: false },
  hours: DEFAULT_BOOST_SETTINGS.hours,
}

export interface BoostMutual {
  enabled: boolean
  /** Сколько наших аккаунтов подписать на каждый наш канал. */
  subscribers: number
  spreadHours: number
  /** Найдено наших публичных каналов. */
  channels: number
  /** Аккаунтов, у которых уже искали каналы за последние дни, из всех активных. */
  scanned: number
  total: number
}

export const BOOST_EMOJIS = ['👍', '🔥', '❤', '👏', '🤔', '😁', '🎉', '💯', '⚡', '🙏', '👌', '😍']

const clamp = (v: unknown, min: number, max: number, fallback: number) => {
  const n = Math.round(Number(v))
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback
}

export function normalizeBoostSettings(raw: unknown): BoostSettings {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Partial<Record<keyof BoostSettings, Record<string, unknown>>>
  const d = DEFAULT_BOOST_SETTINGS
  const emojis = Array.isArray(r.react?.emojis) ? (r.react.emojis as unknown[]).filter((e): e is string => typeof e === 'string' && BOOST_EMOJIS.includes(e)) : d.react.emojis
  const from = clamp(r.hours?.from, 0, 23, d.hours.from)
  const to = clamp(r.hours?.to, 1, 24, d.hours.to)
  return {
    view: { enabled: r.view?.enabled !== undefined ? !!r.view.enabled : d.view.enabled, share: clamp(r.view?.share, 1, 100, d.view.share), posts: clamp(r.view?.posts, 1, 5, d.view.posts) },
    react: {
      enabled: r.react?.enabled !== undefined ? !!r.react.enabled : d.react.enabled,
      share: clamp(r.react?.share, 1, 100, d.react.share),
      perDay: clamp(r.react?.perDay, 1, 200, d.react.perDay),
      emojis: emojis.length ? emojis : d.react.emojis,
    },
    comment: {
      enabled: r.comment?.enabled !== undefined ? !!r.comment.enabled : d.comment.enabled,
      perDay: clamp(r.comment?.perDay, 1, 30, d.comment.perDay),
      prompt: typeof r.comment?.prompt === 'string' && r.comment.prompt.trim() ? r.comment.prompt.slice(0, 4000) : d.comment.prompt,
      model: typeof r.comment?.model === 'string' ? r.comment.model.trim().slice(0, 200) : '',
    },
    hours: from < to ? { from, to } : d.hours,
  }
}

export interface BoostActionStats {
  today: number
  scheduled: number
  failed: number
}

export interface BoostCampaign {
  id: ID
  name: string
  channelLink: string
  channelTitle: string
  enabled: boolean
  settings: BoostSettings
  createdAt: string
  /** Подписаны сейчас / ещё в очереди на подписку. */
  members: number
  subscribeQueued: number
  subscribeFailed: number
  stats: Record<Exclude<BoostAction, 'subscribe'>, BoostActionStats>
  lastActionAt: string | null
  /** Канал ведёт наш аккаунт. */
  ownerName: string | null
  /** Создан взаимной подпиской, а не вручную. */
  auto: boolean
}

export interface BoostCampaignInput {
  name: string
  channelLink: string
  enabled: boolean
  settings: BoostSettings
}

export interface BoostPool {
  /** Все авторизованные активные аккаунты — могут подписываться и смотреть. */
  total: number
  universal: number
  /** Без универсальных — им доступны реакции и комментарии. */
  engaged: number
}

export interface BoostTask {
  id: ID
  campaignId: ID
  campaignName: string
  accountId: ID
  accountName: string
  action: BoostAction
  status: BoostTaskStatus
  scheduledAt: string
  doneAt: string | null
  postId: number | null
  detail: string | null
  error: string | null
}

export interface BoostTaskQuery {
  campaignId?: ID
  action?: BoostAction
  status?: BoostTaskStatus
  page?: number
  pageSize?: number
}

export interface BoostApi {
  listBoostCampaigns(): Promise<BoostCampaign[]>
  getBoostPool(): Promise<BoostPool>
  saveBoostCampaign(id: ID | null, input: BoostCampaignInput): Promise<BoostCampaign>
  deleteBoostCampaign(id: ID): Promise<void>
  /** Ставит в очередь подписку всех подходящих аккаунтов с разбросом по времени. limit 0 — все. */
  startBoostSubscribe(id: ID, input: { spreadHours: number; limit: number }): Promise<{ planned: number; alreadyMembers: number }>
  /** Отменяет всё, что ещё не выполнено по каналу. */
  clearBoostQueue(id: ID): Promise<{ cancelled: number }>
  listBoostTasks(query: BoostTaskQuery): Promise<Page<BoostTask>>
  getBoostMutual(): Promise<BoostMutual>
  saveBoostMutual(input: { enabled: boolean; subscribers: number; spreadHours: number }): Promise<BoostMutual>
}
