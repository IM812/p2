import type {
  AccountRole,
  AccountStatus,
  AppSettings,
  Application,
  ApplicationStatus,
  Category,
  CategoryChange,
  ChatStatus,
  Destination,
  EventLevel,
  EventType,
  FilterRule,
  ID,
  IncomingMessage,
  MessageOutcome,
  Page,
  Period,
  PromptConfiguration,
  SortDirection,
  SystemEvent,
  TelegramAccount,
  TelegramChat,
} from '../types'
import type {
  NeurocommentCampaignInput,
  NeurocommentCampaignSummary,
  NeurocommentDetail,
  NeurocommentPage,
  NeurocommentPatch,
  NeurocommentQuery,
  NeurocommentSettings,
  NeurocommentStats,
  NeurocommentStatsQuery,
  NeurocommentTrial,
  NeurocommentView,
} from '../neurocomment'
import type { EngagementApi } from './engagement'
import type { GrowthApi } from './growth'
import type { AdminsApi } from './admins'
import type { GuardApi } from './guard'
import type { NodesApi } from './nodes'
import type { BoostApi } from './boost'
import type { RepostApi } from './repost'
import type { InsightsApi } from './insights'

export type AuthCodeType = 'app' | 'sms' | 'fragment' | 'call' | 'missed_call' | 'email' | 'email_setup_required' | 'qr' | 'unknown'

export type QrLoginState =
  | { state: 'waiting'; url: string; expiresAt: string }
  | { state: 'password' }
  | { state: 'done' }
  | { state: 'error'; message: string }

export interface AccountView extends TelegramAccount {
  /** The worker holds an authorized MTProto session for this account. */
  hasSession: boolean
  /** Masked description of the account's own proxy ("MTProxy · host:port"); null = worker default. */
  proxy: string | null
  /** The account's own Telegram application; null = shared credentials from Settings. */
  apiId: string | null
  apiHashMasked: string | null
  /** Where the pending login code was delivered; null when no login is in progress. */
  authCode: {
    type: AuthCodeType
    nextType: AuthCodeType | null
    length: number | null
    /** Email pattern for email codes, Fragment URL, or the number prefix for missed calls. */
    hint: string | null
    /** When Telegram allows resending through nextType; null = resend unavailable. */
    resendAt: string | null
  } | null
  chatsCount: number
  activeChatsCount: number
  problemChatsCount: number
  /** The role chosen for the account. */
  role: AccountRole
  /** Where the account is actually engaged; gathered from categories, neurocommenting and provocations. */
  roles: AccountRoles
}

export interface NamedRef {
  id: ID
  name: string
}

export interface AccountRoles {
  /** Categories where it writes to authors in private messages. */
  senderIn: NamedRef[]
  /** Categories where it replies to authors in the chat. */
  spammerIn: NamedRef[]
  /** Categories where it invites leads into the owner's chat or channel. */
  inviterIn: NamedRef[]
  neurocommenter: boolean
  /** Provocation scenarios where it asks the question. */
  askerIn: NamedRef[]
  /** Provocation scenarios where it answers with a recommendation. */
  answererIn: NamedRef[]
}

export interface ChatView extends TelegramChat {
  accountName: string
  categoryName: string | null
}

export interface CategoryView extends Category {
  chatsCount: number
  activeChatsCount: number
  rulesCount: number
  keywordsCount: number
  applications7d: number
  received7d: number
  lastApplicationAt: string | null
  /** Группы доставки, где бота нет, его удалили или ему запрещено писать. */
  botProblemGroups: number
  /** Группы с постами бота, где он не администратор: Telegram не присылает ему 👍/👎. */
  botBlindGroups: number
}

export interface MessageView {
  message: IncomingMessage
  application: Application | null
  chat: Pick<TelegramChat, 'id' | 'title' | 'telegramId' | 'username' | 'type'>
  account: Pick<TelegramAccount, 'id' | 'displayName' | 'username'>
  category: Pick<Category, 'id' | 'name'>
}

export interface EventView extends SystemEvent {
  accountName: string | null
  chatTitle: string | null
  categoryName: string | null
}

export interface FunnelStats {
  received: number
  passedFilter: number
  passedAi1: number
  applications: number
  errors: number
}

export interface SeriesPoint {
  key: string
  label: string
  received: number
  passedFilter: number
  applications: number
}

export interface Overview {
  infra: {
    accounts: number
    activeAccounts: number
    chats: number
  activeChats: number
  /** Joined but not monitored yet — they need a category in «Чаты». */
  pendingChats: number
  activeCategories: number
    categories: number
  }
  funnel: FunnelStats
  series: SeriesPoint[]
  byCategory: { categoryId: ID; name: string; received: number; applications: number }[]
  accounts: AccountView[]
  recentErrors: EventView[]
  recentEvents: EventView[]
  recentApplications: MessageView[]
}

export interface ChatQuery {
  search?: string
  accountId?: ID
  /** Чаты любого из этих аккаунтов (например, всех сендеров категории). */
  accountIds?: ID[]
  categoryId?: ID | 'none'
  status?: ChatStatus
  sort?: 'activity' | 'messages' | 'title'
  dir?: SortDirection
  page?: number
  pageSize?: number
}

export interface MessageQuery {
  search?: string
  categoryId?: ID
  accountId?: ID
  chatId?: ID
  outcome?: MessageOutcome
  destination?: Destination
  applicationStatus?: ApplicationStatus
  onlyApplications?: boolean
  from?: string
  to?: string
  page?: number
  pageSize?: number
}

export interface EventQuery {
  id?: ID
  search?: string
  level?: EventLevel
  type?: EventType
  accountId?: ID
  categoryId?: ID
  chatId?: ID
  messageId?: ID
  period?: Period | 'all'
  /** ISO-время: только события строго позже этого момента. */
  since?: string
  page?: number
  pageSize?: number
  }

export interface CategoryInput {
  name: string
  slug: string
  description: string
}

export type RuleInput = Omit<FilterRule, 'id' | 'createdAt'>

export interface PromptVersionInput {
  systemPrompt: string
  model: string
  temperature: number
  minConfidence: number
  note: string
}

export interface BulkResult {
  updated: number
  skipped: number
}

export interface WorkerStatus {
  workerId: string
  /** serverless — циклы на Vercel (по крону или из открытой панели); vps — постоянный процесс. */
  mode: 'serverless' | 'vps'
  online: boolean
  startedAt: string
  lastSeenAt: string
  telegramConfigured: boolean
  aiConfigured: boolean
  /** Masked TELEGRAM_PROXY of the worker, null = accounts without their own proxy connect directly. */
  defaultProxy: string | null
  connectedAccounts: number
  monitoredChats: number
  queueDepth: number
  lastTick: { tookMs?: number; stored?: number; processed?: number; delivered?: number; errors?: string[] } | null
  /** Только у VPS-воркера; null — воркер ещё старой версии и не присылает замеры. */
  resources: WorkerResources | null
}

export interface WorkerResources {
  sampledAt: string
  /** Вся память процесса воркера. */
  rssMb: number
  heapUsedMb: number
  /** Потолок памяти JS в Node: выше него процесс падает, сколько бы RAM ни было на сервере. */
  heapLimitMb: number
  /** Память до подключения первого аккаунта — постоянная часть воркера. */
  baselineRssMb: number | null
  /** (rss − baseline) / подключённых аккаунтов. */
  perAccountMb: number | null
  /** Загрузка в % от одного ядра за последние ~15 с. */
  cpuPercent: number
  hostCores: number
  hostLoad1: number
  hostTotalMb: number
  hostFreeMb: number
  nodeVersion: string
}

export interface IntegrationsStatus {
  telegram: { configured: boolean; source: 'panel' | 'env' | 'builtin' | null; apiId: string | null; apiHashMasked: string | null }
  ai: {
    provider: AppSettings['aiProvider']
    baseUrl: string
    configured: boolean
    keySource: 'panel' | 'env' | 'platform' | null
    keyMasked: string | null
    problem: string | null
  }
  bot: { configured: boolean; source: 'panel' | 'env' | null; tokenMasked: string | null; username: string | null; problem: string | null }
  encryptionKeyConfigured: boolean
}

export interface IntegrationsPatch {
  telegramApiId?: string
  telegramApiHash?: string
  aiProvider?: AppSettings['aiProvider']
  aiBaseUrl?: string
  /** Empty string removes the stored key. Omit to keep it. */
  aiApiKey?: string
  /** Token from @BotFather. Empty string removes it. */
  botToken?: string
}

export interface CycleResult {
  /** 'scheduled': a live cron runs the full cycle, the panel only ran admin commands. */
  mode: 'serverless' | 'external' | 'busy' | 'scheduled'
  commands?: number
  accounts?: number
  stored?: number
  processed?: number
  delivered?: number
  errors?: string[]
  tookMs?: number
}

export interface SystemStatus {
  database: { ok: true }
  adminAuthConfigured: boolean
  workers: WorkerStatus[]
  queue: { pending: number; processing: number; failed24h: number }
  pendingCommands: number
}

export interface ServiceMessages {
  messages: { id: string; text: string; code: string | null; sentAt: string }[]
  request: { status: 'pending' | 'running' | 'done' | 'failed'; error: string | null; createdAt: string; processedAt: string | null } | null
}

export interface ReplyPreviewInput {
  mode: 'ai' | 'template'
  prompt?: string
  model?: string
  template?: string
  destination: 'private' | 'chat'
  /** Own sample text; empty — the latest application of the category. */
  message?: string
}

export interface ReplyPreview {
  text: string
  latencyMs: number
  sample: { text: string; authorName: string; chatTitle: string; source: 'application' | 'custom' }
}

/** Either a phone typed into the add-account form or an already added account. */
export type ApiCredentialsTarget = ({ phone: string; accountId?: undefined } | { accountId: ID; phone?: undefined }) & {
  /** SOCKS5/HTTP proxy for my.telegram.org; Telegram blocks app creation from datacenter IPs. */
  proxyUrl?: string
}

export interface DataService extends InsightsApi, GuardApi, EngagementApi, AdminsApi, GrowthApi, NodesApi, BoostApi, RepostApi {
  getSystemStatus(): Promise<SystemStatus>
  getOverview(period: Period): Promise<Overview>
  getActivity(filter: { accountId?: ID; categoryId?: ID; chatId?: ID }, period: Period): Promise<{ funnel: FunnelStats; series: SeriesPoint[] }>

  listAccounts(): Promise<AccountView[]>
  getAccount(id: ID): Promise<AccountView>
  createAccount(input: { displayName: string; phone: string; proxyUrl?: string; apiId?: string; apiHash?: string; workCategoryId?: ID | null }): Promise<AccountView>
  /** Adds an already authorized account from a GramJS/Telethon string session; `phone` is optional and read from Telegram. */
  importAccountSession(input: { displayName: string; session: string; phone?: string; proxyUrl?: string; apiId?: string; apiHash?: string; workCategoryId?: ID | null }): Promise<AccountView>
  /** `proxyUrl: null` removes the account's own proxy; omit to leave it unchanged. */
  /** apiId: null resets to shared credentials; apiHash may be omitted to keep the stored one. */
  updateAccount(
    id: ID,
    patch: { displayName?: string; comment?: string; proxyUrl?: string | null; apiId?: string | null; apiHash?: string; workCategoryId?: ID | null; role?: AccountRole },
  ): Promise<AccountView>
  /** Sends a my.telegram.org confirmation code (delivered inside Telegram) for obtaining API ID/Hash automatically. */
  requestApiCredentialsCode(target: ApiCredentialsTarget): Promise<{ randomHash: string; phoneMasked: string; via: string | null }>
  /** Logs into my.telegram.org and reads (or creates) the app. With `accountId` the values are saved to that account. */
  fetchApiCredentials(target: ApiCredentialsTarget, randomHash: string, code: string): Promise<{ apiId: string; apiHash: string; created: boolean }>
  /** Status of the local agent that performs my.telegram.org requests from the user's home IP, plus its access token. */
  getLocalAgent(): Promise<{ online: boolean; lastSeenAt: string | null; info: string | null; token: string }>
  /** Full API ID and API Hash of the account's own application, or null when it uses the shared one. */
  revealAccountApiCredentials(id: ID): Promise<{ apiId: string; apiHash: string } | null>
  setAccountProcessing(id: ID, action: 'pause' | 'resume' | 'disconnect'): Promise<AccountView>
  /** Asks the worker to (re)send the Telegram login code. */
  startAccountAuth(id: ID): Promise<AccountView>
  /** Re-sends the pending code through Telegram's next channel (SMS, call) without restarting the login. */
  resendAuthCode(id: ID): Promise<AccountView>
  /** One step of QR login: restart=true issues a fresh token, otherwise reports whether the phone accepted it. */
  qrLogin(id: ID, restart?: boolean): Promise<QrLoginState>
  submitAuthCode(id: ID, code: string): Promise<AccountView>
  submitAuthPassword(id: ID, password: string): Promise<AccountView>
  /** Asks the worker to fetch the account's dialogs from Telegram. */
  syncAccountChats(id: ID): Promise<{ queued: true }>
  /** Reads the latest messages from Telegram (777000) in this account — login codes for another device. */
  requestServiceMessages(id: ID): Promise<{ queued: true }>
  listServiceMessages(id: ID): Promise<ServiceMessages>
  /** Account joins a group/channel by @username, t.me link or invite link. */
  joinChat(accountId: ID, link: string): Promise<{ queued: true }>
  leaveChat(chatId: ID): Promise<{ queued: true }>
  /** Deletes the account; catalog chats it was assigned can first be handed over to another account. */
  deleteAccount(id: ID, transferToId?: ID | null): Promise<void>

  listChats(query: ChatQuery): Promise<Page<ChatView>>
  getChat(id: ID): Promise<ChatView>
  bulkUpdateChats(ids: ID[], patch: { status?: 'active' | 'stopped'; categoryId?: ID | null }): Promise<BulkResult>
  /** Removes chats from the panel together with their messages. Telegram membership is not touched. */
  deleteChats(ids: ID[]): Promise<{ deleted: number }>

  listCategories(): Promise<CategoryView[]>
  getCategory(id: ID): Promise<CategoryView>
  createCategory(input: CategoryInput): Promise<CategoryView>
  updateCategory(
    id: ID,
    patch: Partial<CategoryInput & Pick<Category, 'status' | 'applicationSettings' | 'chatScope' | 'delivery' | 'schedule' | 'dialog' | 'chatActivity' | 'replyRules'>>,
  ): Promise<CategoryView>
  /** Groups and topics a bot has seen (it records them from /id and from messages in topics). Omit botId for the default bot. */
  listBotChats(botId?: ID | null): Promise<BotChatView[]>
  listBots(): Promise<BotView[]>
  /** Token from @BotFather; checked with getMe. Re-adding the same bot updates its token. */
  addBot(token: string): Promise<BotView>
  /** Categories that used the bot fall back to the default bot. */
  deleteBot(id: ID): Promise<void>
  /** First-run checklist for the overview page. */
  getSetupStatus(): Promise<SetupStatus>
  /** Bot posts a test message to the category group/topic (uses the saved settings). */
  testBotDelivery(categoryId: ID, stream: 'keywords' | 'applications' | 'replies'): Promise<{ ok: true }>
  /** Writes a sample reply with unsaved settings, on the latest application of the category or on the given text. Nothing is sent. */
  previewReply(categoryId: ID, input: ReplyPreviewInput): Promise<ReplyPreview>
  deleteCategory(id: ID): Promise<{ unassignedChats: number; removedRules: number }>
  listCategoryChanges(id: ID): Promise<CategoryChange[]>

  listRules(query: { categoryId?: ID; search?: string }): Promise<FilterRule[]>
  createRule(input: RuleInput): Promise<FilterRule>
  updateRule(id: ID, patch: Partial<RuleInput>): Promise<FilterRule>
  deleteRule(id: ID): Promise<void>

  listPrompts(categoryId: ID): Promise<PromptConfiguration[]>
  savePromptVersion(id: ID, input: PromptVersionInput): Promise<PromptConfiguration>

  listMessages(query: MessageQuery): Promise<Page<MessageView>>
  getMessage(id: ID): Promise<MessageView>
  setApplicationStatus(applicationId: ID, status: ApplicationStatus): Promise<Application>

  listEvents(query: EventQuery): Promise<Page<EventView>>

  /** Marks every error up to now as read in the notifications bell. */
  markErrorsRead(): Promise<{ readAt: string }>
  getSettings(): Promise<AppSettings>
  updateSettings(patch: Partial<AppSettings>): Promise<AppSettings>
  /** Applies the default model to every qualification/routing prompt (new version per prompt). */
  applyDefaultModel(): Promise<{ updated: number }>

  listCatalog(query: CatalogQuery): Promise<CatalogChatView[]>
  /** One page of the catalog plus the filtered total and per-state assignment counts. */
  listCatalogPage(query: CatalogQuery, page: number, pageSize: number): Promise<CatalogPage>
  listCategoryCatalog(categoryId: ID): Promise<CatalogChatView[]>
  updateCategoryCatalog(categoryId: ID, catalogChatIds: ID[]): Promise<CatalogChatView[]>
  /** Adds chats by link (one per line); existing links get the accounts appended. */
  addCatalogChats(input: CatalogAddInput): Promise<CatalogAddResult>
  /** Which of the pasted links point at chats already in the catalog or already joined by an account. */
  getCatalogLinkMatches(links: string[]): Promise<CatalogLinkMatch[]>
  updateCatalogChat(id: ID, patch: { categoryId?: ID | null; note?: string; accountIds?: ID[] }): Promise<CatalogChatView>
  retryCatalogJoin(catalogChatId: ID, accountId: ID): Promise<void>
  deleteCatalogChat(id: ID): Promise<void>
  /** Creates catalog entries for chats the accounts are already members of. */
  importChatsToCatalog(): Promise<{ added: number; linked: number }>
  /** AI picks catalog chats whose audience likely posts requests for this category (by title/username). */
  suggestCategoryChats(categoryId: ID): Promise<{ ids: ID[] }>
  /** Queues an immediate comparison of the catalog with the real dialog list (all accounts when omitted). */
  reconcileCatalogNow(accountId?: ID): Promise<{ queued: number }>
  /** Per-account join queue: progress, next join, expected finish and next membership check. */
  getJoinQueue(): Promise<JoinQueueView>
  /** Which chats of the category have a spammer who can reply there (preview with `spammerIds`, saved spammers otherwise). */
  getReplierCoverage(categoryId: ID, spammerIds?: ID[]): Promise<ReplierCoverage>
  /** Queues the category's saved spammers to join every chat where nobody of them can reply yet. */
  joinSpammersToChats(categoryId: ID, scope?: 'all' | 'activity'): Promise<JoinSpammersResult>
  /** Chats an account is in that the catalog does not assign to it (e.g. strangers added it). */
  listExtraChats(): Promise<ExtraChatView[]>
  /** Keeps the chats: adds them to the catalog assigned to the account that is already there. */
  adoptExtraChats(chatIds: ID[], categoryId?: ID | null): Promise<{ adopted: number }>
  /** Queues leaving for each chat. */
  leaveExtraChats(chatIds: ID[]): Promise<{ queued: number }>

  getIntegrations(): Promise<IntegrationsStatus>
  updateIntegrations(patch: IntegrationsPatch): Promise<IntegrationsStatus>
  /** Runs one processing cycle now (serverless mode). */
  runCycle(): Promise<CycleResult>

  /** Calls, cache hits and spend today and this month; spend comes from provider balance snapshots. */
  getAiUsage(): Promise<AiUsageView>
  /** Operator verdicts (👍/👎 on bot posts) for a category, disagreements with AI first. */
  listFeedback(categoryId: ID): Promise<FeedbackView[]>
  deleteFeedback(id: ID): Promise<void>
  /** Delivery groups of a category with the bot's rights in each; `live` asks Telegram instead of the stored state. */
  checkCategoryBotGroups(categoryId: ID, live?: boolean): Promise<BotGroupsReport>
  /** How many applications operators rated and where 👎 comes from, per category and chat. */
  getFeedbackReport(days: number): Promise<FeedbackReport>
  /** Chats the accounts were removed from: totals for 24 hours and a week, per account, and whether it looks abnormal. */
  getChatLossReport(): Promise<ChatLossReport>
  /** Where and how often a separate bot posts the category's own report. */
  getCategoryReport(categoryId: ID): Promise<CategoryReportSettings>
  updateCategoryReport(categoryId: ID, patch: CategoryReportPatch): Promise<CategoryReportSettings>
  /** Report text for the current period, without sending. */
  previewCategoryReport(categoryId: ID): Promise<{ text: string }>
  /** Runs the AI analyst once without sending; costs one AI call. */
  previewCategoryAgent(categoryId: ID): Promise<{ text: string }>
  /** Posts the report now into the saved group; the schedule is not affected. */
  sendCategoryReportNow(categoryId: ID): Promise<{ ok: true }>
  /** Words common in 👎-rated texts and rare in accepted ones — candidates for the category's stop words. */
  suggestStopWords(categoryId: ID): Promise<StopWordSuggestions>
  /** Appends words to the category-wide stop-word list, creating it when missing. */
  addStopWords(categoryId: ID, words: string[]): Promise<{ added: number }>
  /** Where the category's messages drop out on the way to an application. */
  getCategoryDiagnostics(categoryId: ID, days: number): Promise<CategoryDiagnostics>
  /** Re-runs filters and AI on rejected messages of the last N days with the current rules and prompts. Operator 👎 and applications are kept. */
  reprocessCategory(categoryId: ID, days: number): Promise<{ queued: number }>
  /** Posts a test alert or today's summary into the configured report group. */
  sendTestReport(stream: 'alerts' | 'summary'): Promise<{ ok: true }>
  runReportsNow(kind: 'categories' | 'alerts'): Promise<{ sent: number }>
  /** Models the connected AI provider offers right now, with prices when the provider reports them. */
  listAiModels(): Promise<AiModelsView>

  /** Neurocommenting projects: each has its own settings, accounts and channels; one may be tied to a category. */
  listNeurocommentCampaigns(): Promise<NeurocommentCampaignSummary[]>
  createNeurocommentCampaign(input: NeurocommentCampaignInput): Promise<NeurocommentCampaignSummary>
  /** Queued posts, published comments and the log of the project are deleted with it. */
  deleteNeurocommentCampaign(id: ID): Promise<void>
  /** Neurocommenting: AI comments under new posts of watched channels from the chosen accounts. */
  getNeurocomment(campaignId: ID): Promise<NeurocommentView>
  updateNeurocomment(campaignId: ID, patch: NeurocommentPatch): Promise<NeurocommentView>
  addNeurocommentChannels(campaignId: ID, links: string[]): Promise<{ added: number; invalid: { link: string; error: string }[] }>
  /** `resume` lifts an auto-pause and clears the account bans recorded for the channel. */
  updateNeurocommentChannel(id: ID, patch: { enabled?: boolean; resume?: boolean }): Promise<void>
  deleteNeurocommentChannel(id: ID): Promise<void>
  listNeurocomments(query: NeurocommentQuery): Promise<NeurocommentPage>
  getNeurocommentItem(id: ID): Promise<NeurocommentDetail>
  /** Synchronous: new variants + quality check; the result always waits for the operator. */
  regenerateNeurocomment(id: ID, input: { instructions?: string }): Promise<NeurocommentDetail>
  editNeurocommentVariant(id: ID, variantId: ID, text: string): Promise<NeurocommentDetail>
  selectNeurocommentVariant(id: ID, variantId: ID): Promise<NeurocommentDetail>
  approveNeurocomment(id: ID, input: { variantId?: ID }): Promise<NeurocommentDetail>
  rejectNeurocomment(id: ID, input: { reason?: string }): Promise<NeurocommentDetail>
  requeueNeurocomment(id: ID, stage: 'analysis' | 'generation'): Promise<NeurocommentDetail>
  getNeurocommentStats(query: NeurocommentStatsQuery): Promise<NeurocommentStats>
  /** Full pipeline on a pasted post (analysis → variants → quality) with draft settings; nothing is stored or published. */
  previewNeurocomment(input: { campaignId: ID; post: string; channelTitle?: string; settings?: Partial<NeurocommentSettings> }): Promise<NeurocommentTrial>
}

export interface AiModelOption {
  id: string
  name: string
  input: number | null
  output: number | null
}

export interface AiModelsView {
  models: AiModelOption[]
  /** Human-readable unit for input/output prices, e.g. «₽ за 1K токенов». */
  priceUnit: string
  error: string | null
}

export interface AiUsageBucket {
  calls: number
  cached: number
  tokens: number
  spend: number | null
  /** Spend is tokens × provider prices, not a measured balance drop. */
  estimated: boolean
  saved: number | null
}

export interface AiUsageView {
  balance: number | null
  currency: string
  balanceAt: string | null
  /** Provider has no balance endpoint we know of — spend cannot be measured. */
  balanceSupported: boolean
  /** Why the latest balance request failed, if it did. */
  balanceError: string | null
  today: AiUsageBucket
  month: AiUsageBucket
}

export interface FeedbackView {
  id: ID
  messageId: ID | null
  text: string
  chatTitle: string
  humanRelevant: boolean
  aiRelevant: boolean | null
  aiReason: string | null
  reactedBy: string | null
  createdAt: string
}

export type BotGroupRole = 'keywords' | 'applications' | 'replies'
export type BotGroupStatus = 'ok' | 'unknown' | 'left' | 'cannot_post' | 'not_admin'

export interface BotGroupCheck {
  chatId: string
  title: string
  roles: BotGroupRole[]
  status: BotGroupStatus
  /** Opens the group in Telegram: public link, invite link or t.me/c for members. */
  link: string | null
  error: string | null
}

export interface BotGroupsReport {
  botUsername: string | null
  live: boolean
  groups: BotGroupCheck[]
}

export interface FeedbackRow {
  applications: number
  rated: number
  up: number
  down: number
  /** Verdicts where the operator disagreed with AI № 1. */
  disagreed: number
}

export interface FeedbackReport {
  days: number
  totals: FeedbackRow
  categories: (FeedbackRow & { categoryId: ID; name: string })[]
  chats: (FeedbackRow & { chatId: ID | null; title: string; status: ChatStatus | null })[]
}

export interface ChatLossReport {
  lost24: number
  lost7: number
  /** Average per day over the week before the last 24 hours. */
  usualPerDay: number
  /** Why the last 24 hours look abnormal; null when they do not. */
  spike: string | null
  accounts: { accountId: ID; name: string; lost24: number; lost7: number; chats: number }[]
  recent: { title: string; accountName: string; at: string }[]
  daily: { day: string; count: number }[]
}

export interface CategoryReportSettings {
  enabled: boolean
  /** null — the default bot. */
  botId: ID | null
  chatId: string
  topicId: number | null
  period: 'daily' | 'weekly' | 'monthly'
  /** Local hour in the workspace timezone. */
  hour: number
  /** ISO weekday 1 (Mon) … 7 (Sun), used by weekly reports. */
  weekday: number
  /** After each report the AI analyst posts a diagnosis of the funnel, sources and chat losses. */
  agentEnabled: boolean
  /** Spam blocks, bans and lost sessions of the category's accounts are posted to the group right away. */
  alertsEnabled: boolean
  /** Each successful invite is posted to the group: account, invited person, target chat. */
  inviteNotify: boolean
  /** Payload of t.me/<bot>?startgroup=<code>: the group the bot is added to becomes this category's report group. */
  bindCode: string
  lastSentAt: string | null
  lastError: string | null
}

export type CategoryReportPatch = Partial<Omit<CategoryReportSettings, 'lastSentAt' | 'lastError' | 'bindCode'>>

export interface StopWordSuggestion {
  word: string
  /** 👎-rated texts containing the word. */
  down: number
  /** Accepted texts (👍 or live applications) containing it. */
  up: number
  example: string
}

export interface StopWordSuggestions {
  downTotal: number
  upTotal: number
  suggestions: StopWordSuggestion[]
}

export type DiagnosticStage =
  | 'pending'
  | 'config'
  | 'no_keyword'
  | 'stop_word'
  | 'duplicate'
  | 'limit'
  | 'filter_other'
  | 'ai1_rejected'
  | 'ai1_confidence'
  | 'operator'
  | 'error'
  | 'application'

export interface CategoryDiagnostics {
  days: number
  received: number
  lastReceivedAt: string | null
  stages: { stage: DiagnosticStage; count: number }[]
  /** Most frequent filter reasons, e.g. which stop word fires. */
  filterReasons: { reason: string; count: number }[]
  /** Latest AI № 1 refusals, to judge whether the prompt is too strict. */
  ai1Samples: { messageId: ID; text: string; reason: string; at: string }[]
}

export interface BotView {
  id: ID
  username: string
  name: string
  /** Last polling error; null when the bot answers. */
  problem: string | null
  polledAt: string | null
  groups: number
  categories: number
  /** Used by categories that have no bot chosen. */
  isDefault: boolean
}

export interface BotChatView {
  chatId: string
  title: string
  isForum: boolean
  canPost: boolean
  topics: { topicId: number; name: string | null }[]
}

export type SetupStepId = 'telegram' | 'account' | 'ai' | 'bot' | 'category' | 'delivery' | 'chats'

export interface SetupStep {
  id: SetupStepId
  done: boolean
  detail: string
}

export interface SetupStatus {
  steps: SetupStep[]
  ready: boolean
}

export type CatalogState = 'pending' | 'joined' | 'kicked' | 'failed'

export interface JoinQueueItem {
  catalogChatId: ID
  title: string | null
  link: string
  state: CatalogState
  nextAttemptAt: string
  attempts: number
  lastError: string | null
}

export interface JoinQueueAccount {
  accountId: ID
  accountName: string
  workCategoryName: string | null
  status: AccountStatus
  hasSession: boolean
  joined: number
  /** Waiting to be joined (includes kicked chats when auto-rejoin is on). */
  queued: number
  kicked: number
  failed: number
  /** Groups and channels the account is a member of right now. */
  memberChats: number
  /** Seats left under the Telegram limit after current memberships and queued joins. */
  freeSeats: number
  lastJoinAt: string | null
  /** Earliest moment the next join may run; null when nothing is queued. */
  nextJoinAt: string | null
  /** Lower bound for the last join of the current queue at the configured pace. */
  finishAt: string | null
  /** Telegram asked to wait (FloodWait) until this time. */
  floodUntil: string | null
  checkedAt: string | null
  nextCheckAt: string
  /** Next chats in line, then chats that need attention. */
  upcoming: JoinQueueItem[]
  problems: JoinQueueItem[]
}

export interface JoinQueueView {
  joinIntervalSeconds: number
  chatSyncIntervalMinutes: number
  autoRejoinKicked: boolean
  joinsPaused: boolean
  accounts: JoinQueueAccount[]
}

export interface CatalogAssignmentView {
  accountId: ID
  accountName: string
  /** Work category of the account, shown in brackets after its name. */
  accountCategory: string | null
  state: CatalogState
  chatId: ID | null
  lastError: string | null
  attempts: number
  nextAttemptAt: string
  joinedAt: string | null
  leftAt: string | null
  checkedAt: string | null
}

export interface CatalogChatView {
  id: ID
  link: string
  title: string | null
  username: string | null
  telegramId: string | null
  categoryId: ID | null
  categoryName: string | null
  note: string
  createdAt: string
  tags: { id: ID; name: string; source: 'ai' | 'manual' }[]
  region: { id: ID; name: string } | null
  taggedAt: string | null
  tagError: string | null
  assignments: CatalogAssignmentView[]
}

export interface ExtraChatView {
  chatId: ID
  accountId: ID
  accountName: string
  title: string
  username: string | null
  type: 'group' | 'supergroup' | 'channel'
  categoryName: string | null
  monitored: boolean
  memberSince: string
  /** Appeared after the account's chats were first imported — most likely someone added it. */
  isNew: boolean
}

export interface CatalogQuery {
  search?: string
  state?: CatalogState | 'all'
  categoryId?: ID | 'all'
  accountId?: ID | 'all'
  /** 'none' — без тегов. */
  tagId?: ID | 'all' | 'none'
  regionId?: ID | 'all' | 'none'
}

export interface CatalogPage extends Page<CatalogChatView> {
  stateTotals: Record<CatalogState, number>
}

export interface CatalogAddInput {
  links: string[]
  accountIds: ID[]
  categoryId: ID | null
  note?: string
  /** `distribute`: each chat goes to one account within its free seats. `all` (default): every account joins every chat. */
  mode?: 'all' | 'distribute'
  }
  
  export interface ReplierCoverage {
  /** Distinct chats of the category (by Telegram id). */
  chats: number
  /** Chats where at least one spammer is a member and can reply. */
  covered: number
  /** A spammer join is waiting in the queue. */
  queued: number
  /** Can be queued right away: the chat has a public link or a catalog entry. */
  joinable: number
  /** A spammer is already in the chat but it is not enabled for them yet — fixed by the join action. */
  inactive: number
  /** The last join attempt failed (link expired, banned, etc.). Retried by the join action. */
  failed: number
  /** Private chat without a link — the spammer has to be added by hand. */
  noLink: number
  /** A few chat titles nobody can reply in, for the warning. */
  samples: string[]
  spammers: { accountId: ID; name: string; chats: number; freeSeats: number }[]
  }

  export interface JoinSpammersResult {
  queued: number
  retried: number
  enabled: number
  /** Chats left without a spammer because every spammer hit the Telegram limit. */
  unassigned: number
  noLink: number
  }

  /** A pasted link whose chat the system already knows. */
  export interface CatalogLinkMatch {
  /** Same identity as chatLinkKey(): 'u:<username>' or 'i:<invite hash>'. */
  key: string
  /** catalog: already a catalog entry · accounts: not in the catalog, but an account is already a member. */
  source: 'catalog' | 'accounts'
  title: string | null
  categoryName: string | null
  /** Accounts that are members right now. */
  joinedAccounts: number
  }

  export interface CatalogAddResult {
  added: number
  updated: number
  invalid: { link: string; error: string }[]
  /** New join assignments created by this upload. */
  assigned: number
  /** Distribute mode: chats left without an account because every selected account is full. */
  unassigned: number
  /** Distribute mode: chats that already had an account and were left as is. */
  alreadyAssigned: number
  }

export class ServiceError extends Error {
  constructor(
    message: string,
    public field?: string,
  ) {
    super(message)
    this.name = 'ServiceError'
  }
}
