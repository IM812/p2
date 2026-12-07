import type { AccountView, CategoryView, ChatView, EventView, MessageView } from '../api/service'
import { normalizeChatActivity, normalizeDialog, normalizeReplyRules, normalizeSchedule } from '../category-settings'
import { normalizeThread, THREAD_SIZE } from '../pipeline/thread'
import { decryptSession } from '../runtime/crypto'
import { describeProxy, parseProxyUrl } from '../telegram-proxy'
import { CATEGORY_MODULES } from '../types'
import type {
  Ai1Result,
  Ai2Result,
  Application,
  Category,
  FilterMatch,
  FilterRule,
  MessageOutcome,
  PromptConfiguration,
  PromptVersion,
} from '../types'

type Row = Record<string, any>

const iso = (v: unknown) => (v ? new Date(v as string).toISOString() : null)
const isoReq = (v: unknown) => new Date(v as string).toISOString()

export const ACCOUNT_SELECT = `
  a.id, a.display_name, a.username, a.telegram_id, a.phone_masked, a.phone, a.status, a.messages_processed,
  a.last_activity_at, a.last_error, a.comment, a.created_at, a.role, (a.session_encrypted is not null) as has_session, a.proxy_url, a.api_id, a.api_hash_encrypted,
  a.auth_code_type, a.auth_code_next_type, a.auth_code_length, a.auth_code_hint, a.auth_code_resend_at,
  a.work_category_id, (select wc.name from categories wc where wc.id = a.work_category_id) as work_category_name,
  (select count(*)::int from telegram_chats c where c.account_id = a.id) as chats_count,
  (select count(*)::int from telegram_chats c where c.account_id = a.id and c.status = 'active') as active_chats_count,
  (select count(*)::int from telegram_chats c where c.account_id = a.id and c.status in ('access_error','unavailable')) as problem_chats_count,
  coalesce((select json_agg(json_build_object('id', rc.id, 'name', rc.name) order by rc.name) from category_accounts ca join categories rc on rc.id = ca.category_id
    where ca.account_id = a.id and ca.role = 'sender'), '[]'::json) as sender_in,
  coalesce((select json_agg(json_build_object('id', rc.id, 'name', rc.name) order by rc.name) from category_accounts ca join categories rc on rc.id = ca.category_id
    where ca.account_id = a.id and ca.role = 'spammer'), '[]'::json) as spammer_in,
  coalesce((select json_agg(json_build_object('id', ic.id, 'name', ic.name) order by ic.name) from categories ic
    where jsonb_typeof(ic.invite_settings->'accountIds') = 'array' and ic.invite_settings->'accountIds' ? a.id::text), '[]'::json) as inviter_in,
  exists(select 1 from neurocomment_accounts na where na.account_id = a.id) as is_neurocommenter,
  coalesce((select json_agg(json_build_object('id', ps.id, 'name', ps.name) order by ps.name) from provocation_scenarios ps where a.id = any(ps.asker_account_ids)), '[]'::json) as asker_in,
  coalesce((select json_agg(json_build_object('id', ps.id, 'name', ps.name) order by ps.name) from provocation_scenarios ps where a.id = any(ps.answerer_account_ids)), '[]'::json) as answerer_in`

function maskedProxy(url: string | null) {
  if (!url) return null
  try {
    return describeProxy(parseProxyUrl(url))
  } catch {
    return 'Некорректная ссылка прокси'
  }
}

/** Null when the hash was sealed under a previous SESSION_ENCRYPTION_KEY: the account then has no usable API and must re-enter it. */
function maskedHash(encrypted: string | null) {
  if (!encrypted) return null
  try {
    const v = decryptSession(encrypted)
    return `${v.slice(0, 4)}…${v.slice(-4)}`
  } catch {
    return null
  }
}

export function mapAccount(r: Row): AccountView {
  return {
    id: r.id,
    displayName: r.display_name,
    username: r.username,
    telegramId: r.telegram_id ?? '—',
    phoneMasked: r.phone_masked,
    phone: r.phone,
    status: r.status,
    hasSession: !!r.has_session,
    proxy: maskedProxy(r.proxy_url),
    apiId: r.api_id && maskedHash(r.api_hash_encrypted) ? String(r.api_id) : null,
    apiHashMasked: r.api_id ? maskedHash(r.api_hash_encrypted) : null,
    authCode: r.auth_code_type
      ? {
          type: r.auth_code_type,
          nextType: r.auth_code_next_type ?? null,
          length: r.auth_code_length ?? null,
          hint: r.auth_code_hint ?? null,
          resendAt: iso(r.auth_code_resend_at),
        }
      : null,
    messagesProcessed: r.messages_processed,
    lastActivityAt: iso(r.last_activity_at),
    lastError: r.last_error,
    comment: r.comment,
    workCategoryId: r.work_category_id ?? null,
    workCategoryName: r.work_category_name ?? null,
    createdAt: isoReq(r.created_at),
    chatsCount: r.chats_count,
    activeChatsCount: r.active_chats_count,
    problemChatsCount: r.problem_chats_count,
    role: r.role ?? 'universal',
    roles: {
      senderIn: r.sender_in ?? [],
      spammerIn: r.spammer_in ?? [],
      inviterIn: r.inviter_in ?? [],
      neurocommenter: !!r.is_neurocommenter,
      askerIn: r.asker_in ?? [],
      answererIn: r.answerer_in ?? [],
    },
  }
}

export const CHAT_SELECT = `
  c.id, c.title, c.telegram_id, c.type, c.username, c.account_id, c.category_id, c.status,
  c.messages_processed, c.last_message_preview, c.last_activity_at,
  a.display_name || coalesce(' (' || wc.name || ')', '') as account_name, cat.name as category_name`
export const CHAT_FROM = `telegram_chats c
  join telegram_accounts a on a.id = c.account_id
  left join categories wc on wc.id = a.work_category_id
  left join categories cat on cat.id = c.category_id`

export function mapChat(r: Row): ChatView {
  return {
    id: r.id,
    title: r.title,
    telegramId: r.telegram_id,
    type: r.type,
    username: r.username,
    accountId: r.account_id,
    categoryId: r.category_id,
    status: r.status,
    messagesProcessed: r.messages_processed,
    lastMessagePreview: r.last_message_preview,
    lastActivityAt: iso(r.last_activity_at),
    accountName: r.account_name,
    categoryName: r.category_name,
  }
}

export function mapCategory(r: Row): Category {
  return {
    id: r.id,
    slug: r.slug,
    name: r.name,
    description: r.description,
    status: r.status,
    createdAt: isoReq(r.created_at),
    updatedAt: isoReq(r.updated_at),
    applicationSettings: {
      dedupeWindowHours: r.dedupe_window_hours,
      maxPerChatPerDay: r.max_per_chat_per_day,
      maxPerAuthorPerDay: r.max_per_author_per_day ?? 0,
      useGlobalStopWords: r.use_global_stop_words ?? true,
      useMessageContext: r.use_message_context ?? true,
      contextSize: r.context_size ?? THREAD_SIZE,
    },
    schedule: normalizeSchedule(r.schedule),
    dialog: normalizeDialog(r.dialog),
    chatActivity: normalizeChatActivity(r.chat_activity),
    replyRules: normalizeReplyRules(r.reply_rules),
    modules: Array.isArray(r.modules) ? CATEGORY_MODULES.filter((m) => r.modules.includes(m)) : [],
    chatScope: r.chat_scope === 'all' ? 'all' : 'selected',
    delivery: {
      notifyChatId: r.notify_chat_id ?? null,
      replyEnabled: !!r.reply_enabled,
      replyMode: r.reply_mode === 'ai' ? 'ai' : 'template',
      replyRoute: r.reply_route === 'private' || r.reply_route === 'chat' ? r.reply_route : 'auto',
      replyTemplate: r.reply_template ?? '',
      replyPrompt: r.reply_prompt ?? '',
      replyModel: r.reply_model ?? '',
      replyDelaySeconds: r.reply_delay_seconds ?? 0,
      replyChatIds: r.reply_chat_ids ?? [],
      spammerReplyMode: r.spammer_reply_mode === 'ai' ? 'ai' : 'template',
      spammerReplyTemplate: r.spammer_reply_template ?? '',
      spammerReplyPrompt: r.spammer_reply_prompt ?? '',
      spammerReplyModel: r.spammer_reply_model ?? '',
      spammerReplyDelaySeconds: r.spammer_reply_delay_seconds ?? 0,
      spammerReplyChatIds: r.spammer_chat_ids ?? [],
      replyTestMode: !!r.reply_test_mode,
      replyTestChatId: r.reply_test_chat ?? '',
      senderAccountIds: r.sender_account_ids ?? [],
      spammerAccountIds: r.spammer_account_ids ?? [],
      bot: {
        botId: r.bot_id ?? null,
        chatId: r.bot_chat_id ?? '',
        useTopics: !!r.bot_use_topics,
        keywordsTopicId: r.bot_keywords_topic ?? null,
        applicationsTopicId: r.bot_applications_topic ?? null,
        repliesTopicId: r.bot_replies_topic ?? null,
        keywordsChatId: r.bot_keywords_chat ?? '',
        applicationsChatId: r.bot_applications_chat ?? '',
        repliesChatId: r.bot_replies_chat ?? '',
        sendKeywords: !!r.bot_send_keywords,
        sendApplications: r.bot_send_applications ?? true,
        sendReplies: r.bot_send_replies ?? true,
      },
    },
  }
}

export const CATEGORY_VIEW_SELECT = `
  cat.*,
  (case when cat.chat_scope = 'all'
     then (select count(distinct c.telegram_id)::int from telegram_chats c where c.status <> 'unavailable')
     else (select count(*)::int from category_catalog_chats ccc where ccc.category_id = cat.id) end) as chats_count,
  (case when cat.chat_scope = 'all'
     then (select count(distinct c.telegram_id)::int from telegram_chats c where c.status = 'active')
     else (select count(*)::int from category_catalog_chats ccc join catalog_assignments ca on ca.catalog_chat_id = ccc.catalog_chat_id where ccc.category_id = cat.id and ca.state = 'joined') end) as active_chats_count,
  (select count(*)::int from filter_rules r where r.category_id = cat.id) as rules_count,
  (select coalesce(sum(cardinality(r."values")), 0)::int from filter_rules r where r.category_id = cat.id) as keywords_count,
  (select count(*)::int from incoming_messages m where m.category_id = cat.id and m.received_at >= now() - interval '7 days') as received_7d,
  (select count(*)::int from applications ap where ap.category_id = cat.id and ap.created_at >= now() - interval '7 days') as applications_7d,
  (select max(ap.created_at) from applications ap where ap.category_id = cat.id) as last_application_at,
  (select count(*)::int
     from (select distinct nullif(g, '') as chat_id from unnest(array[cat.bot_chat_id, cat.bot_keywords_chat, cat.bot_applications_chat, cat.bot_replies_chat]) g) t
     left join bot_chats bc on bc.chat_id = t.chat_id
     left join bot_chat_members bm on bm.chat_id = t.chat_id and bm.bot_id = coalesce(cat.bot_id, (select b.id from bots b order by b.created_at limit 1))
    where t.chat_id is not null
      and (bc.chat_id is null
        or coalesce(bm.bot_status, bc.bot_status) in ('left', 'kicked')
        or not coalesce(bm.can_post, bc.can_post))) as bot_problem_groups,
  (select count(*)::int
     from (select distinct nullif(g, '') as chat_id from unnest(array[coalesce(nullif(cat.bot_keywords_chat, ''), cat.bot_chat_id), coalesce(nullif(cat.bot_applications_chat, ''), cat.bot_chat_id)]) g) t
     join bot_chats bc on bc.chat_id = t.chat_id
     left join bot_chat_members bm on bm.chat_id = t.chat_id and bm.bot_id = coalesce(cat.bot_id, (select b.id from bots b order by b.created_at limit 1))
    where t.chat_id is not null and coalesce(bm.bot_status, bc.bot_status) = 'member') as bot_blind_groups,
  coalesce((select array_agg(ca.account_id::text order by ca.created_at) from category_accounts ca where ca.category_id = cat.id and ca.role = 'sender'), '{}') as sender_account_ids,
  coalesce((select array_agg(ca.account_id::text order by ca.created_at) from category_accounts ca where ca.category_id = cat.id and ca.role = 'spammer'), '{}') as spammer_account_ids`

export function mapCategoryView(r: Row): CategoryView {
  return {
    ...mapCategory(r),
    chatsCount: r.chats_count,
    activeChatsCount: r.active_chats_count,
    rulesCount: r.rules_count,
    keywordsCount: r.keywords_count,
    received7d: r.received_7d,
    applications7d: r.applications_7d,
    lastApplicationAt: r.last_application_at ? new Date(r.last_application_at).toISOString() : null,
    botProblemGroups: r.bot_problem_groups ?? 0,
    botBlindGroups: r.bot_blind_groups ?? 0,
  }
}

export function mapRule(r: Row): FilterRule {
  return {
    id: r.id,
    name: r.name,
    categoryId: r.category_id,
    chatId: r.chat_id,
    type: r.type,
    matchMode: r.match_mode,
    values: r.values,
    priority: r.priority,
    active: r.active,
    createdAt: isoReq(r.created_at),
  }
}

export const PROMPT_SELECT = `
  p.*,
  coalesce((select json_agg(json_build_object(
    'version', v.version, 'savedAt', v.saved_at, 'author', v.author, 'note', v.note,
    'systemPrompt', v.system_prompt, 'model', v.model, 'temperature', v.temperature) order by v.version)
    from prompt_versions v where v.prompt_id = p.id), '[]'::json) as versions`

export function mapPrompt(r: Row): PromptConfiguration {
  return {
    id: r.id,
    categoryId: r.category_id,
    stage: r.stage,
    name: r.name,
    model: r.model,
    temperature: Number(r.temperature),
    systemPrompt: r.system_prompt,
    minConfidence: Number(r.min_confidence),
    currentVersion: r.current_version,
    versions: (r.versions as PromptVersion[]).map((v) => ({ ...v, savedAt: isoReq(v.savedAt), temperature: Number(v.temperature) })),
  }
}

export const MESSAGE_SELECT = `
  m.id, m.received_at, m.account_id, m.chat_id, m.category_id, m.author_name, m.author_username, m.text, m.thread,
  r.status as r_status, r.outcome, r.failed_stage, r.rejection_reason, r.filter_matches, r.ai1, r.ai2, r.error,
  c.title as chat_title, c.telegram_id as chat_telegram_id, c.username as chat_username, c.type as chat_type,
  a.display_name as account_name, a.username as account_username, cat.name as category_name,
  ap.id as app_id, ap.created_at as app_created_at, ap.status as app_status, ap.destination as app_destination`
export const MESSAGE_FROM = `incoming_messages m
  join processing_results r on r.message_id = m.id
  join telegram_chats c on c.id = m.chat_id
  join telegram_accounts a on a.id = m.account_id
  left join categories cat on cat.id = m.category_id
  left join applications ap on ap.message_id = m.id`

export function outcomeOf(status: string, outcome: string | null): MessageOutcome {
  if (outcome) return outcome as MessageOutcome
  return status === 'failed' ? 'error' : 'pending'
}

export function mapMessage(r: Row): MessageView {
  const application: Application | null = r.app_id
    ? { id: r.app_id, messageId: r.id, createdAt: isoReq(r.app_created_at), status: r.app_status, destination: r.app_destination }
    : null
  return {
    message: {
      id: r.id,
      receivedAt: isoReq(r.received_at),
      accountId: r.account_id,
      chatId: r.chat_id,
      categoryId: r.category_id ?? '',
      authorName: r.author_name,
      authorUsername: r.author_username,
      text: r.text,
      thread: normalizeThread(r.thread),
      result: {
        outcome: outcomeOf(r.r_status, r.outcome),
        failedStage: r.failed_stage,
        rejectionReason: r.rejection_reason,
        filterMatches: (r.filter_matches ?? []) as FilterMatch[],
        ai1: (r.ai1 ?? null) as Ai1Result | null,
        ai2: (r.ai2 ?? null) as Ai2Result | null,
        error: r.error,
      },
    },
    application,
    chat: { id: r.chat_id, title: r.chat_title, telegramId: r.chat_telegram_id, username: r.chat_username, type: r.chat_type },
    account: { id: r.account_id, displayName: r.account_name, username: r.account_username },
    category: { id: r.category_id ?? '', name: r.category_name ?? 'Удалённая категория' },
  }
}

export const EVENT_SELECT = `
  e.*, a.display_name as account_name, c.title as chat_title, cat.name as category_name`
export const EVENT_FROM = `system_events e
  left join telegram_accounts a on a.id = e.account_id
  left join telegram_chats c on c.id = e.chat_id
  left join categories cat on cat.id = e.category_id`

export function mapEvent(r: Row): EventView {
  return {
    id: r.id,
    at: isoReq(r.at),
    level: r.level,
    type: r.type,
    accountId: r.account_id,
    chatId: r.chat_id,
    categoryId: r.category_id,
    messageId: r.message_id,
    summary: r.summary,
    details: r.details,
    accountName: r.account_name,
    chatTitle: r.chat_title,
    categoryName: r.category_name,
  }
}
