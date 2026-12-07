import type { ID } from './types'

/** Free-form extra instructions on top of the structured profile. */
export const DEFAULT_NEUROCOMMENT_PROMPT = ''

export type NeurocommentMode = 'moderation' | 'auto'
export type CommentLength = 'short' | 'medium' | 'long'
export type Expertise = 'basic' | 'confident' | 'expert'
export type Formality = 'informal' | 'neutral' | 'formal'
export type QuestionUse = 'never' | 'sometimes' | 'often'
export type BrandMentions = 'never' | 'when_relevant'

export interface NeurocommentProject {
  description: string
  niche: string
  directions: string
  audience: string
  advantages: string
  extra: string
}

export interface NeurocommentBehavior {
  /** A preset id or the id of a custom style. */
  styleId: string
  tone: string
  length: CommentLength
  expertise: Expertise
  formality: Formality
  questions: QuestionUse
  brandMentions: BrandMentions
  links: boolean
}

export interface NeurocommentStyle {
  id: string
  name: string
  instructions: string
}

export interface NeurocommentProfile {
  project: NeurocommentProject
  behavior: NeurocommentBehavior
  customStyles: NeurocommentStyle[]
  /** User's own bans: topics, words, competitors… */
  restrictions: string
}

export const STYLE_PRESETS: NeurocommentStyle[] = [
  {
    id: 'expert',
    name: 'Экспертный',
    instructions: 'Пиши как практик в теме: добавь конкретное уточнение, нюанс или следствие, которого нет в посте. Без менторского тона и без поучений.',
  },
  {
    id: 'friendly',
    name: 'Дружелюбный',
    instructions: 'Пиши тепло и просто, как заинтересованный участник сообщества. Поддержи мысль автора и добавь свою короткую реплику по существу.',
  },
  {
    id: 'discussion',
    name: 'Дискуссионный',
    instructions: 'Предложи другой взгляд или аргументированное сомнение, чтобы продолжить обсуждение. Вежливо, без спора ради спора и без провокаций.',
  },
  {
    id: 'informative',
    name: 'Информационный',
    instructions: 'Дополни пост полезной информацией по теме: уточнение, контекст, практический совет. Только то, в чём можно быть уверенным.',
  },
  {
    id: 'neutral',
    name: 'Нейтральный',
    instructions: 'Пиши спокойно и сдержанно, без эмоций и оценок. Короткая содержательная реплика по теме поста.',
  },
]

/** Always applied to generation and enforced by the quality check; not editable on purpose. */
export const GENERATION_PRINCIPLES = [
  'Не повторять формулировки прошлых комментариев',
  'Не использовать шаблонные фразы вроде «Отличный пост!»',
  'Писать только по контексту конкретного поста и обсуждения',
  'Не придумывать факты, цифры и события',
  'Не выдавать выдуманный личный опыт за реальный',
  'Без навязчивой рекламы и призывов писать в личку',
  'Не писать комментарий, если по существу добавить нечего',
  'Не пересказывать пост: не повторять из него суммы, цифры, даты и имена — читатели их и так видят',
  'Писать как обычный человек в чате: простые слова, своя короткая реакция или мысль, без канцелярита',
  'Не хвалить автора и пост общими словами («приятно видеть», «внушает доверие», «спасибо за прозрачность», «важная работа»)',
]

export const EMPTY_PROFILE: NeurocommentProfile = {
  project: { description: '', niche: '', directions: '', audience: '', advantages: '', extra: '' },
  behavior: {
    styleId: 'expert',
    tone: '',
    length: 'short',
    expertise: 'confident',
    formality: 'neutral',
    questions: 'sometimes',
    brandMentions: 'never',
    links: false,
  },
  customStyles: [],
  restrictions: '',
}

export interface NeurocommentSettings {
  enabled: boolean
  mode: NeurocommentMode
  profile: NeurocommentProfile
  /** Extra free-form instructions. */
  prompt: string
  /** '' — workspace default model. */
  model: string
  minRelevance: number
  minQuality: number
  variantsCount: number
  maxRegenerations: number
  analyzeDiscussion: boolean
  minDelaySeconds: number
  maxDelaySeconds: number
  dailyLimitPerAccount: number
  /** 0 — no limit. Several of our comments in one channel a day is the most visible bot pattern. */
  dailyLimitPerChannel: number
  /** Pause a channel when an account gets banned there or our comments get deleted. */
  autoPause: boolean
  /** Deleted comments within 7 days that pause the channel. */
  pauseAfterDeletions: number
  minPostLength: number
}

export type NeurocommentStatus =
  | 'found'
  | 'analyzing'
  | 'relevant'
  | 'awaiting_generation'
  | 'generating'
  | 'generated'
  | 'awaiting_approval'
  | 'approved'
  | 'sending'
  | 'sent'
  | 'rejected'
  | 'failed'

export const NEUROCOMMENT_STATUSES: NeurocommentStatus[] = [
  'found',
  'analyzing',
  'relevant',
  'awaiting_generation',
  'generating',
  'generated',
  'awaiting_approval',
  'approved',
  'sending',
  'sent',
  'rejected',
  'failed',
]

export type RejectReason =
  | 'relevance'
  | 'spam'
  | 'unsuitable'
  | 'quality'
  | 'user'
  | 'unavailable'
  | 'stale'
  | 'ai'
  | 'paused'
  | 'channel_limit'
  | 'similar'

export interface NeurocommentChannelView {
  id: ID
  link: string
  title: string
  username: string | null
  enabled: boolean
  lastError: string | null
  checkedAt: string | null
  /** Accounts that already joined the channel and its discussion group. */
  joinedAccounts: number
  /** The only account that comments in this channel; assigned automatically on the first check. */
  owner: { id: ID; name: string; username: string | null } | null
  sentTotal: number
  sentToday: number
  /** Set by the auto-pause; such channels are listed separately until resumed. */
  pausedAt: string | null
  pauseReason: string | null
  bannedAccounts: number
  /** Our comments deleted by the channel's moderators in the last 7 days. */
  deletedRecent: number
}

/** Above this word-overlap a new comment reads as a copy of an earlier one. */
export const SIMILARITY_LIMIT = 0.6

function shingles(text: string) {
  const words = text.toLowerCase().replace(/ё/g, 'е').match(/[\p{L}\p{N}]+/gu) ?? []
  if (words.length < 3) return new Set(words)
  const out = new Set<string>()
  for (let i = 0; i < words.length - 1; i++) out.add(`${words[i]} ${words[i + 1]}`)
  return out
}

/** Jaccard similarity of word pairs, 0…1. Catches reworded copies that an exact-match check misses. */
export function textSimilarity(a: string, b: string) {
  const x = shingles(a)
  const y = shingles(b)
  if (!x.size || !y.size) return 0
  let common = 0
  for (const s of x) if (y.has(s)) common++
  return common / (x.size + y.size - common)
}

/** A neurocommenting project: its own settings, accounts and channels. May be tied to one category. */
export interface NeurocommentCampaignRef {
  id: ID
  name: string
  categoryId: ID | null
  categoryName: string | null
}

export interface NeurocommentCampaignSummary extends NeurocommentCampaignRef {
  enabled: boolean
  mode: NeurocommentMode
  accounts: number
  channels: number
  pausedChannels: number
  sentToday: number
  sentTotal: number
  awaitingApproval: number
  lastActivityAt: string | null
  createdAt: string
}

export interface NeurocommentView {
  campaign: NeurocommentCampaignRef
  settings: NeurocommentSettings
  accountIds: ID[]
  /** Comments each account sent since local midnight. */
  sentTodayByAccount: Record<ID, number>
  channels: NeurocommentChannelView[]
  stats: { sentToday: number; pending: number; awaitingApproval: number; failedToday: number; rejectedToday: number }
  aiProblem: string | null
}

export interface PostAnalysis {
  relevance: number
  topicMatch: number
  audienceInterest: number
  canEngage: boolean
  suitable: boolean
  spam: boolean
  summary: string
  reason: string
}

export interface QualityCheck {
  score: number
  passed: boolean
  context: number
  naturalness: number
  repetition: number
  factual: number
  promotional: number
  style: number
  platform: number
  issues: string[]
}

export interface NeurocommentVariant {
  id: ID
  round: number
  text: string
  angle: string
  edited: boolean
  originalText: string | null
  qualityScore: number | null
  quality: QualityCheck | null
  passed: boolean | null
  createdAt: string
}

export interface NeurocommentItem {
  id: ID
  channelId: ID
  channelTitle: string
  channelUsername: string | null
  postId: number
  postText: string
  postAt: string | null
  accountId: ID | null
  accountName: string | null
  status: NeurocommentStatus
  relevanceScore: number | null
  qualityScore: number | null
  needsReview: boolean
  rejectReason: RejectReason | null
  commentText: string | null
  error: string | null
  regenerations: number
  scheduledAt: string
  sentAt: string | null
  createdAt: string
}

export interface NeurocommentEvent {
  id: number
  commentId: ID | null
  stage: 'scan' | 'analysis' | 'generation' | 'quality' | 'moderation' | 'publish' | 'system'
  level: 'info' | 'warning' | 'error'
  message: string
  createdAt: string
  channelTitle?: string | null
}

export interface NeurocommentDetail extends NeurocommentItem {
  analysis: PostAnalysis | null
  discussion: string[]
  selectedVariantId: ID | null
  variants: NeurocommentVariant[]
  events: NeurocommentEvent[]
  approvedAt: string | null
  approvedBy: 'user' | 'rules' | null
  telegramMessageId: number | null
}

export interface NeurocommentQuery {
  campaignId: ID
  status?: NeurocommentStatus | 'active'
  channelId?: ID
  from?: string
  to?: string
  minRelevance?: number
  search?: string
  page?: number
  pageSize?: number
}

export interface NeurocommentPage {
  items: NeurocommentItem[]
  total: number
  counts: Partial<Record<NeurocommentStatus, number>>
}

export interface NeurocommentStatsQuery {
  campaignId: ID
  from: string
  to: string
}

export interface NeurocommentStats {
  totals: {
    found: number
    analyzed: number
    relevant: number
    generated: number
    variants: number
    approved: number
    sent: number
    rejected: number
    failed: number
    regenerations: number
    awaitingApproval: number
    avgRelevance: number | null
    avgQuality: number | null
  }
  series: { key: string; label: string; found: number; relevant: number; generated: number; sent: number }[]
  bySource: { channelId: ID; title: string; found: number; relevant: number; sent: number; failed: number; avgRelevance: number | null }[]
  rejectReasons: { reason: RejectReason; count: number }[]
  events: NeurocommentEvent[]
  lastActivityAt: string | null
}

export type NeurocommentPatch = Partial<NeurocommentSettings> & { accountIds?: ID[]; name?: string; categoryId?: ID | null }

export interface NeurocommentCampaignInput {
  name: string
  categoryId?: ID | null
  /** Start from this project's settings and accounts; channels are never copied. */
  copyFrom?: ID | null
}

export interface NeurocommentTrial {
  analysis: PostAnalysis
  passed: boolean
  variants: { text: string; angle: string; quality: QualityCheck }[]
}
