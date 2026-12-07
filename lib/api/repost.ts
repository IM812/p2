import type { ID } from '../types'

export type RepostStatus = 'scheduled' | 'sending' | 'done' | 'failed' | 'cancelled'

export interface RepostMember {
  accountId: ID
  name: string
  username: string | null
  /** Аккаунт авторизован и не остановлен Telegram. */
  active: boolean
  /** Свой канал, куда идут репосты; null — ещё не найден. */
  channelUsername: string | null
  channelTitle: string | null
  hasChannel: boolean
  /** Ждёт создания канала воркером. */
  createRequested: boolean
  error: string | null
  done: number
  failed: number
  scheduled: number
  lastRepostAt: string | null
}

export interface RepostSource {
  id: ID
  username: string
  title: string
  enabled: boolean
  dropAuthor: boolean
  spreadMinutes: number
  channelTitle: string
  backfill: number
  checkedAt: string | null
  lastError: string | null
  /** Постов источника уже разложено по аккаунтам. */
  lastPostId: number | null
  stats: { today: number; scheduled: number; failed: number }
  members: RepostMember[]
}

export interface RepostSourceInput {
  link: string
  enabled: boolean
  dropAuthor: boolean
  spreadMinutes: number
  channelTitle: string
  backfill: number
}

export interface RepostPost {
  id: ID
  sourceUsername: string
  accountName: string
  channelUsername: string | null
  postIds: number[]
  preview: string | null
  status: RepostStatus
  scheduledAt: string
  doneAt: string | null
  error: string | null
}

export interface RepostApi {
  listRepostSources(): Promise<RepostSource[]>
  saveRepostSource(id: ID | null, input: RepostSourceInput): Promise<RepostSource>
  deleteRepostSource(id: ID): Promise<void>
  /** Добавить или убрать аккаунты, которые репостят источник к себе в канал. */
  setRepostAccounts(sourceId: ID, input: { add?: ID[]; remove?: ID[] }): Promise<{ added: number; removed: number }>
  /** Воркер создаст канал с названием из настроек и поставит его в шапку профиля. */
  requestRepostChannels(sourceId: ID, accountIds: ID[]): Promise<{ requested: number }>
  /** Возвращает в очередь репосты с ошибкой. */
  retryRepostFailed(sourceId: ID): Promise<{ requeued: number }>
  listRepostPosts(query: { sourceId?: ID; status?: RepostStatus; limit?: number }): Promise<RepostPost[]>
}

export const DEFAULT_REPOST_CHANNEL_TITLE = 'Фонд Великое Отечество'
