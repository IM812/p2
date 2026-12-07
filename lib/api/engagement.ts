import type { ConversationIntent, ConversationMode, ID, Page } from '../types'

// ───────────── Multi-step dialogs ─────────────

export interface DialogItem {
  id: ID
  applicationId: ID
  authorName: string
  authorUsername: string | null
  accountName: string
  mode: ConversationMode
  intent: ConversationIntent
  aiTurns: number
  modeReason: string | null
  lastText: string | null
  lastDirection: 'in' | 'out' | null
  lastAt: string | null
  createdAt: string
}

export interface DialogOverview {
  counts: Record<ConversationMode, number>
  /** Тёплые: передано коллеге или клиент готов купить. */
  warm: number
  items: DialogItem[]
}

// ───────────── Chat activity ─────────────

export interface ChatActivityPost {
  id: ID
  accountName: string
  chatTitle: string
  status: 'sent' | 'skipped' | 'failed'
  replyToAuthor: string | null
  replyToText: string | null
  text: string | null
  note: string | null
  testMode: boolean
  createdAt: string
}

export interface ChatActivityChat {
  telegramId: string
  title: string
  username: string | null
  /** Сколько чаттеров категории состоят в чате и могут писать. */
  spammers: number
  /** Наших реплик за сутки. */
  sent24h: number
}

export interface ChatActivityOverview {
  sent24h: number
  skipped24h: number
  failed24h: number
  perSpammer: { accountId: ID; name: string; sent24h: number; chats: number }[]
  /** Супергруппы категории — только в них можно отвечать цитатой. */
  chats: ChatActivityChat[]
  items: ChatActivityPost[]
}

// ───────────── Provocateur and answerer ─────────────

export interface ProvocationScenario {
  id: ID
  name: string
  categoryId: ID | null
  categoryName: string | null
  brief: string
  askerAccountIds: ID[]
  answererAccountIds: ID[]
  answerDelayMin: number
  answerDelayMax: number
  chatCooldownDays: number
  dailyLimit: number
  model: string
  enabled: boolean
  stats: { scheduled: number; asked: number; done: number; failed: number }
  createdAt: string
  updatedAt: string
}

export type ProvocationScenarioInput = Pick<
  ProvocationScenario,
  'name' | 'categoryId' | 'brief' | 'askerAccountIds' | 'answererAccountIds' | 'answerDelayMin' | 'answerDelayMax' | 'chatCooldownDays' | 'dailyLimit' | 'model' | 'enabled'
>

export type ProvocationStatus = 'scheduled' | 'asked' | 'done' | 'failed' | 'cancelled'

export interface ProvocationItem {
  id: ID
  scenarioId: ID
  scenarioName: string
  chatLink: string
  chatTitle: string
  status: ProvocationStatus
  scheduledAt: string
  askerName: string | null
  answererName: string | null
  question: string | null
  answer: string | null
  askedAt: string | null
  answerDueAt: string | null
  answeredAt: string | null
  error: string | null
}

export interface ProvocationQuery {
  scenarioId?: ID
  status?: ProvocationStatus
  page?: number
  pageSize?: number
}

// ───────────── Chat tags and regions ─────────────

export interface TaxonomyItem {
  id: ID
  name: string
  chats: number
}

export interface ChatTaxonomy {
  tags: TaxonomyItem[]
  regions: TaxonomyItem[]
  totalChats: number
  taggedChats: number
}

export interface TaggingResult {
  tagged: number
  failed: number
  remaining: number
  errors: string[]
}

export interface EngagementApi {
  getCategoryDialogs(categoryId: ID): Promise<DialogOverview>
  getChatActivity(categoryId: ID): Promise<ChatActivityOverview>
  /** auto — вернуть AI; handoff — забрать себе; stopped — больше не писать. */
  setConversationMode(id: ID, mode: Exclude<ConversationMode, 'done'>): Promise<void>

  listProvocationScenarios(): Promise<ProvocationScenario[]>
  saveProvocationScenario(id: ID | null, input: ProvocationScenarioInput): Promise<ProvocationScenario>
  deleteProvocationScenario(id: ID): Promise<void>
  /** Создаёт задачи по выбранным чатам каталога, равномерно распределяя их на `spreadHours`. */
  planProvocations(scenarioId: ID, input: { catalogChatIds: ID[]; spreadHours: number }): Promise<{ created: number; skipped: { title: string; reason: string }[] }>
  listProvocations(query: ProvocationQuery): Promise<Page<ProvocationItem>>
  cancelProvocation(id: ID): Promise<void>
  previewProvocation(scenarioId: ID, input: { chatTitle: string }): Promise<{ question: string; answer: string }>

  getChatTaxonomy(): Promise<ChatTaxonomy>
  /** Полная замена списков; существующие теги и регионы сохраняются по имени вместе с разметкой. */
  setChatTaxonomy(input: { tags: string[]; regions: string[] }): Promise<ChatTaxonomy>
  /** AI размечает чаты каталога пачкой: по названию, описанию и последним сообщениям. */
  tagCatalogChats(input: { onlyUntagged: boolean; limit: number }): Promise<TaggingResult>
  setCatalogChatTags(catalogChatId: ID, input: { tagIds: ID[]; regionId: ID | null }): Promise<void>
}
