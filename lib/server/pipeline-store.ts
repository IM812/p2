import { evaluateFilters } from '../filter-engine'
import { PENDING_COPY_REASON, type PipelineStore } from '../pipeline/process'
import { recordAiCall } from '../runtime/ai-usage'
import { findHumanVerdict } from '../runtime/feedback'
import type { Ai1Result, AppSettings } from '../types'
import { q, q1, tx } from './db'
import { checkAuthor, globalStopRules } from './lead-guard'
import { mapCategory, mapPrompt, mapRule, PROMPT_SELECT } from './mappers'
import { normalizeThread, THREAD_SIZE } from '../pipeline/thread'
import type { Category, FilterRule, PromptConfiguration } from '../types'
import { loadThread, type ThreadSource } from './message-thread'

/**
 * Category, rules and prompts are identical for every message of a category but cost 3 sequential round trips each
 * time (~0.6 s at the current database latency), which kept processing slower than the inflow. A short TTL keeps
 * panel edits taking effect within seconds on every instance without a cross-process invalidation.
 */
const CACHE_MS = 15_000

interface CategoryBundle {
  row: Record<string, unknown>
  category: Category
  rules: FilterRule[]
  prompts: PromptConfiguration[]
}

const categoryCache = new Map<string, { at: number; value: Promise<CategoryBundle | null> }>()
let settingsCache: { at: number; value: Promise<AppSettings | null> } | null = null

/** Called after panel edits so this instance applies them at once; other instances pick them up within CACHE_MS. */
export function clearPipelineCache() {
  categoryCache.clear()
  settingsCache = null
}

function categoryBundle(categoryId: string) {
  const hit = categoryCache.get(categoryId)
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.value
  const value = (async (): Promise<CategoryBundle | null> => {
    const [row, rules, prompts] = await Promise.all([
      q1('select * from categories where id = $1', [categoryId]),
      q('select * from filter_rules where category_id = $1', [categoryId]),
      q(`select ${PROMPT_SELECT} from prompt_configurations p where p.category_id = $1`, [categoryId]),
    ])
    if (!row) return null
    const category = mapCategory(row)
    const globalRules = category.applicationSettings.useGlobalStopWords ? await globalStopRules(category.id) : []
    return { row, category, rules: [...globalRules, ...rules.map(mapRule)], prompts: prompts.map(mapPrompt) }
  })()
  categoryCache.set(categoryId, { at: Date.now(), value })
  value.catch(() => categoryCache.delete(categoryId))
  return value
}

function cachedSettings() {
  if (settingsCache && Date.now() - settingsCache.at < CACHE_MS) return settingsCache.value
  const value = q1<{ data: AppSettings }>('select data from app_settings where id = 1').then((r) => r?.data ?? null)
  settingsCache = { at: Date.now(), value }
  value.catch(() => (settingsCache = null))
  return value
}

/** Same source as the thread's replyTo: the stored parent wins over the excerpt Telegram attached to the reply. */
async function parentText(m: ThreadSource) {
  if (m.reply_to_message_id === null) return null
  const stored = await q1<{ text: string }>('select text from incoming_messages where chat_id = $1 and telegram_message_id = $2 limit 1', [
    m.chat_id,
    Number(m.reply_to_message_id),
  ])
  const text = stored?.text ?? m.reply_to_text
  return text?.trim() ? text.slice(0, 2000) : null
}

/**
 * Keyword rejection for a whole batch in a handful of queries. Per-message processing costs 4–5 sequential round
 * trips, and ~99.9 % of messages end at the keyword filter, so the queue grew by tens of thousands a day.
 * Only a definite keyword rejection is finished here (same outcome processMessage would write); everything else stays
 * claimed as 'processing' and is returned for the full pipeline, so limits, duplicates and AI behave exactly as before.
 */
export async function prefilterBatch(limit: number): Promise<{ rejected: number; survivors: string[] }> {
  const rows = await q<{
    message_id: string
    text: string
    category_id: string | null
    chat_id: string
    reply_to_message_id: string | null
    reply_to_text: string | null
    thread: unknown
  }>(
    `with claimed as (
       update processing_results set status = 'processing', locked_at = now(), updated_at = now()
       where message_id in (select message_id from processing_results
                            where status = 'pending' and next_attempt_at <= now() and filter_passed is null and ai1 is null
                            order by next_attempt_at desc for update skip locked limit $1)
       returning message_id)
     select m.id as message_id, m.text, m.category_id, m.chat_id, m.reply_to_message_id, m.reply_to_text, m.thread
     from claimed c join incoming_messages m on m.id = c.message_id`,
    [limit],
  )
  if (!rows.length) return { rejected: 0, survivors: [] }

  const bundles = new Map<string, CategoryBundle | null>()
  for (const id of new Set(rows.map((r) => r.category_id).filter((v): v is string => !!v))) {
    bundles.set(id, await categoryBundle(id).catch(() => null))
  }

  // Parents of replies without a saved thread, in one query instead of one per message.
  const needParent = rows.filter((r) => {
    const b = r.category_id ? bundles.get(r.category_id) : null
    return b && b.row.use_message_context !== false && !normalizeThread(r.thread) && r.reply_to_message_id !== null
  })
  const parents = new Map<string, string>()
  if (needParent.length) {
    const found = await q<{ chat_id: string; telegram_message_id: string; text: string }>(
      `select distinct on (m.chat_id, m.telegram_message_id) m.chat_id, m.telegram_message_id::text, m.text
       from incoming_messages m join unnest($1::uuid[], $2::bigint[]) as p(chat_id, tg) on m.chat_id = p.chat_id and m.telegram_message_id = p.tg`,
      [needParent.map((r) => r.chat_id), needParent.map((r) => Number(r.reply_to_message_id))],
    )
    for (const f of found) parents.set(`${f.chat_id}:${f.telegram_message_id}`, f.text)
  }

  const rejected: { id: string; reason: string; matches: string }[] = []
  const survivors: string[] = []
  for (const r of rows) {
    const bundle = r.category_id ? bundles.get(r.category_id) : null
    if (!bundle || bundle.category.status !== 'active') {
      survivors.push(r.message_id)
      continue
    }
    let replyToText: string | null = null
    if (bundle.row.use_message_context !== false) {
      const saved = normalizeThread(r.thread)
      replyToText = saved
        ? (saved.replyTo?.text ?? null)
        : r.reply_to_message_id !== null
          ? (parents.get(`${r.chat_id}:${Number(r.reply_to_message_id)}`) ?? r.reply_to_text ?? null)
          : null
      if (replyToText) replyToText = replyToText.slice(0, 2000)
    }
    const evaluation = evaluateFilters(r.text, bundle.rules, { categoryId: bundle.category.id, chatId: r.chat_id, replyToText })
    if (evaluation.passed) survivors.push(r.message_id)
    else rejected.push({ id: r.message_id, reason: evaluation.reason ?? 'Отклонено фильтром', matches: JSON.stringify(evaluation.matches) })
  }

  if (rejected.length) {
    await q(
      `update processing_results r set filter_passed = false, filter_matches = x.matches::jsonb, rejection_reason = x.reason,
         filtered_at = now(), status = 'done', outcome = 'filtered_out', failed_stage = 'filter', error = null, locked_at = null, updated_at = now()
       from unnest($1::uuid[], $2::text[], $3::text[]) as x(id, reason, matches)
       where r.message_id = x.id`,
      [rejected.map((x) => x.id), rejected.map((x) => x.reason), rejected.map((x) => x.matches)],
    )
  }
  return { rejected: rejected.length, survivors }
}

export const sqlPipelineStore: PipelineStore = {
  async loadContext(messageId) {
    const row = await q1(
      `select m.id, m.chat_id, m.account_id, m.text, m.text_hash, m.category_id, m.sent_at, c.title as chat_title,
              m.telegram_message_id, m.author_telegram_id, m.reply_to_message_id, m.reply_to_text, m.reply_to_author, m.thread,
              r.status, r.attempts, r.filter_passed, r.ai1, r.ai2
       from incoming_messages m
       join telegram_chats c on c.id = m.chat_id
       join processing_results r on r.message_id = m.id
       where m.id = $1`,
      [messageId],
    )
    if (!row) return null
    const [bundle, settings] = await Promise.all([row.category_id ? categoryBundle(row.category_id) : Promise.resolve(null), cachedSettings()])
    const withContext = !!bundle && bundle.row.use_message_context !== false
    const saved = withContext ? normalizeThread(row.thread) : null
    const replyToText = !withContext ? null : saved ? (saved.replyTo?.text ?? null) : await parentText(row as ThreadSource)
    return {
      message: {
        id: row.id,
        chatId: row.chat_id,
        accountId: row.account_id,
        text: row.text,
        textHash: row.text_hash,
        sentAt: row.sent_at ? new Date(row.sent_at).toISOString() : undefined,
        thread: saved,
      },
      chat: { id: row.chat_id, title: row.chat_title },
      timezone: settings?.timezone || 'Europe/Moscow',
      category: bundle?.category ?? null,
      rules: bundle?.rules ?? [],
      prompts: bundle?.prompts ?? [],
      aiTimeoutSeconds: settings?.aiTimeoutSeconds ?? 30,
      progress: { status: row.status, attempts: row.attempts, filterPassed: row.filter_passed, ai1: row.ai1, ai2: row.ai2 },
      examples: [],
      replyToText,
      loadAiContext: async () => {
        if (!bundle) return { thread: null, examples: [] }
        const [examples, thread] = await Promise.all([
          // Disagreements with AI teach the most, so they come first; one example per distinct text.
          q<{ text: string; human_relevant: boolean }>(
            `select text, human_relevant from (
               select distinct on (text_hash) text, human_relevant, updated_at, (ai_relevant is distinct from human_relevant) as disagreed
               from ai_feedback where category_id = $1 and text_hash <> $2 order by text_hash, updated_at desc
             ) f order by disagreed desc, updated_at desc limit 12`,
            [row.category_id, row.text_hash],
          ).catch(() => []),
          // Context improves the verdict but must never block it.
          withContext ? loadThread(row as ThreadSource, Number(bundle.row.context_size ?? THREAD_SIZE)).catch(() => null) : Promise.resolve(null),
        ])
        return { thread, examples: examples.map((e) => ({ text: e.text, relevant: e.human_relevant })) }
      },
    }
  },

  async saveFilter(messageId, passed, matches, reason) {
    await q(
      `update processing_results set filter_passed = $2, filter_matches = $3::jsonb, rejection_reason = $4,
         filtered_at = now(), updated_at = now() where message_id = $1`,
      [messageId, passed, JSON.stringify(matches), reason],
    )
    if (passed) {
      await q(
        `insert into outgoing_messages (message_id, kind)
         select m.id, 'bot_keyword' from incoming_messages m join categories cat on cat.id = m.category_id
         where m.id = $1 and cat.bot_send_keywords and coalesce(nullif(cat.bot_keywords_chat, ''), cat.bot_chat_id) <> ''
         on conflict (message_id) where kind = 'bot_keyword' do nothing`,
        [messageId],
      )
    }
  },

  async saveAi1(messageId, result) {
    await q('update processing_results set ai1 = $2::jsonb, ai1_at = now(), updated_at = now() where message_id = $1', [messageId, JSON.stringify(result)])
  },

  async saveAi2(messageId, result) {
    await q('update processing_results set ai2 = $2::jsonb, ai2_at = now(), updated_at = now() where message_id = $1', [messageId, JSON.stringify(result)])
  },

  async countRecentDuplicates(categoryId, textHash, windowHours, excludeMessageId) {
    const row = await q1<{ n: number }>(
      `select count(*)::int as n from applications ap
       join incoming_messages m on m.id = ap.message_id
       where ap.category_id = $1 and m.text_hash = $2 and m.id <> $4
         and ap.created_at >= now() - make_interval(hours => $3)`,
      [categoryId, textHash, windowHours, excludeMessageId],
    )
    return row?.n ?? 0
  },

  async findAuthorRepeat(messageId, categoryId, windowHours) {
    const row = await q1<{ id: string }>(
      `select ap.id from incoming_messages m
       join incoming_messages om on om.author_telegram_id = m.author_telegram_id and om.text_hash = m.text_hash and om.id <> m.id
       join applications ap on ap.message_id = om.id and ap.category_id = $2 and ap.status <> 'dismissed'
       where m.id = $1 and m.author_telegram_id is not null and ap.created_at >= now() - make_interval(hours => $3)
       order by ap.created_at limit 1`,
      [messageId, categoryId, windowHours],
    )
    return row ? { applicationId: row.id } : null
  },

  async findEarlierCopy(messageId, windowHours, sameAuthor) {
    // The earliest copy wins; ordering by (sent_at, id) is deterministic, so parallel workers agree on the leader without locks.
    const row = await q1<{ leader_id: string; application_id: string | null }>(
      `select o.id as leader_id, ap.id as application_id
       from incoming_messages m
       join incoming_messages o on o.category_id is not distinct from m.category_id and o.text_hash = m.text_hash and o.id <> m.id
         and (o.sent_at, o.id) < (m.sent_at, m.id)
         and o.sent_at >= m.sent_at - make_interval(hours => $2)
       join processing_results r on r.message_id = o.id
       left join applications ap on ap.message_id = o.id and ap.status <> 'dismissed'
       where m.id = $1
         and r.filter_passed is distinct from false
         and r.outcome is distinct from 'error'
         and r.status <> 'failed'
         and (not $3 or (m.author_telegram_id is not null and o.author_telegram_id = m.author_telegram_id))
       order by o.sent_at, o.id
       limit 1`,
      [messageId, windowHours, sameAuthor],
    )
    return row ? { leaderId: row.leader_id, applicationId: row.application_id } : null
  },

  async attachPendingCopies(applicationId, messageId, windowHours) {
    const copies = await q<{ id: string }>(
      `select o.id from incoming_messages m
       join incoming_messages o on o.category_id is not distinct from m.category_id and o.text_hash = m.text_hash and o.id <> m.id
         and o.sent_at between m.sent_at and m.sent_at + make_interval(hours => $2)
       join processing_results r on r.message_id = o.id and r.filter_passed = false and r.rejection_reason like $3
       where m.id = $1
       order by o.sent_at`,
      [messageId, windowHours, `${PENDING_COPY_REASON}%`],
    )
    for (const c of copies) await sqlPipelineStore.attachRepeat!(applicationId, c.id)
  },

  async attachRepeat(applicationId, messageId) {
    await tx(async (client) => {
      const added = await q(
        `insert into application_repeats (message_id, application_id, chat_id) select m.id, $1, m.chat_id from incoming_messages m where m.id = $2
         on conflict (message_id) do nothing returning message_id`,
        [applicationId, messageId],
        client,
      )
      if (!added.length) return
      // The lead card already in the group is edited to list the new chat.
      await q(
        `insert into outgoing_messages (application_id, kind)
         select $1, 'bot_edit' where exists (select 1 from outgoing_messages b where b.application_id = $1 and b.kind = 'bot_application' and b.status <> 'failed')
         on conflict (application_id) where kind = 'bot_edit'
         do update set status = 'pending', attempts = 0, error = null, next_attempt_at = now()`,
        [applicationId],
        client,
      )
    })
  },

  async recordAiCall(call) {
    await recordAiCall(call)
  },

  async findCachedAi1(categoryId, textHash, excludeMessageId) {
    const human = await findHumanVerdict(categoryId, textHash)
    if (human) return human
    const row = await q1<{ ai1: Ai1Result }>(
      `select pr.ai1 from processing_results pr
       join incoming_messages m on m.id = pr.message_id
       where m.category_id = $1 and m.text_hash = $2 and m.id <> $3
         and pr.ai1 is not null and pr.ai1_at >= now() - interval '7 days'
         and pr.ai1_at > coalesce((
           select max(v.saved_at) from prompt_versions v
           join prompt_configurations p on p.id = v.prompt_id
           where p.category_id = $1 and p.stage = 'qualification'
         ), '-infinity')
       order by pr.ai1_at desc limit 1`,
      [categoryId, textHash, excludeMessageId],
    )
    return row?.ai1 ?? null
  },

  checkAuthor,

  async countChatApplicationsToday(chatId) {
    const row = await q1<{ n: number }>(
      `select count(*)::int as n from applications where chat_id = $1 and created_at >= now() - interval '24 hours'`,
      [chatId],
    )
    return row?.n ?? 0
  },

  async createApplication(messageId, destination) {
    return tx(async (client) => {
      const inserted = await q<{ id: string }>(
        `insert into applications (message_id, category_id, chat_id, account_id, destination)
         select m.id, m.category_id, m.chat_id, m.account_id, $2 from incoming_messages m where m.id = $1
         on conflict (message_id) do nothing
         returning id`,
        [messageId, destination],
        client,
      )
      if (inserted[0]) {
        // Delivery is queued in the same transaction, so an application can never miss its notification or reply.
        await q(
          `insert into outgoing_messages (application_id, kind, next_attempt_at)
           select $1, k.kind,
             case when k.kind = 'reply'
               then now() + make_interval(secs => case when ap.destination = 'chat' then cat.spammer_reply_delay_seconds else cat.reply_delay_seconds end)
               else now() end
           from applications ap join categories cat on cat.id = ap.category_id
           join telegram_chats src on src.id = ap.chat_id
           cross join lateral (values
             ('notify', cat.notify_chat_id is not null),
             ('bot_application', cat.bot_send_applications and cat.bot_send_keywords and coalesce(nullif(cat.bot_applications_chat, ''), cat.bot_chat_id) <> ''),
             ('reply', cat.reply_enabled
               and btrim(case when ap.destination = 'chat'
                 then (case when cat.spammer_reply_mode = 'ai' then cat.spammer_reply_prompt else cat.spammer_reply_template end)
                 else (case when cat.reply_mode = 'ai' then cat.reply_prompt else cat.reply_template end) end) <> ''
               and (case when ap.destination = 'chat'
                 then cardinality(cat.spammer_chat_ids) = 0 or src.telegram_id = any(cat.spammer_chat_ids)
                 else cardinality(cat.reply_chat_ids) = 0 or src.telegram_id = any(cat.reply_chat_ids) end))) as k(kind, wanted)
           where ap.id = $1 and k.wanted
           on conflict (application_id, kind) where kind in ('notify', 'reply', 'bot_application') do nothing`,
          [inserted[0].id],
          client,
        )
        return { id: inserted[0].id, created: true }
      }
      const existing = await q1<{ id: string }>('select id from applications where message_id = $1', [messageId], client)
      if (!existing) throw new Error('Не удалось создать заявку: сообщение не найдено')
      return { id: existing.id, created: false }
    })
  },

  async finish(messageId, outcome, failedStage, reason) {
    await q(
      `update processing_results set status = 'done', outcome = $2, failed_stage = $3,
         rejection_reason = coalesce($4, rejection_reason), error = null, locked_at = null, updated_at = now()
       where message_id = $1`,
      [messageId, outcome, failedStage, reason],
    )
    if (outcome === 'application' || outcome === 'ai1_rejected') {
      // Reprocessing may flip the verdict, so an existing reaction is re-sent; the emoji is read from the outcome at send time.
      await q(
        `insert into outgoing_messages (message_id, kind)
         select $1, 'bot_reaction'
         where exists (select 1 from outgoing_messages k where k.message_id = $1 and k.kind = 'bot_keyword')
         on conflict (message_id) where kind = 'bot_reaction'
         do update set status = 'pending', attempts = 0, error = null, next_attempt_at = now()`,
        [messageId],
      )
    }
  },

  async fail(messageId, stage, error, retryInMs) {
    if (retryInMs !== null) {
      await q(
        `update processing_results set status = 'pending', attempts = attempts + 1, error = $3, failed_stage = $2,
           next_attempt_at = now() + make_interval(secs => $4), locked_at = null, updated_at = now()
         where message_id = $1`,
        [messageId, stage, error, retryInMs / 1000],
      )
    } else {
      await q(
        `update processing_results set status = 'failed', outcome = 'error', attempts = attempts + 1, error = $3,
           failed_stage = $2, locked_at = null, updated_at = now()
         where message_id = $1`,
        [messageId, stage, error],
      )
    }
  },

  async logEvent(e) {
    await q(
      `insert into system_events (level, type, account_id, chat_id, category_id, message_id, summary, details)
       values ($1, $2, $3, $4, $5, $6, $7, $8::jsonb)`,
      [e.level, e.type, e.accountId, e.chatId, e.categoryId, e.messageId, e.summary, e.details ? JSON.stringify(e.details) : null],
    )
  },
}
