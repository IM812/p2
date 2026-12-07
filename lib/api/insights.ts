import type { FilterRuleType, ID } from '../types'

// ───────────── Keyword dry run ─────────────

/** Unsaved word lists: `ruleId` replaces an existing rule's values, `null` adds a new rule of `type`. */
export interface FilterDraft {
  ruleId: ID | null
  type: FilterRuleType
  values: string[]
}

export interface FilterPreviewSample {
  messageId: ID
  text: string
  chatTitle: string
  at: string
  matched: string[]
  reason: string | null
}

export interface FilterPreview {
  scanned: number
  oldestAt: string | null
  savedPassed: number
  draftPassed: number
  /** Pass with the draft but not with the saved rules. */
  gained: FilterPreviewSample[]
  gainedCount: number
  /** Passed with the saved rules, rejected by the draft. */
  lost: FilterPreviewSample[]
  lostCount: number
  passed: FilterPreviewSample[]
  keywordHits: { value: string; count: number }[]
  stopWordHits: { value: string; count: number }[]
  reasons: { reason: string; count: number }[]
}

// ───────────── Audience quality ─────────────

export interface AudienceChat {
  telegramId: string
  title: string
  username: string | null
  received: number
  passedFilter: number
  applications: number
  lastMessageAt: string | null
  excluded: boolean
}

export interface AudienceReport {
  days: number
  chats: AudienceChat[]
  totals: { chats: number; silent: number; noKeywordHits: number; excluded: number; received: number; passedFilter: number; applications: number }
}

// ───────────── AI costs ─────────────

export interface CategoryCost {
  categoryId: ID | null
  name: string
  calls: number
  tokens: number
  spend: number | null
  applications: number
  /** spend / applications, null without applications or prices. */
  perApplication: number | null
}

export interface AiCostReport {
  days: number
  currency: string | null
  /** False when the provider publishes no price list: only calls and tokens are known. */
  priced: boolean
  categories: CategoryCost[]
  total: { calls: number; tokens: number; spend: number | null; applications: number; perApplication: number | null }
}

// ───────────── Account health ─────────────

export type SpamStatus = 'clean' | 'limited' | 'unknown'

export interface AccountHealthRow {
  accountId: ID
  name: string
  status: string
  lastError: string | null
  spam: { status: SpamStatus; checkedAt: string; limitedUntil: string | null; reply: string } | null
  spamCheckQueued: boolean
  floods7d: number
  errors7d: number
  chatLosses7d: number
  lastIncidentAt: string | null
}

export interface AccountIncident {
  at: string
  kind: 'flood' | 'ban' | 'kick' | 'error' | 'spam'
  summary: string
}

export interface AccountHealthReport {
  accounts: AccountHealthRow[]
}

// ───────────── Chat discovery ─────────────

export interface FoundChat {
  title: string
  username: string | null
  link: string | null
  members: number | null
  kind: 'group' | 'channel' | 'unknown'
  about: string
  inCatalog: boolean
}

export interface ChatSearch {
  id: ID
  query: string
  source: 'telegram' | 'tgstat'
  status: 'pending' | 'done' | 'failed'
  error: string | null
  results: FoundChat[]
  createdAt: string
}

export interface DiscoveryStatus {
  tgstatConfigured: boolean
  searchAccounts: { id: ID; name: string }[]
  recent: ChatSearch[]
}

// ───────────── Lolzteam Market ─────────────

export interface LolzFilters {
  pmin?: number
  pmax?: number
  premium?: 'yes' | 'no' | 'nomatter'
  spam?: 'yes' | 'no' | 'nomatter'
  minChats?: number
  orderBy?: 'price_to_up' | 'price_to_down' | 'pdate_to_down'
  page?: number
}

export interface LolzItem {
  itemId: number
  title: string
  price: number
  currency: string
  origin: string
  country: string | null
  premium: boolean | null
  spamBlock: boolean | null
  chats: number | null
  contacts: number | null
  lastSeenDays: number | null
  publishedAt: string | null
}

export type LolzPurchaseState = 'buying' | 'purchased' | 'code_wait' | 'password_wait' | 'done' | 'failed'

export interface LolzPurchase {
  id: ID
  itemId: number
  title: string
  origin: string
  price: number
  currency: string
  phoneMasked: string | null
  state: LolzPurchaseState
  error: string | null
  accountId: ID | null
  categoryId: ID | null
  createdAt: string
  updatedAt: string
}

export interface LolzStatus {
  configured: boolean
  user: { username: string; balance: number; currency: string } | null
  error: string | null
  dailyLimit: number
  spentToday: number
  allowedOrigins: string[]
}

export interface InsightsApi {
  previewFilters(categoryId: ID, drafts: FilterDraft[], limit?: number): Promise<FilterPreview>
  getAudienceReport(categoryId: ID, days?: number): Promise<AudienceReport>
  setChatExcluded(categoryId: ID, telegramIds: string[], excluded: boolean): Promise<{ changed: number }>
  getAiCostReport(days?: number): Promise<AiCostReport>
  getAccountHealth(): Promise<AccountHealthReport>
  listAccountIncidents(accountId: ID): Promise<AccountIncident[]>
  checkSpamBot(accountIds: ID[]): Promise<{ queued: number }>
  getDiscoveryStatus(): Promise<DiscoveryStatus>
  startChatSearch(input: { query: string; source: 'telegram' | 'tgstat'; accountId?: ID }): Promise<ChatSearch>
  getChatSearch(id: ID): Promise<ChatSearch>
  setDiscoveryToken(token: string | null): Promise<void>
  getLolzStatus(): Promise<LolzStatus>
  setLolzSettings(patch: { token?: string | null; dailyLimit?: number }): Promise<LolzStatus>
  searchLolz(filters: LolzFilters): Promise<{ items: LolzItem[]; total: number | null }>
  buyLolzAccount(input: { itemId: number; price: number; categoryId: ID | null; proxyUrl?: string }): Promise<LolzPurchase>
  advanceLolzPurchase(id: ID): Promise<LolzPurchase>
  listLolzPurchases(): Promise<LolzPurchase[]>
}
