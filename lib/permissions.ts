export const SECTIONS = ['applications', 'accounts', 'sources', 'processing', 'system', 'settings', 'admins'] as const
export type Section = (typeof SECTIONS)[number]
export type Level = 'none' | 'view' | 'edit'
export type Permissions = Partial<Record<Section, Level>>

export const SECTION_LABELS: Record<Section, string> = {
  applications: 'Заявки и качество',
  accounts: 'Аккаунты и покупка',
  sources: 'Чаты, каталог, поиск',
  processing: 'Категории и обработка',
  system: 'Схема и журнал событий',
  settings: 'Настройки и интеграции',
  admins: 'Администраторы',
}

export const SECTION_HINTS: Record<Section, string> = {
  applications: 'Заявки, статусы, блокировка авторов, оценки качества',
  accounts: 'Telegram-аккаунты, здоровье, покупка на LOLZ, ключи API',
  sources: 'Список чатов, каталог, теги и регионы, поиск новых чатов',
  processing: 'Категории, промпты, стоп-слова, нейрокомментинг, провокатор, доставка',
  system: 'Схема системы и журнал событий',
  settings: 'Параметры панели, ключи нейросети и интеграций, боты',
  admins: 'Просмотр журнала действий; изменение — управление администраторами',
}

export const LEVEL_LABELS: Record<Level, string> = { none: 'Нет доступа', view: 'Только просмотр', edit: 'Просмотр и изменение' }

const RANK: Record<Level, number> = { none: 0, view: 1, edit: 2 }

export const FULL_ACCESS: Permissions = Object.fromEntries(SECTIONS.map((s) => [s, 'edit'])) as Permissions

export function levelOf(p: Permissions, section: Section): Level {
  return p[section] ?? 'none'
}

export function hasLevel(p: Permissions, section: Section, need: 'view' | 'edit') {
  return RANK[levelOf(p, section)] >= RANK[need]
}

/** True when `holder` has at least the level of `other` in every section. */
export function covers(holder: Permissions, other: Permissions) {
  return SECTIONS.every((s) => RANK[levelOf(holder, s)] >= RANK[levelOf(other, s)])
}

export function normalizePermissions(raw: unknown): Permissions {
  const out: Permissions = {}
  if (!raw || typeof raw !== 'object') return out
  for (const s of SECTIONS) {
    const v = (raw as Record<string, unknown>)[s]
    if (v === 'view' || v === 'edit') out[s] = v
  }
  return out
}

export function describePermissions(p: Permissions) {
  const edit = SECTIONS.filter((s) => p[s] === 'edit').length
  const view = SECTIONS.filter((s) => p[s] === 'view').length
  if (edit === SECTIONS.length) return 'Полный доступ'
  if (edit + view === 0) return 'Нет доступа'
  return [edit ? `изменение: ${edit}` : '', view ? `просмотр: ${view}` : ''].filter(Boolean).join(' · ')
}

export const ROLE_PRESETS: { id: string; label: string; description: string; permissions: Permissions }[] = [
  {
    id: 'manager',
    label: 'Управляющий',
    description: 'Всё, кроме администраторов: просмотр журнала действий',
    permissions: { applications: 'edit', accounts: 'edit', sources: 'edit', processing: 'edit', system: 'edit', settings: 'edit', admins: 'view' },
  },
  {
    id: 'operator',
    label: 'Оператор заявок',
    description: 'Работает с заявками, остальное — только просмотр',
    permissions: { applications: 'edit', accounts: 'view', sources: 'view', processing: 'view' },
  },
  {
    id: 'content',
    label: 'Контент и чаты',
    description: 'Чаты, каталог, категории, нейрокомментинг; заявки — просмотр',
    permissions: { applications: 'view', sources: 'edit', processing: 'edit' },
  },
  {
    id: 'accounts',
    label: 'Аккаунты',
    description: 'Аккаунты и покупка, здоровье; чаты — просмотр',
    permissions: { accounts: 'edit', sources: 'view', system: 'view' },
  },
  {
    id: 'viewer',
    label: 'Наблюдатель',
    description: 'Только просмотр, без настроек и администраторов',
    permissions: { applications: 'view', accounts: 'view', sources: 'view', processing: 'view', system: 'view' },
  },
]

/** Path prefix → section. Pages not listed (the overview) are open to every administrator. */
const PATH_SECTIONS: [string, Section][] = [
  ['/applications', 'applications'],
  ['/quality', 'applications'],
  ['/lead-sorting', 'applications'],
  ['/bases', 'processing'],
  ['/inviting', 'processing'],
  ['/vk', 'processing'],
  ['/accounts', 'accounts'],
  ['/account-health', 'accounts'],
  ['/lolz', 'accounts'],
  ['/nodes', 'accounts'],
  ['/chats', 'sources'],
  ['/catalog', 'sources'],
  ['/discovery', 'sources'],
  ['/categories', 'processing'],
  ['/guard', 'processing'],
  ['/neurocommenting', 'processing'],
  ['/provocations', 'processing'],
  ['/boost', 'processing'],
  ['/reposts', 'processing'],
  ['/system', 'system'],
  ['/events', 'system'],
  ['/settings', 'settings'],
  ['/admins', 'admins'],
]

export function sectionForPath(pathname: string): Section | null {
  for (const [prefix, section] of PATH_SECTIONS) {
    if (pathname === prefix || pathname.startsWith(`${prefix}/`)) return section
  }
  return null
}

const SECTION_METHODS: Record<Section, string[]> = {
  applications: [
    'listMessages', 'getMessage', 'setApplicationStatus', 'listFeedback', 'deleteFeedback', 'getFeedbackReport', 'blockMessageAuthor',
    'getLeadSortingStats', 'listSortedLeads', 'listLeadPairs', 'setLeadPairStatus', 'listVkLeads', 'setVkLeadStatus',
  ],
  accounts: [
    'getAccount', 'createAccount', 'importAccountSession', 'updateAccount', 'requestApiCredentialsCode', 'fetchApiCredentials', 'getLocalAgent',
    'revealAccountApiCredentials', 'setAccountProcessing', 'startAccountAuth', 'resendAuthCode', 'qrLogin', 'submitAuthCode',
    'submitAuthPassword', 'syncAccountChats', 'requestServiceMessages', 'listServiceMessages', 'deleteAccount', 'getAccountHealth',
    'listAccountIncidents', 'checkSpamBot', 'getLolzStatus', 'setLolzSettings', 'searchLolz', 'buyLolzAccount', 'advanceLolzPurchase',
    'listLolzPurchases', 'listVkAccounts', 'addVkAccount', 'updateVkAccount', 'deleteVkAccount',
    'getNodes', 'updateNode', 'deleteNode', 'assignAccountsToNode', 'distributeAccounts', 'cleanAccounts', 'getAccountImport', 'setAccountImport', 'retryAccountImport',
  ],
  sources: [
    'joinChat', 'leaveChat', 'listChats', 'getChat', 'bulkUpdateChats', 'deleteChats', 'listCatalog', 'listCatalogPage', 'listCategoryCatalog',
    'updateCategoryCatalog', 'addCatalogChats', 'getCatalogLinkMatches', 'updateCatalogChat', 'retryCatalogJoin', 'deleteCatalogChat', 'importChatsToCatalog',
    'suggestCategoryChats', 'reconcileCatalogNow', 'getJoinQueue', 'getReplierCoverage', 'joinSpammersToChats', 'listExtraChats',
    'adoptExtraChats', 'leaveExtraChats', 'getChatTaxonomy', 'setChatTaxonomy', 'tagCatalogChats', 'setCatalogChatTags', 'setChatExcluded',
    'getDiscoveryStatus', 'startChatSearch', 'getChatSearch', 'setDiscoveryToken', 'getChatLossReport', 'getAudienceReport',
  ],
  processing: [
    'createCategory', 'updateCategory', 'deleteCategory', 'listCategoryChanges', 'listRules', 'createRule', 'updateRule', 'deleteRule',
    'listPrompts', 'savePromptVersion', 'applyDefaultModel', 'previewReply', 'testBotDelivery', 'listBots', 'listBotChats',
    'checkCategoryBotGroups', 'getCategoryReport', 'updateCategoryReport', 'previewCategoryReport', 'previewCategoryAgent', 'sendCategoryReportNow',
    'suggestStopWords', 'addStopWords', 'getCategoryDiagnostics', 'reprocessCategory', 'sendTestReport', 'runReportsNow', 'listAiModels', 'listNeurocommentCampaigns', 'createNeurocommentCampaign',
    'deleteNeurocommentCampaign', 'getNeurocomment', 'updateNeurocomment',
    'addNeurocommentChannels', 'updateNeurocommentChannel', 'deleteNeurocommentChannel', 'listNeurocomments', 'getNeurocommentItem',
    'regenerateNeurocomment', 'editNeurocommentVariant', 'selectNeurocommentVariant', 'approveNeurocomment', 'rejectNeurocomment',
    'requeueNeurocomment', 'getNeurocommentStats', 'previewNeurocomment', 'getCategoryDialogs', 'getChatActivity', 'setConversationMode',
    'listProvocationScenarios', 'saveProvocationScenario', 'deleteProvocationScenario', 'planProvocations', 'listProvocations',
    'cancelProvocation', 'previewProvocation', 'listAuthorEntries', 'addAuthorEntries', 'deleteAuthorEntry', 'getGlobalStopWords',
    'setGlobalStopWords', 'previewFilters', 'getAiCostReport', 'getAiUsage',
    'getCategoryGrowth', 'updateCategoryGrowth', 'setCategoryModule', 'reanalyzeLeads', 'listInviteTasks', 'retryInviteTask', 'inviteExistingLeads',
    'listJoinActivity', 'listLeadBases', 'saveLeadBase', 'deleteLeadBase', 'addBaseEntries', 'listBaseEntries', 'deleteBaseEntry',
    'searchInBases', 'listBaseCampaigns', 'saveBaseCampaign', 'deleteBaseCampaign', 'listCampaignTargets', 'previewBaseMessage',
    'listVkSources', 'addVkSources', 'updateVkSource', 'deleteVkSource', 'runVkNow',
    'listBoostCampaigns', 'getBoostPool', 'saveBoostCampaign', 'deleteBoostCampaign', 'startBoostSubscribe', 'clearBoostQueue', 'listBoostTasks', 'getBoostMutual', 'saveBoostMutual',
    'listRepostSources', 'saveRepostSource', 'deleteRepostSource', 'setRepostAccounts', 'requestRepostChannels', 'retryRepostFailed', 'listRepostPosts',
  ],
  system: ['listEvents'],
  settings: ['updateSettings', 'getIntegrations', 'updateIntegrations', 'addBot', 'deleteBot'],
  admins: ['listAdmins', 'listAuditLog', 'createAdmin', 'updateAdmin', 'resetAdminPassword', 'deleteAdmin'],
}

/** Needed by every page of the shell, so any signed-in administrator may call them. Not written to the audit log. */
export const COMMON_METHODS = new Set([
  'getMe', 'setMyPref', 'changeMyPassword', 'getSystemStatus', 'getSetupStatus', 'getOverview', 'getActivity', 'getSettings',
  'listAccounts', 'runCycle', 'markErrorsRead', 'listCategories', 'getCategory',
])

/** Reads that expose secrets, so they need the right to change. */
const SENSITIVE_READS = new Set(['getLocalAgent', 'revealAccountApiCredentials'])

const METHOD_SECTION = new Map<string, Section>(SECTIONS.flatMap((s) => SECTION_METHODS[s].map((m) => [m, s] as const)))

export interface MethodRule {
  section: Section | null
  level: 'view' | 'edit'
  audit: boolean
}

export function methodRule(method: string): MethodRule | null {
  const isRead = /^(get|list|preview|search|suggest)[A-Z]/.test(method) && !SENSITIVE_READS.has(method)
  const level = isRead ? 'view' : 'edit'
  if (COMMON_METHODS.has(method)) return { section: null, level, audit: false }
  const section = METHOD_SECTION.get(method)
  return section ? { section, level, audit: level === 'edit' } : null
}

export function allMappedMethods() {
  return [...COMMON_METHODS, ...METHOD_SECTION.keys()]
}
