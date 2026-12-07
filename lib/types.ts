import type { TaskModels } from './ai-tasks'

export type ID = string

export type AccountStatus =
  | 'active'
  | 'connecting'
  | 'code_required'
  | 'password_required'
  | 'disconnected'
  | 'auth_required'
  | 'error'
  | 'paused'

/** The single job an account is given; 'universal' reads its chats and collects leads. */
export type AccountRole = 'universal' | 'sender' | 'spammer' | 'inviter' | 'neurocommenter'
export const ACCOUNT_ROLES: AccountRole[] = ['universal', 'sender', 'spammer', 'inviter', 'neurocommenter']
/** Only these roles feed their chats into parsing; every other role just sits in chats to do its own job. */
export const READING_ROLES: AccountRole[] = ['universal']
export const readsChats = (role: AccountRole) => READING_ROLES.includes(role)

export interface TelegramAccount {
  id: ID
  displayName: string
  username: string | null
  telegramId: string
  phoneMasked: string
  /** Full phone number in international format, e.g. +79991234567. */
  phone: string
  status: AccountStatus
  messagesProcessed: number
  lastActivityAt: string | null
  lastError: string | null
  comment: string
  /** Category the account works in; shown in brackets after its name. */
  workCategoryId: ID | null
  workCategoryName: string | null
  createdAt: string
}

export type ChatType = 'group' | 'supergroup' | 'channel'

export type ChatStatus = 'active' | 'stopped' | 'unavailable' | 'access_error' | 'pending'

export interface TelegramChat {
  id: ID
  title: string
  telegramId: string
  type: ChatType
  username: string | null
  accountId: ID
  categoryId: ID | null
  status: ChatStatus
  messagesProcessed: number
  lastMessagePreview: string | null
  lastActivityAt: string | null
}

export type CategoryStatus = 'active' | 'paused'

export interface ApplicationSettings {
  dedupeWindowHours: number
  maxPerChatPerDay: number
  /** Заявок от одного автора за 24 ч (0 — без ограничения). Авторы из списка «без лимита» не считаются. */
  maxPerAuthorPerDay: number
  /** Применять общие стоп-слова пространства вместе со своими правилами. */
  useGlobalStopWords: boolean
  /** Передавать AI и в заявку сообщение, на которое ответили, и предыдущие сообщения чата. */
  useMessageContext: boolean
  /** Сколько предыдущих сообщений чата брать в контекст (1–10). */
  contextSize: number
}

/** Часы и дни работы категории в часовом поясе пространства. */
export interface CategorySchedule {
  enabled: boolean
  /** 1 — понедельник … 7 — воскресенье. */
  days: number[]
  /** "HH:MM"; если from > to — окно через полночь (22:00–06:00). */
  from: string
  to: string
  /** defer — заявки создаются, а ответы авторам ждут начала окна; skip — сообщения вне окна не обрабатываются. */
  outside: 'defer' | 'skip'
}

/** Многошаговая переписка в ЛС после первого ответа. */
export interface CategoryDialog {
  enabled: boolean
  /** Цель и манера ведения диалога: что выяснить, к чему подвести. */
  prompt: string
  /** '' — модель ответа категории или модель по умолчанию. */
  model: string
  /** Сколько сообщений AI может отправить после первого ответа. */
  maxTurns: number
  /** Пауза перед ответом, чтобы переписка выглядела живой. */
  replyDelaySeconds: number
  /** Кому передать тёплого клиента: @username коллеги. */
  handoffContact: string
  /** Сообщение клиенту при передаче, {contact} — контакт коллеги. '' — передать молча. */
  handoffMessage: string
  /** Ответ, если клиент просит не писать. '' — просто замолчать. */
  stopMessage: string
}

/** Чаттеры сами участвуют в свежих обсуждениях чатов категории — отвечают на чужие сообщения как обычные участники. */
export interface CategoryChatActivity {
  enabled: boolean
  /** Роль, тон и тема реплик; общие правила (коротко, без ссылок и рекламы) добавляются автоматически. */
  prompt: string
  /** '' — модель ответа чаттера или модель по умолчанию. */
  model: string
  /** Telegram ID чатов, где чаттеры общаются. Пусто — все чаты категории, где чаттер состоит. */
  chatIds: string[]
  /** Сколько реплик один чаттер пишет за сутки во всех чатах. */
  perAccountPerDay: number
  /** Сколько реплик наших аккаунтов допускается в одном чате за сутки. */
  perChatPerDay: number
  /** Минимальная пауза между репликами одного чаттера, мин. */
  accountGapMinutes: number
  /** Минимальная пауза между нашими репликами в одном чате, мин. */
  chatGapMinutes: number
  /** На сообщения старше этого не отвечаем, мин. */
  freshMinutes: number
  /** Telegram ID группы, куда бот присылает каждую реплику чаттера. '' — отчёты выключены. */
  reportChatId: string
}

export type ConversationMode = 'auto' | 'handoff' | 'stopped' | 'done'
export type ConversationIntent = 'none' | 'interested' | 'buying' | 'refused'

export interface Category {
  id: ID
  slug: string
  name: string
  description: string
  status: CategoryStatus
  createdAt: string
  updatedAt: string
  applicationSettings: ApplicationSettings
  /** selected — только чаты, назначенные категории; all — также все не настроенные чаты аккаунтов. */
  chatScope: 'selected' | 'all'
  delivery: CategoryDelivery
  schedule: CategorySchedule
  dialog: CategoryDialog
  chatActivity: CategoryChatActivity
  replyRules: CategoryReplyRules
  /** Функции сверх парсера, подключённые к категории. */
  modules: CategoryModule[]
}

export const CATEGORY_MODULES = ['replies', 'bot', 'neurocommenting', 'invite', 'vk'] as const
export type CategoryModule = (typeof CATEGORY_MODULES)[number]

/** Контроль ответов сендера и чаттера: проверка текста, резервные модели, лимит и передача лида. */
export interface CategoryReplyRules {
  /** Промпт проверки готового текста сендера (ЛС). '' — без проверки. */
  senderCheckPrompt: string
  /** Промпт проверки готового текста чаттера (чат). '' — без проверки. */
  spammerCheckPrompt: string
  /** '' — модель по умолчанию. */
  checkModel: string
  /** regenerate — переписать один раз с учётом замечания; skip — сразу не отправлять. */
  onCheckFail: 'regenerate' | 'skip'
  /** Резервные модели по приоритету: берутся, если основная модель ответила ошибкой. */
  fallbackModels: string[]
  /** Максимум отправленных первых ответов за 24 часа; 0 — без лимита. */
  dailyReplyLimit: number
  /** Слова и фразы клиента, после которых AI прекращает переписку (в дополнение к встроенным). */
  stopWords: string[]
  /** Автор ответил чаттеру в чате — чаттер пишет служебное сообщение, а сендер открывает ЛС. */
  redirect: {
    enabled: boolean
    mode: 'template' | 'ai'
    template: string
    prompt: string
  }
}

export type ReplyRoute = 'auto' | 'private' | 'chat'

export interface CategoryDelivery {
  /** Telegram-группа, куда отправляются заявки категории. */
  notifyChatId: ID | null
  /** Аккаунт пишет автору (в ЛС или ответом в чат — по решению AI № 2). */
  replyEnabled: boolean
  /** template — фиксированный текст с подстановками; ai — текст пишет нейросеть по промпту. */
  replyMode: 'template' | 'ai'
  /** auto — маршрут выбирает AI № 2; private — всегда сендер в ЛС; chat — всегда чаттер в чате (AI № 2 не вызывается). */
  replyRoute: ReplyRoute
  replyTemplate: string
  replyPrompt: string
  /** Model for AI replies; '' — workspace default. */
  replyModel: string
  /** Пауза перед ответом сендера в ЛС, секунды. */
  replyDelaySeconds: number
  /** Telegram ID чатов, из которых сендер пишет авторам. Пусто — из всех. */
  replyChatIds: string[]
  /** Настройки чаттера (ответ в чате) — отдельно от сендера. */
  spammerReplyMode: 'template' | 'ai'
  spammerReplyTemplate: string
  spammerReplyPrompt: string
  spammerReplyModel: string
  /** Пауза перед ответом чаттера в чате, секунды. */
  spammerReplyDelaySeconds: number
  /** Telegram ID чатов, в которых чаттер отвечает. Пусто — во всех. */
  spammerReplyChatIds: string[]
  /** Тестовый режим: аккаунт не пишет автору, а публикует ответ в тестовую группу. false — боевой режим. */
  replyTestMode: boolean
  /** ID тестовой группы (-100…), в которой состоят сендеры и чаттеры категории. */
  replyTestChatId: string
  /** Аккаунты-отправители: пишут авторам заявок в ЛС. Пусто — пишет аккаунт-парсер. */
  senderAccountIds: ID[]
  /** Аккаунты-чаттеры: отвечают авторам прямо в чате. Пусто — отвечает аккаунт-парсер. */
  spammerAccountIds: ID[]
  bot: CategoryBotDelivery
}

export interface CategoryBotDelivery {
  /** Бот категории; null — первый подключённый бот. */
  botId: ID | null
  /** ID группы, куда бот для заявок пишет: -100… */
  chatId: string
  /** Супергруппа с топиками; false — обычная группа, все сообщения идут в общий чат. */
  useTopics: boolean
  keywordsTopicId: number | null
  applicationsTopicId: number | null
  repliesTopicId: number | null
  /** Отдельная группа для потока; '' — основная группа (chatId). */
  keywordsChatId: string
  applicationsChatId: string
  repliesChatId: string
  /** Сообщения, прошедшие ключевые слова (до проверки AI). */
  sendKeywords: boolean
  /** Заявки, прошедшие AI-отбор. */
  sendApplications: boolean
  /** Первый ответ автору и дальнейшая переписка. */
  sendReplies: boolean
}

export interface CategoryChange {
  id: ID
  categoryId: ID
  at: string
  author: string
  summary: string
}

export type FilterRuleType = 'include_any' | 'include_all' | 'exclude_any'
export type FilterMatchMode = 'word' | 'substring'

export interface FilterRule {
  id: ID
  name: string
  categoryId: ID
  chatId: ID | null
  type: FilterRuleType
  matchMode: FilterMatchMode
  values: string[]
  priority: number
  active: boolean
  createdAt: string
}

export type PromptStage = 'qualification' | 'routing'

export interface PromptVersion {
  version: number
  savedAt: string
  author: string
  note: string
  systemPrompt: string
  model: string
  temperature: number
}

export interface PromptConfiguration {
  id: ID
  categoryId: ID
  stage: PromptStage
  name: string
  model: string
  temperature: number
  systemPrompt: string
  /** Только для этапа квалификации: минимальная уверенность для прохождения. */
  minConfidence: number
  currentVersion: number
  versions: PromptVersion[]
}

export type Destination = 'private' | 'chat'

export type MessageOutcome = 'pending' | 'filtered_out' | 'ai1_rejected' | 'application' | 'error'

export type PipelineStage = 'received' | 'filter' | 'ai1' | 'ai2' | 'application'

export interface FilterMatch {
  ruleId: ID
  ruleName: string
  type: FilterRuleType
  value: string
}

export interface Ai1Result {
  relevant: boolean
  confidence: number
  reason: string
  latencyMs: number
}

export interface Ai2Result {
  destination: Destination
  reason: string
  latencyMs: number
}

export interface ProcessingResult {
  outcome: MessageOutcome
  failedStage: PipelineStage | null
  rejectionReason: string | null
  filterMatches: FilterMatch[]
  ai1: Ai1Result | null
  ai2: Ai2Result | null
  error: string | null
}

export interface ThreadMessage {
  author: string
  text: string
  /** Written by the author of the evaluated message. */
  sameAuthor: boolean
}

/** Conversation around a message: «а сколько стоит?» means nothing alone and is a lead after «нужен дизайн логотипа». */
export interface MessageThread {
  replyTo: ThreadMessage | null
  /** Oldest first. */
  before: ThreadMessage[]
}

export interface IncomingMessage {
  id: ID
  receivedAt: string
  accountId: ID
  chatId: ID
  categoryId: ID
  authorName: string
  authorUsername: string | null
  text: string
  thread: MessageThread | null
  result: ProcessingResult
}

export type ApplicationStatus = 'new' | 'in_progress' | 'done' | 'dismissed'

export interface Application {
  id: ID
  messageId: ID
  createdAt: string
  status: ApplicationStatus
  destination: Destination
}

export type EventLevel = 'info' | 'warning' | 'error'

export type EventType =
  | 'account_connected'
  | 'account_disconnected'
  | 'processing_started'
  | 'message_received'
  | 'filter_matched'
  | 'message_rejected'
  | 'ai1_started'
  | 'ai1_completed'
  | 'ai2_started'
  | 'application_created'
  | 'telegram_api_error'
  | 'ai_provider_error'
  | 'processing_error'
  | 'settings_changed'
  | 'application_delivered'
  | 'reply_sent'
  | 'delivery_error'
  | 'chat_joined'
  | 'chat_left'
  | 'operator_verdict'
  | 'alert_sent'
  | 'neurocomment_sent'
  | 'neurocomment_error'
  | 'provocation_sent'
  | 'provocation_error'
  | 'chat_activity_sent'
  | 'chat_activity_error'
  | 'node_event'

export interface SystemEvent {
  id: ID
  at: string
  level: EventLevel
  type: EventType
  accountId: ID | null
  chatId: ID | null
  categoryId: ID | null
  messageId: ID | null
  summary: string
  details: Record<string, unknown> | null
}

export interface AppSettings {
  workspaceName: string
  timezone: string
  processingConcurrency: number
  telegramRequestDelayMs: number
  aiProvider: 'vercel-ai-gateway' | 'openai-compatible'
  /** Base URL OpenAI-совместимого API (OpenAI, OpenRouter, DeepSeek…), только для aiProvider = openai-compatible. */
  aiBaseUrl?: string
  defaultModel: string
  /** Модели по типу работы; пусто — defaultModel. Своя модель категории или кампании важнее. */
  taskModels?: TaskModels
  aiTimeoutSeconds: number
  messageRetentionDays: number
  eventRetentionDays: number
  notifyOnAccountError: boolean
  notifyOnAiError: boolean
  notifyDailySummary: boolean
  sessionTimeoutMinutes: number
  /** Ошибки в колокольчике, появившиеся раньше этого момента, считаются прочитанными. */
  errorsReadAt?: string
  /** Как часто сверять реальный список чатов аккаунта с каталогом. */
  chatSyncIntervalMinutes: number
  /** Минимальная пауза между вступлениями одного аккаунта. */
  joinIntervalSeconds: number
  /** Автоматически вступать обратно, если аккаунт исключили из чата каталога. */
  autoRejoinKicked: boolean
  /** Все вступления по каталогу остановлены вручную; сверка чатов продолжает работать. */
  joinsPaused?: boolean
  /** Выходить из чатов, в которые аккаунт добавили посторонние (чатов нет в каталоге для этого аккаунта). */
  autoLeaveExtraChats: boolean
  /** Бот, который пишет тревоги и сводку; null — бот по умолчанию. */
  reportBotId?: ID | null
  /** Группа для тревог ('' — не отправлять) и топик в ней. */
  alertsChatId?: string
  alertsTopicId?: number | null
  /** Группа для ежедневной сводки ('' — не отправлять) и топик в ней. */
  summaryChatId?: string
  summaryTopicId?: number | null
  /** Час (в часовом поясе пространства), после которого отправляется сводка. */
  summaryHour?: number
  /** Час утренней сводки за последние 24 часа; null — утренней сводки нет. */
  summaryMorningHour?: number | null
  /** Вместе со сводкой присылать в ту же группу отчёт по каждой активной категории (утром и вечером). */
  summaryCategoryReports?: boolean
  /** Тревога, когда аккаунт получает спамблок (по умолчанию включена). */
  notifyOnSpamBlock?: boolean
  /** Тревога, если баланс AI-провайдера ниже порога (0 — выключено). */
  alertBalanceBelow?: number
  /** Тревога, если сообщения не приходят дольше N часов (0 — выключено). */
  alertSilenceHours?: number
  /** Тревога, если у категории нет новых заявок дольше N часов (0 — выключено, по умолчанию 8). */
  alertNoApplicationsHours?: number
  /** Тревога, если за сутки потеряно не меньше N чатов или их число резко выросло (0 — выключено, по умолчанию 10). */
  alertLostChatsPerDay?: number
  notifyOnBotRemoved?: boolean
}

export type Period = 'today' | '7d' | '30d'

export interface Page<T> {
  items: T[]
  total: number
  page: number
  pageSize: number
}

export type SortDirection = 'asc' | 'desc'
