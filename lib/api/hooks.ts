'use client'

import useSWR, { mutate as globalMutate } from 'swr'
import { httpService } from './http-client'
import type { AccountStatus, ID, Period } from '../types'
import type { NeurocommentQuery, NeurocommentStatsQuery } from '../neurocomment'
import type { ProvocationQuery } from './engagement'
import type { BoostTaskQuery } from './boost'
import type { RepostStatus } from './repost'
import type { InviteStatus, LeadPair, LeadTag, VkLeadStatus } from './growth'
import type { AuditQuery } from './admins'
import type { AuthorEntryQuery } from './guard'
import type { AccountView, CatalogQuery, ChatQuery, DataService, EventQuery, MessageQuery, ServiceMessages } from './service'

/** Single data source for the admin panel: the backend API (POST /api/rpc/*). */
export const api: DataService = httpService

type Resource =
  | 'system'
  | 'overview'
  | 'activity'
  | 'accounts'
  | 'catalog'
  | 'bot-chats'
  | 'bots'
  | 'setup'
  | 'account'
  | 'service-messages'
  | 'chats'
  | 'chat'
  | 'categories'
  | 'category'
  | 'category-catalog'
  | 'category-changes'
  | 'rules'
  | 'prompts'
  | 'messages'
  | 'message'
  | 'events'
  | 'settings'
  | 'integrations'
  | 'ai-usage'
  | 'ai-models'
  | 'feedback'
  | 'bot-groups'
  | 'feedback-report'
  | 'category-report'
  | 'stop-suggestions'
  | 'diagnostics'
  | 'neurocomment'
  | 'neurocomment-campaigns'
  | 'neurocomments'
  | 'neurocomment-item'
  | 'neurocomment-stats'
  | 'audience'
  | 'ai-costs'
  | 'account-health'
  | 'account-incidents'
  | 'discovery'
  | 'chat-search'
  | 'lolz'
  | 'lolz-purchases'
  | 'author-entries'
  | 'global-stop-words'
  | 'provocations'
  | 'provocation-scenarios'
  | 'category-growth'
  | 'lead-stats'
  | 'sorted-leads'
  | 'lead-pairs'
  | 'invite-tasks'
  | 'join-activity'
  | 'lead-bases'
  | 'base-entries'
  | 'base-campaigns'
  | 'campaign-targets'
  | 'vk-accounts'
  | 'vk-sources'
  | 'vk-leads'
  | 'chat-taxonomy'
  | 'category-dialogs'
  | 'me'
  | 'admins'
  | 'audit'
  | 'nodes'
  | 'account-import'
  | 'boost-campaigns'
  | 'boost-pool'
  | 'boost-mutual'
  | 'boost-tasks'
  | 'repost-sources'
  | 'repost-posts'

/** Сбрасывает кэш указанных ресурсов после изменения данных. */
export function revalidate(...resources: Resource[]) {
  return globalMutate((key) => Array.isArray(key) && resources.includes(key[0] as Resource))
}

const opts = { keepPreviousData: true, revalidateOnFocus: false }
/** Data that the Telegram worker changes in the background is polled so new messages appear without reloading. */
const live = { ...opts, revalidateOnFocus: true, refreshInterval: 10_000 }

const TRANSITIONAL: AccountStatus[] = ['connecting', 'code_required', 'password_required']
export const isTransitional = (status: AccountStatus | undefined) => !!status && TRANSITIONAL.includes(status)
const accountsRefresh = (data?: AccountView[]) => (data?.some((a) => isTransitional(a.status)) ? 2_000 : 10_000)
const accountRefresh = (data?: AccountView) => (isTransitional(data?.status) ? 1_500 : 10_000)

export const useSystemStatus = () => useSWR(['system'], () => api.getSystemStatus(), { ...live, refreshInterval: 15_000 })

export const useOverview = (period: Period) =>
  useSWR(['overview', period], () => api.getOverview(period), live)

export const useActivity = (filter: { accountId?: ID; categoryId?: ID; chatId?: ID }, period: Period) =>
  useSWR(['activity', filter, period], () => api.getActivity(filter, period), live)

export const useLocalAgent = (enabled = true) =>
  useSWR(enabled ? ['local-agent'] : null, () => api.getLocalAgent(), { revalidateOnFocus: true, refreshInterval: 4_000 })

export const useAccounts = () => useSWR(['accounts'], () => api.listAccounts(), { ...opts, refreshInterval: accountsRefresh })
export const useAccount = (id: ID | null) =>
  useSWR(id ? ['account', id] : null, () => api.getAccount(id!), { ...opts, refreshInterval: accountRefresh })

/** Polls fast while a request is in flight or a code arrived in the last 2 minutes; the VPS worker also stores codes live. */
const serviceMessagesRefresh = (data?: ServiceMessages) => {
  const r = data?.request
  if (r && (r.status === 'pending' || r.status === 'running')) return 1_500
  const recent = (iso?: string | null) => !!iso && Date.now() - new Date(iso).getTime() < 120_000
  return recent(r?.createdAt) || recent(data?.messages[0]?.sentAt) ? 3_000 : 15_000
}
export const useServiceMessages = (id: ID) =>
  useSWR(['service-messages', id], () => api.listServiceMessages(id), { ...opts, refreshInterval: serviceMessagesRefresh })

export const useChats = (q: ChatQuery | null) => useSWR(q ? ['chats', q] : null, () => api.listChats(q!), live)
export const useChat = (id: ID | null) => useSWR(id ? ['chat', id] : null, () => api.getChat(id!), opts)

export const useCategories = () => useSWR(['categories'], () => api.listCategories(), opts)
export const useCategory = (id: ID) => useSWR(['category', id], () => api.getCategory(id), opts)
export const useCategoryChanges = (id: ID) =>
  useSWR(['category-changes', id], () => api.listCategoryChanges(id), opts)

export const useRules = (q: { categoryId?: ID; search?: string }) =>
  useSWR(['rules', q], () => api.listRules(q), opts)

export const usePrompts = (categoryId: ID | null) =>
  useSWR(categoryId ? ['prompts', categoryId] : null, () => api.listPrompts(categoryId!), opts)

export const useMessages = (q: MessageQuery | null) =>
  useSWR(q ? ['messages', q] : null, () => api.listMessages(q!), live)
export const useMessage = (id: ID) => useSWR(['message', id], () => api.getMessage(id), live)

export const useEvents = (q: EventQuery | null) =>
  useSWR(q ? ['events', q] : null, () => api.listEvents(q!), live)

export const useSettings = () => useSWR(['settings'], () => api.getSettings(), opts)
export const useExtraChats = () => useSWR(['catalog', 'extra'], () => api.listExtraChats(), live)
export const useCatalog = (q: CatalogQuery) => useSWR(['catalog', q], () => api.listCatalog(q), live)
export const useCatalogPage = (q: CatalogQuery, page: number, pageSize: number) =>
  useSWR(['catalog', 'page', q, page, pageSize], () => api.listCatalogPage(q, page, pageSize), live)
export const useCatalogLinkMatches = (links: string[]) =>
  useSWR(links.length ? ['catalog', 'link-matches', links.join('\n')] : null, () => api.getCatalogLinkMatches(links), opts)
export const useJoinQueue = () => useSWR(['catalog', 'queue'], () => api.getJoinQueue(), live)
export const useCategoryCatalog = (categoryId: ID | null) => useSWR(categoryId ? ['category-catalog', categoryId] : null, () => api.listCategoryCatalog(categoryId!), live)
export const useBotChats = (botId: ID | null) => useSWR(['bot-chats', botId], () => api.listBotChats(botId), { ...opts, refreshInterval: 10_000 })
export const useBots = () => useSWR(['bots'], () => api.listBots(), { ...opts, refreshInterval: 30_000 })
export const useSetupStatus = () => useSWR(['setup'], () => api.getSetupStatus(), { ...opts, refreshInterval: 15_000 })
export const useIntegrations = () => useSWR(['integrations'], () => api.getIntegrations(), opts)
export const useAiModels = () => useSWR(['ai-models'], () => api.listAiModels(), { ...opts, revalidateOnFocus: false, dedupingInterval: 5 * 60_000 })
export const useAiUsage = () => useSWR(['ai-usage'], () => api.getAiUsage(), { ...opts, refreshInterval: 60_000 })
export const useFeedback = (categoryId: ID) => useSWR(['feedback', categoryId], () => api.listFeedback(categoryId), live)
export const useCategoryBotGroups = (categoryId: ID | null) =>
  useSWR(categoryId ? ['bot-groups', categoryId] : null, () => api.checkCategoryBotGroups(categoryId!, false), opts)
export const useFeedbackReport = (days: number) => useSWR(['feedback-report', days], () => api.getFeedbackReport(days), opts)
export const useChatLossReport = () => useSWR('chat-loss-report', () => api.getChatLossReport(), { ...opts, refreshInterval: 60_000 })
export const useCategoryReport = (categoryId: ID) =>
  useSWR(['category-report', categoryId], () => api.getCategoryReport(categoryId), opts)
export const useStopWordSuggestions = (categoryId: ID) => useSWR(['stop-suggestions', categoryId], () => api.suggestStopWords(categoryId), opts)
export const useCategoryDiagnostics = (categoryId: ID, days: number) =>
  useSWR(['diagnostics', categoryId, days], () => api.getCategoryDiagnostics(categoryId, days), opts)
export const useCategoryGrowth = (categoryId: ID) => useSWR(['category-growth', categoryId], () => api.getCategoryGrowth(categoryId), opts)
export const useLeadStats = (categoryId?: ID) => useSWR(['lead-stats', categoryId ?? ''], () => api.getLeadSortingStats({ categoryId }), { ...opts, refreshInterval: 30_000 })
export const useSortedLeads = (query: { categoryId?: ID; tag?: LeadTag; page: number }) =>
  useSWR(['sorted-leads', JSON.stringify(query)], () => api.listSortedLeads({ ...query, pageSize: 25 }), { ...opts, refreshInterval: 30_000 })
export const useLeadPairs = (query: { categoryId?: ID; status?: LeadPair['status']; page: number }) =>
  useSWR(['lead-pairs', JSON.stringify(query)], () => api.listLeadPairs(query), { ...opts, refreshInterval: 30_000 })
export const useInviteTasks = (query: { categoryId?: ID; status?: InviteStatus; page: number }) =>
  useSWR(['invite-tasks', JSON.stringify(query)], () => api.listInviteTasks(query), live)
export const useJoinActivity = (categoryId?: ID) => useSWR(['join-activity', categoryId ?? ''], () => api.listJoinActivity({ categoryId }), { ...opts, refreshInterval: 30_000 })
export const useLeadBases = () => useSWR(['lead-bases'], () => api.listLeadBases(), opts)
export const useBaseEntries = (baseId: ID | null, query: { search: string; page: number }) =>
  useSWR(baseId ? ['base-entries', baseId, JSON.stringify(query)] : null, () => api.listBaseEntries(baseId!, query), opts)
export const useBaseCampaigns = () => useSWR(['base-campaigns'], () => api.listBaseCampaigns(), live)
export const useCampaignTargets = (campaignId: ID | null, query: { status?: InviteStatus; page: number }) =>
  useSWR(campaignId ? ['campaign-targets', campaignId, JSON.stringify(query)] : null, () => api.listCampaignTargets(campaignId!, query), live)
export const useVkAccounts = () => useSWR(['vk-accounts'], () => api.listVkAccounts(), opts)
export const useVkSources = (categoryId?: ID) => useSWR(['vk-sources', categoryId ?? ''], () => api.listVkSources({ categoryId }), { ...opts, refreshInterval: 30_000 })
export const useVkLeads = (query: { categoryId?: ID; status?: VkLeadStatus; page: number }) =>
  useSWR(['vk-leads', JSON.stringify(query)], () => api.listVkLeads(query), { ...opts, refreshInterval: 30_000 })
export const useNeurocommentCampaigns = () => useSWR(['neurocomment-campaigns'], () => api.listNeurocommentCampaigns(), live)
export const useNeurocomment = (campaignId: ID) => useSWR(['neurocomment', campaignId], () => api.getNeurocomment(campaignId), live)
export const useNeurocomments = (q: NeurocommentQuery) => useSWR(['neurocomments', q], () => api.listNeurocomments(q), live)
export const useNeurocommentItem = (id: ID) => useSWR(['neurocomment-item', id], () => api.getNeurocommentItem(id), live)
export const useNeurocommentStats = (q: NeurocommentStatsQuery) => useSWR(['neurocomment-stats', q], () => api.getNeurocommentStats(q), live)

/**
 * Serverless mode (no VPS worker): while the panel is open it drives processing cycles itself —
 * read new messages, run filters/AI, send notifications and replies. A cron on /api/cron/tick does the same when closed.
 */
export function useServerlessCycle(enabled: boolean) {
  return useSWR(
    enabled ? ['cycle'] : null,
    async () => {
      const r = await api.runCycle()
      if ((r.stored ?? 0) + (r.processed ?? 0) + (r.delivered ?? 0) + (r.commands ?? 0) > 0) {
        void revalidate('messages', 'message', 'overview', 'activity', 'events', 'accounts', 'account', 'chats', 'system')
      }
      return r
    },
    { refreshInterval: 30_000, revalidateOnFocus: false, dedupingInterval: 20_000, errorRetryInterval: 30_000 },
  )
}

export function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : 'Неизвестная ошибка'
}

// ───────────── Insights & tools ─────────────

export const useAudienceReport = (categoryId: ID, days: number) =>
  useSWR(['audience', categoryId, days], () => api.getAudienceReport(categoryId, days), opts)
export const useAiCostReport = (days: number) => useSWR(['ai-costs', days], () => api.getAiCostReport(days), opts)
export const useAccountHealth = () =>
  useSWR(['account-health'], () => api.getAccountHealth(), {
    ...opts,
    refreshInterval: (data) => (data?.accounts.some((a) => a.spamCheckQueued) ? 4_000 : 30_000),
  })
export const useAccountIncidents = (accountId: ID | null) =>
  useSWR(accountId ? ['account-incidents', accountId] : null, () => api.listAccountIncidents(accountId!), opts)
export const useDiscoveryStatus = () => useSWR(['discovery'], () => api.getDiscoveryStatus(), opts)
export const useChatSearch = (id: ID | null) =>
  useSWR(id ? ['chat-search', id] : null, () => api.getChatSearch(id!), {
    ...opts,
    refreshInterval: (data) => (data?.status === 'pending' ? 2_000 : 0),
  })
export const useNodes = () => useSWR(['nodes'], () => api.getNodes(), { ...live, refreshInterval: 15_000 })
export const useAccountImport = () => useSWR(['account-import'], () => api.getAccountImport(), { ...live, refreshInterval: 20_000 })
export const useBoostCampaigns = () => useSWR(['boost-campaigns'], () => api.listBoostCampaigns(), { ...live, refreshInterval: 30_000 })
export const useBoostPool = () => useSWR(['boost-pool'], () => api.getBoostPool(), opts)
export const useBoostMutual = () => useSWR(['boost-mutual'], () => api.getBoostMutual(), { ...opts, refreshInterval: 60_000 })
export const useBoostTasks = (query: BoostTaskQuery) =>
  useSWR(['boost-tasks', JSON.stringify(query)], () => api.listBoostTasks(query), { ...opts, refreshInterval: 20_000 })
export const useRepostSources = () => useSWR(['repost-sources'], () => api.listRepostSources(), { ...live, refreshInterval: 20_000 })
export const useRepostPosts = (query: { sourceId?: ID; status?: RepostStatus }) =>
  useSWR(['repost-posts', JSON.stringify(query)], () => api.listRepostPosts({ ...query, limit: 60 }), { ...opts, refreshInterval: 20_000 })
export const useLolzStatus = () => useSWR(['lolz'], () => api.getLolzStatus(), opts)
export const useLolzPurchases = () => useSWR(['lolz-purchases'], () => api.listLolzPurchases(), opts)

// ───────────── Lead guard ─────────────

export const useAuthorEntries = (query: AuthorEntryQuery) =>
  useSWR(['author-entries', JSON.stringify(query)], () => api.listAuthorEntries(query), { ...opts, keepPreviousData: true })
export const useGlobalStopWords = () => useSWR(['global-stop-words'], () => api.getGlobalStopWords(), opts)

// ───────────── Engagement ─────────────

export const useCategoryDialogs = (categoryId: ID) =>
  useSWR(['category-dialogs', categoryId], () => api.getCategoryDialogs(categoryId), { ...opts, refreshInterval: 30_000 })
export const useChatActivity = (categoryId: ID) =>
  useSWR(['category', 'chat-activity', categoryId], () => api.getChatActivity(categoryId), { ...opts, refreshInterval: 30_000 })
export const useProvocationScenarios = () => useSWR(['provocation-scenarios'], () => api.listProvocationScenarios(), { ...opts, refreshInterval: 30_000 })
export const useProvocations = (query: ProvocationQuery) =>
  useSWR(['provocations', JSON.stringify(query)], () => api.listProvocations(query), { ...opts, refreshInterval: 20_000 })
export const useChatTaxonomy = () => useSWR(['chat-taxonomy'], () => api.getChatTaxonomy(), opts)

// ───────────── Administrators ─────────────
export const useMe = () => useSWR(['me'], () => api.getMe(), { ...opts, revalidateOnFocus: true, shouldRetryOnError: false })
export const useAdmins = (enabled = true) => useSWR(enabled ? ['admins'] : null, () => api.listAdmins(), opts)
export const useAuditLog = (query: AuditQuery, enabled = true) =>
  useSWR(enabled ? ['audit', JSON.stringify(query)] : null, () => api.listAuditLog(query), { ...opts, refreshInterval: 15_000 })
