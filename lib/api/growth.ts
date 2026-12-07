import type { BaseCheckSettings, BaseEntryKind, InviteSettings, LeadAnalysisSettings, VkSettings } from '../growth-settings'
import type { CategoryModule, ID, Page } from '../types'

// ───────────── Category settings ─────────────

export interface CategoryGrowth {
  leadAnalysis: LeadAnalysisSettings
  baseCheck: BaseCheckSettings
  invite: InviteSettings
  vk: VkSettings
}

// ───────────── Lead sorting ─────────────

export type LeadSide = 'buyer' | 'seller' | 'unknown'

export interface LeadAnalysis {
  wantsToBuy: boolean
  wantsCall: boolean
  irrelevant: boolean
  relevance: number
  side: LeadSide
  summary: string
  reason: string
}

export type LeadTag = 'buy' | 'call' | 'irrelevant' | 'buyer' | 'seller' | 'base' | 'pending'

export interface SortedLead {
  applicationId: ID
  messageId: ID
  categoryId: ID | null
  categoryName: string | null
  chatTitle: string
  authorName: string
  authorUsername: string | null
  text: string
  status: string
  analysis: LeadAnalysis | null
  analysisError: string | null
  baseHit: string | null
  createdAt: string
}

export interface LeadSortingStats {
  total: number
  analyzed: number
  pending: number
  buy: number
  call: number
  irrelevant: number
  buyer: number
  seller: number
  base: number
  pairs: number
}

export interface LeadPair {
  id: ID
  categoryName: string | null
  score: number
  reason: string
  status: 'new' | 'contacted' | 'dismissed'
  buyer: { applicationId: ID; authorName: string; authorUsername: string | null; text: string; chatTitle: string }
  seller: { applicationId: ID; authorName: string; authorUsername: string | null; text: string; chatTitle: string }
  createdAt: string
}

// ───────────── Invites and join activity ─────────────

export type InviteStatus = 'pending' | 'done' | 'failed' | 'skipped'

export interface InviteTaskItem {
  id: ID
  categoryName: string | null
  authorName: string
  authorUsername: string | null
  target: string
  mode: 'add' | 'link'
  /** lead — автор заявки; chat — просто писал в чате-источнике. */
  source: 'lead' | 'chat'
  accountName: string | null
  status: InviteStatus
  error: string | null
  attempts: number
  nextAttemptAt: string
  doneAt: string | null
  createdAt: string
}

export interface JoinActivityItem {
  catalogChatId: ID
  chatTitle: string
  accountName: string
  joinedAt: string | null
  activityAt: string | null
  note: string | null
}

// ───────────── Bases and campaigns ─────────────

export interface LeadBase {
  id: ID
  name: string
  note: string
  counts: { username: number; phone: number; user_id: number }
  createdAt: string
  updatedAt: string
}

export interface LeadBaseEntry {
  id: ID
  kind: BaseEntryKind
  value: string
  note: string
  createdAt: string
}

export interface BaseHit {
  baseId: ID
  baseName: string
  kind: BaseEntryKind
  value: string
  note: string
}

export interface BaseCampaign {
  id: ID
  name: string
  baseId: ID
  baseName: string
  mode: 'message' | 'invite'
  accountIds: ID[]
  template: string
  prompt: string
  model: string
  target: string
  dailyLimitPerAccount: number
  delayMinSeconds: number
  delayMaxSeconds: number
  enabled: boolean
  stats: { pending: number; done: number; failed: number; skipped: number }
  createdAt: string
  updatedAt: string
}

export type BaseCampaignInput = Pick<
  BaseCampaign,
  'name' | 'baseId' | 'mode' | 'accountIds' | 'template' | 'prompt' | 'model' | 'target' | 'dailyLimitPerAccount' | 'delayMinSeconds' | 'delayMaxSeconds' | 'enabled'
>

export interface CampaignTarget {
  entryId: ID
  kind: BaseEntryKind
  value: string
  status: InviteStatus
  accountName: string | null
  text: string | null
  error: string | null
  doneAt: string | null
}

// ───────────── VK ─────────────

export type VkRole = 'parser' | 'sender' | 'spammer'

export interface VkAccount {
  id: ID
  name: string
  vkUserId: number | null
  roles: VkRole[]
  status: 'active' | 'error' | 'disabled'
  lastError: string | null
  lastUsedAt: string | null
  tokenHint: string
  createdAt: string
}

export interface VkSource {
  id: ID
  categoryId: ID
  categoryName: string
  screenName: string
  groupId: number | null
  title: string | null
  includeComments: boolean
  status: 'active' | 'error' | 'paused'
  lastError: string | null
  lastCheckedAt: string | null
  leads: number
}

export type VkLeadStatus = 'new' | 'rejected' | 'replied' | 'failed' | 'dismissed'

export interface VkLead {
  id: ID
  categoryName: string | null
  sourceTitle: string | null
  authorId: number | null
  authorName: string
  text: string
  url: string
  isComment: boolean
  status: VkLeadStatus
  reason: string | null
  replyText: string | null
  repliedBy: string | null
  repliedAt: string | null
  postedAt: string | null
  createdAt: string
}

export interface GrowthApi {
  getCategoryGrowth(categoryId: ID): Promise<CategoryGrowth>
  updateCategoryGrowth(categoryId: ID, patch: Partial<CategoryGrowth>): Promise<CategoryGrowth>
  /** Connects or disconnects an extra function. Disconnecting also switches it off, so nothing keeps running unseen. */
  setCategoryModule(categoryId: ID, module: CategoryModule, enabled: boolean): Promise<{ modules: CategoryModule[] }>

  getLeadSortingStats(query: { categoryId?: ID }): Promise<LeadSortingStats>
  listSortedLeads(query: { categoryId?: ID; tag?: LeadTag; page?: number; pageSize?: number }): Promise<Page<SortedLead>>
  /** Сбрасывает анализ заявок категории за `days` дней — они будут проверены заново. */
  reanalyzeLeads(categoryId: ID, days: number): Promise<{ queued: number }>
  listLeadPairs(query: { categoryId?: ID; status?: LeadPair['status']; page?: number }): Promise<Page<LeadPair>>
  setLeadPairStatus(id: ID, status: LeadPair['status']): Promise<void>

  listInviteTasks(query: { categoryId?: ID; status?: InviteStatus; page?: number }): Promise<Page<InviteTaskItem>>
  retryInviteTask(id: ID): Promise<void>
  /** Приглашает уже созданные заявки категории за `days` дней. */
  inviteExistingLeads(categoryId: ID, days: number): Promise<{ queued: number }>
  listJoinActivity(query: { categoryId?: ID }): Promise<JoinActivityItem[]>

  listLeadBases(): Promise<LeadBase[]>
  saveLeadBase(id: ID | null, input: { name: string; note: string }): Promise<LeadBase>
  deleteLeadBase(id: ID): Promise<void>
  addBaseEntries(baseId: ID, text: string): Promise<{ added: number; duplicates: number; invalid: string[] }>
  listBaseEntries(baseId: ID, query: { search?: string; page?: number }): Promise<Page<LeadBaseEntry>>
  deleteBaseEntry(id: ID): Promise<void>
  /** Проверка номера, @username или ID по всем базам. */
  searchInBases(value: string): Promise<BaseHit[]>

  listBaseCampaigns(): Promise<BaseCampaign[]>
  saveBaseCampaign(id: ID | null, input: BaseCampaignInput): Promise<BaseCampaign>
  deleteBaseCampaign(id: ID): Promise<void>
  listCampaignTargets(campaignId: ID, query: { status?: InviteStatus; page?: number }): Promise<Page<CampaignTarget>>
  previewBaseMessage(input: { template: string; prompt: string; model: string; sample: string }): Promise<{ text: string }>

  listVkAccounts(): Promise<VkAccount[]>
  addVkAccount(input: { name: string; token: string; roles: VkRole[] }): Promise<VkAccount>
  updateVkAccount(id: ID, input: { name?: string; roles?: VkRole[]; status?: 'active' | 'disabled'; token?: string }): Promise<VkAccount>
  deleteVkAccount(id: ID): Promise<void>
  listVkSources(query: { categoryId?: ID }): Promise<VkSource[]>
  addVkSources(categoryId: ID, input: { text: string; includeComments: boolean }): Promise<{ added: number; invalid: string[] }>
  updateVkSource(id: ID, input: { includeComments?: boolean; status?: 'active' | 'paused' }): Promise<void>
  deleteVkSource(id: ID): Promise<void>
  listVkLeads(query: { categoryId?: ID; status?: VkLeadStatus; page?: number }): Promise<Page<VkLead>>
  setVkLeadStatus(id: ID, status: 'new' | 'dismissed'): Promise<void>
  /** Внеочередной опрос групп ВК (без ожидания расписания). */
  runVkNow(): Promise<{ checked: number; found: number; replied: number; errors: string[] }>
}
