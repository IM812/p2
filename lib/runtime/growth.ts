import bigInt from 'big-integer'
import { Api, type TelegramClient } from 'telegram'
import { z } from 'zod'
import {
  chatSourceKeys,
  fillPlaceholders,
  normalizeBaseCheck,
  normalizeInvite,
  normalizeLeadAnalysis,
  parseTelegramTarget,
  phonesInText,
  similarity,
  targetLink,
  type InviteSettings,
  type LeadAnalysisSettings,
} from '../growth-settings'
import { q, q1 } from '../server/db'
import type { ID } from '../types'
import { generateJson } from './ai-runner'
import { notifyInvite } from './category-reports'
import { errorText, floodWaitSeconds, sleep, telegramErrorCode } from './events'
import { type ClientProvider, inputPeerFor } from './tg-client'
import { runVk } from './vk'

type Row = Record<string, unknown>

/** The account can't do this right now (flood, limits): retry later, not a failure of the task. */
class Defer extends Error {
  constructor(
    message: string,
    readonly seconds: number,
  ) {
    super(message)
  }
}

/** The task can never succeed (privacy, no such user): mark it skipped. */
class Skip extends Error {}

const PRIVACY_CODES = new Set(['USER_PRIVACY_RESTRICTED', 'USER_NOT_MUTUAL_CONTACT', 'USER_CHANNELS_TOO_MUCH', 'USER_KICKED', 'USER_BANNED_IN_CHANNEL', 'USER_ALREADY_PARTICIPANT', 'USERNAME_NOT_OCCUPIED', 'USERNAME_INVALID', 'PEER_ID_INVALID', 'INPUT_USER_DEACTIVATED', 'USER_IS_BLOCKED', 'YOU_BLOCKED_USER'])

function classify(err: unknown): Error {
  if (err instanceof Defer || err instanceof Skip) return err
  const wait = floodWaitSeconds(err)
  if (wait !== null) return new Defer(`Telegram просит подождать ${wait} с`, wait + 5)
  const code = telegramErrorCode(err)
  if (code === 'PEER_FLOOD') return new Defer('Аккаунт ограничен Telegram (PEER_FLOOD) — пауза 6 ч', 6 * 3600)
  if (code && PRIVACY_CODES.has(code)) return new Skip(code === 'USER_ALREADY_PARTICIPANT' ? 'Уже состоит в чате' : `Telegram не разрешает: ${code}`)
  return err instanceof Error ? err : new Error(String(err))
}

export async function runGrowth(provider: ClientProvider, opts: { deadline: number }) {
  const errors: string[] = []
  const step = async (label: string, fn: () => Promise<unknown>) => {
    if (Date.now() > opts.deadline) return
    await fn().catch((err) => errors.push(`${label}: ${errorText(err)}`))
  }
  await step('Сортировка лидов', () => runLeadJobs({ deadline: opts.deadline, errors }))
  await step('Авторы из чатов', () => queueChatAuthors())
  await step('Инвайт', () => runInvites(provider, { deadline: opts.deadline, errors }))
  await step('Активность после вступления', () => runJoinActivity(provider, { deadline: opts.deadline, errors }))
  await step('Рассылка по базе', () => runBaseCampaigns(provider, { deadline: opts.deadline, errors }))
  await step('ВКонтакте', async () => {
    const r = await runVk({ deadline: opts.deadline })
    errors.push(...r.errors)
  })
  return { errors }
}

// ───────────── Lead sorting: base check → AI analysis → pairs → invite queue ─────────────

const analysisSchema = z.object({
  wantsToBuy: z.boolean(),
  wantsCall: z.boolean(),
  irrelevant: z.boolean(),
  relevance: z.number().min(0).max(100),
  side: z.enum(['buyer', 'seller', 'unknown']),
  summary: z.string().max(200),
  reason: z.string().max(400),
})

export type LeadAnalysisOutput = z.infer<typeof analysisSchema>

export function analysisInstructions(categoryName: string, description: string, s: LeadAnalysisSettings) {
  return [
    `Ты сортируешь заявки категории «${categoryName}».${description.trim() ? ` О категории: ${description.trim()}` : ''}`,
    'Оцени сообщение автора по признакам:',
    `- wantsToBuy (true/false): ${s.buyPrompt}`,
    `- wantsCall (true/false): ${s.callPrompt}`,
    `- irrelevant (true/false): ${s.irrelevantPrompt}`,
    `- relevance (0–100): ${s.relevancePrompt}`,
    s.sidesEnabled ? `- side: ${s.sidesPrompt}` : '- side: всегда unknown',
    '- summary: суть запроса в 3–8 словах (товар или услуга, город, бюджет — если есть).',
    '- reason: одно короткое предложение, почему так.',
  ].join('\n')
}

export async function runLeadJobs(opts: { deadline: number; errors: string[]; limit?: number }) {
  // Claiming marks analyzed_at at once, so a failing AI never re-runs the same lead every cycle.
  const claimed = await q<Row>(
    `update applications a set analyzed_at = now()
     where a.id in (
       select a2.id from applications a2 join categories c on c.id = a2.category_id
       where a2.analyzed_at is null and a2.created_at > now() - interval '7 days'
         and ((c.lead_analysis->>'enabled')::boolean is true or (c.base_check->>'enabled')::boolean is true
              or (c.invite_settings->>'enabled')::boolean is true)
       order by a2.created_at desc for update of a2 skip locked limit $1)
     returning a.id`,
    [opts.limit ?? 8],
  )
  let done = 0
  for (const { id } of claimed) {
    if (Date.now() > opts.deadline) {
      await q('update applications set analyzed_at = null where id = $1 and analysis is null', [id])
      continue
    }
    try {
      await analyzeLead(id as ID)
      done++
    } catch (err) {
      await q('update applications set analysis_error = $2 where id = $1', [id, errorText(err).slice(0, 500)])
      opts.errors.push(`Заявка ${String(id).slice(0, 8)}: ${errorText(err)}`)
    }
  }
  return done
}

async function analyzeLead(applicationId: ID) {
  const r = await q1<Row>(
    `select a.id, a.category_id, a.status, m.text, m.author_name, m.author_username, m.author_telegram_id,
            c.name as category_name, c.description, c.lead_analysis, c.base_check, c.invite_settings
     from applications a join incoming_messages m on m.id = a.message_id join categories c on c.id = a.category_id
     where a.id = $1`,
    [applicationId],
  )
  if (!r) return
  const text = String(r.text ?? '')
  const baseCheck = normalizeBaseCheck(r.base_check)
  const analysis = normalizeLeadAnalysis(r.lead_analysis)
  const invite = normalizeInvite(r.invite_settings)

  if (baseCheck.enabled && baseCheck.baseIds.length) {
    const hit = await findInBases(baseCheck.baseIds, {
      username: (r.author_username as string | null) ?? null,
      telegramId: (r.author_telegram_id as string | null) ?? null,
      phones: phonesInText(text),
    })
    if (hit) {
      await q('update applications set base_hit = $2 where id = $1', [applicationId, `${hit.base_name}: ${hit.value}`])
      if (baseCheck.action === 'dismiss') {
        await dismissApplication(applicationId, `Автор найден в базе «${hit.base_name}»`)
        return
      }
    }
  }

  let result: LeadAnalysisOutput | null = null
  if (analysis.enabled) {
    result = await generateJson(analysisSchema, {
      stage: 'lead_analysis',
      instructions: analysisInstructions(String(r.category_name), String(r.description ?? ''), analysis),
      prompt: `Сообщение автора ${r.author_name || 'без имени'}:\n${text.slice(0, 3000)}`,
      model: analysis.model || undefined,
      categoryId: r.category_id as ID,
      temperature: 0.1,
      timeoutMs: 45_000,
    })
    if (!analysis.sidesEnabled) result.side = 'unknown'
    if (analysis.minRelevance && result.relevance < analysis.minRelevance) result.irrelevant = true
    await q('update applications set analysis = $2::jsonb, analysis_error = null where id = $1', [applicationId, JSON.stringify(result)])
    if (result.irrelevant && analysis.autoDismissIrrelevant && r.status === 'new') {
      await dismissApplication(applicationId, `Неактуально: ${result.reason}`)
      return
    }
    if (analysis.matchPairs && result.side !== 'unknown') await matchPairs(applicationId, r.category_id as ID, result, text, analysis.pairMinScore)
  }

  if (invite.enabled && invite.target && (!invite.onlyWantsToBuy || result?.wantsToBuy) && !(await isTargetChat(applicationId, invite.target))) {
    // Any unique conflict (same lead or same person already queued for this target) means "already invited".
    await q(
      `insert into invite_tasks (category_id, application_id, target, mode, next_attempt_at, author_key)
       values ($1, $2, $3, $4, now() + make_interval(mins => $5), $6) on conflict do nothing`,
      [r.category_id, applicationId, invite.target, invite.mode, invite.delayMinutes, authorKey(r.author_telegram_id, r.author_username)],
    )
  }
}

function authorKey(telegramId: unknown, username: unknown) {
  if (telegramId) return String(telegramId)
  return username ? `@${String(username).toLowerCase()}` : null
}

/** People already writing in the target chat are members: inviting them only burns the daily limit. */
async function isTargetChat(applicationId: ID, target: string) {
  const t = parseTelegramTarget(target)
  if (t?.kind !== 'username') return false
  const row = await q1(
    `select 1 from applications a join telegram_chats c on c.id = a.chat_id where a.id = $1 and lower(c.username) = $2`,
    [applicationId, t.value.toLowerCase()],
  )
  return !!row
}

// ───────────── Authors of topic chats: everyone who writes is a client ─────────────

const LINK_RE = String.raw`(https?://|t\.me/|@[a-z][a-z0-9_]{3,})`

/**
 * Queues an invite for every recent human author of the category's source chats. One task per person and target,
 * so a chatty user is invited once; own accounts, blocked authors and the target chat itself are left out.
 */
export async function queueChatAuthors() {
  const cats = await q<{ id: ID; name: string; description: string | null; invite_settings: unknown }>(
    `select id, name, description, invite_settings from categories
     where status = 'active' and (invite_settings->>'enabled')::boolean is true and (invite_settings->'chatAuthors'->>'enabled')::boolean is true`,
  )
  let queued = 0
  for (const c of cats) {
    const s = normalizeInvite(c.invite_settings)
    if (!s.target || !s.chatAuthors.chats.length) continue
    const { usernames, hashes } = chatSourceKeys(s.chatAuthors.chats)
    const target = parseTelegramTarget(s.target)
    // Keep about two days of work queued: a huge backlog would only invite people who wrote long ago.
    const capacity = s.dailyLimitPerAccount * Math.max(1, s.accountIds.length) * 2
    const pending = await q1<{ n: number }>(`select count(*)::int as n from invite_tasks where category_id = $1 and status = 'pending' and source = 'chat'`, [c.id])
    const room = capacity - (pending?.n ?? 0)
    if (room <= 0) continue
    const candidates = await q<{ id: ID; author_telegram_id: string; author_name: string | null; text: string }>(
      `select x.id, x.author_telegram_id, x.author_name, x.text
       from (
       select distinct on (m.author_telegram_id) m.id, m.author_telegram_id, m.author_name, m.text, m.received_at
       from incoming_messages m join telegram_chats tc on tc.id = m.chat_id
       where m.category_id = $1 and m.received_at > now() - make_interval(hours => $3)
         and m.author_telegram_id is not null and char_length(m.text) >= $4
         and ($11 or nullif(m.author_username, '') is not null)
         and ($5 = false or m.text !~* $6)
         and (lower(tc.username) = any($7::text[])
              or tc.telegram_id in (select cc.telegram_id from catalog_chats cc where cc.invite_hash = any($8::text[]) and cc.telegram_id is not null))
         and coalesce(lower(tc.username), '') <> $9
         and not exists (select 1 from telegram_accounts ta where ta.telegram_id = m.author_telegram_id)
         and not exists (select 1 from blocked_authors b where b.kind = 'block' and (b.category_id is null or b.category_id = $1)
                         and (b.telegram_id = m.author_telegram_id or (b.username is not null and b.username = lower(m.author_username))))
         and not exists (select 1 from invite_tasks x where x.category_id = $1 and x.target = $2 and x.author_key = m.author_telegram_id)
       order by m.author_telegram_id, m.received_at desc
       ) x
       order by x.received_at desc
       limit $10`,
      [
        c.id,
        s.target,
        s.chatAuthors.lookbackHours,
        s.chatAuthors.minLength,
        s.chatAuthors.skipLinks,
        LINK_RE,
        usernames,
        hashes,
        target?.kind === 'username' ? target.value.toLowerCase() : '',
        Math.min(room, MAX_AUTHORS_PER_CYCLE),
        s.noUsername === 'collector',
      ],
    )
    if (!candidates.length) continue

    const verdicts = await classifyAuthors(c, candidates)
    for (const cand of candidates) {
      const verdict = verdicts.get(cand.id)
      if (!verdict) continue
      const rows = await q(
        `insert into invite_tasks (category_id, message_id, target, mode, author_key, source, status, error, next_attempt_at)
         values ($1, $2, $3, $4, $5, 'chat', $6, $7, now() + make_interval(mins => $8)) on conflict do nothing returning id`,
        [
          c.id,
          cand.id,
          s.target,
          s.mode,
          cand.author_telegram_id,
          verdict.spam ? 'skipped' : 'pending',
          verdict.spam ? `Спам или не по теме: ${verdict.reason}`.slice(0, 300) : null,
          s.delayMinutes,
        ],
      )
      if (!verdict.spam) queued += rows.length
    }
  }
  return queued
}

const MAX_AUTHORS_PER_CYCLE = 40
const AUTHORS_BATCH = 20

const authorVerdictsSchema = z.object({
  verdicts: z.array(z.object({ n: z.number().int(), spam: z.boolean(), reason: z.string().max(200) })),
})

/**
 * Chat authors are not leads: the same chat is full of job offers, "easy money" bots and ads. The AI keeps only
 * people who look like real clients of the category. An author the AI did not answer for is retried next cycle.
 */
async function classifyAuthors(
  category: { id: ID; name: string; description: string | null },
  authors: { id: ID; author_name: string | null; text: string }[],
) {
  const result = new Map<ID, { spam: boolean; reason: string }>()
  for (let i = 0; i < authors.length; i += AUTHORS_BATCH) {
    const batch = authors.slice(i, i + AUTHORS_BATCH)
    const out = await generateJson(authorVerdictsSchema, {
      stage: 'lead_analysis',
      instructions: [
        `Ты фильтруешь авторов сообщений из тематических чатов для категории «${category.name}».${category.description?.trim() ? ` О категории: ${category.description.trim()}` : ''}`,
        'Нужно оставить только тех, кто своим сообщением показал живой интерес к теме категории, и отсеять всех остальных.',
        'spam = false ТОЛЬКО если сообщение по существу про тему категории: горы, склоны, лыжи или сноуборд, снег и погода на курорте, ски-пасс, прокат, снаряжение, жильё и трансфер для поездки, инструктор, поиск компании в поездку, впечатления и опыт катания. Автор должен выглядеть человеком, который катается или собирается поехать.',
        'spam = true для всего остально��о, в том числе: предложение ����одработки или лёгких денег («зелёные», «на руки», «за час», «напиши мне», «связь давай»); просьба сделать что-то за оплату (уборка, курьер, расклейка, «нужен человек»); реклама, продажа, услуги, набор в команду; крипта, ставки, казино, финансовые схемы; одинаковый шаблонный текст; любое сообщение не про горы, лыжи и поездки (бытовые вопросы, политика, обсуждение чата, приветствия, «+», «спасибо»).',
        'Если сомневаешься — spam = true: лучше пропустить подходящего, чем пригласить постороннего.',
        'Для каждого номера верни n, spam и reason (одно кор��ткое предложение).',
      ].join('\n'),
      prompt: batch.map((a, idx) => `[${idx + 1}] ${a.author_name || 'без имени'}: ${a.text.replace(/\s+/g, ' ').slice(0, 400)}`).join('\n'),
      categoryId: category.id,
      temperature: 0,
      timeoutMs: 45_000,
    })
    for (const v of out.verdicts) {
      const author = batch[v.n - 1]
      if (author) result.set(author.id, { spam: v.spam, reason: v.reason })
    }
  }
  return result
}

async function dismissApplication(applicationId: ID, why: string) {
  await q(`update applications set status = 'dismissed' where id = $1 and status = 'new'`, [applicationId])
  // The reply was queued by the pipeline in the same cycle; a dismissed lead must not get it.
  await q(
    `update outgoing_messages set status = 'failed', error = $2 where application_id = $1 and status = 'pending' and kind in ('reply', 'dialog_reply', 'spam_redirect')`,
    [applicationId, `${why} — ответ отменён`],
  )
}

export async function findInBases(baseIds: ID[], who: { username: string | null; telegramId: string | null; phones: string[] }) {
  if (!baseIds.length) return null
  return q1<{ base_name: string; kind: string; value: string }>(
    `select b.name as base_name, e.kind, e.value from lead_base_entries e join lead_bases b on b.id = e.base_id
     where e.base_id = any($1::uuid[]) and (
       (e.kind = 'username' and e.value = lower($2)) or (e.kind = 'user_id' and e.value = $3) or (e.kind = 'phone' and e.value = any($4::text[])))
     limit 1`,
    [baseIds, who.username ?? '', who.telegramId ?? '', who.phones],
  )
}

async function matchPairs(applicationId: ID, categoryId: ID, result: LeadAnalysisOutput, text: string, minScore: number) {
  const opposite = result.side === 'buyer' ? 'seller' : 'buyer'
  const rows = await q<{ id: ID; summary: string; text: string }>(
    `select a.id, a.analysis->>'summary' as summary, m.text from applications a join incoming_messages m on m.id = a.message_id
     where a.category_id = $1 and a.id <> $2 and a.analysis->>'side' = $3 and coalesce((a.analysis->>'irrelevant')::boolean, false) = false
       and a.created_at > now() - interval '14 days'
     order by a.created_at desc limit 300`,
    [categoryId, applicationId, opposite],
  )
  const mine = `${result.summary} ${result.summary} ${text}`
  const scored = rows
    .map((o) => ({ id: o.id, score: similarity(mine, `${o.summary ?? ''} ${o.summary ?? ''} ${o.text}`), summary: o.summary }))
    .filter((o) => o.score >= minScore)
    .sort((a, b) => b.score - a.score)
    .slice(0, 5)
  for (const o of scored) {
    const [buyer, seller] = result.side === 'buyer' ? [applicationId, o.id] : [o.id, applicationId]
    await q(
      `insert into lead_pairs (category_id, buyer_application_id, seller_application_id, score, reason)
       values ($1, $2, $3, $4, $5) on conflict (buyer_application_id, seller_application_id) do nothing`,
      [categoryId, buyer, seller, o.score, `«${result.summary}» ↔ «${o.summary ?? ''}»`.slice(0, 400)],
    )
  }
}

// ───────────── Telegram helpers ─────────────

async function resolveTarget(client: TelegramClient, target: string) {
  const t = parseTelegramTarget(target)
  if (!t) throw new Skip(`Не понимаю адрес «${target}» — укажите @username или ссылку t.me`)
  if (t.kind === 'username') return client.getEntity(t.value)
  const info = await client.invoke(new Api.messages.CheckChatInvite({ hash: t.value }))
  if (info instanceof Api.ChatInviteAlready) return info.chat
  throw new Error('Аккаунт-инвайтер не состоит в целевом чате — добавьте его туда, чтобы приглашать')
}

function toInputUser(peer: Api.TypeInputPeer): Api.TypeInputUser {
  if (peer instanceof Api.InputPeerUser) return new Api.InputUser({ userId: peer.userId, accessHash: peer.accessHash })
  if (peer instanceof Api.InputPeerUserFromMessage) return new Api.InputUserFromMessage({ peer: peer.peer, msgId: peer.msgId, userId: peer.userId })
  throw new Skip('Это не пользователь')
}

/**
 * Telegram answers "ok" even when the user's privacy forbids being added: such users come back in missingInvitees.
 * It can also answer "ok" with nobody missing and still not add anyone (a silent limit on the inviting account), so for
 * supergroups membership is confirmed afterwards — otherwise the task would be reported as a member who never arrived.
 * Returns how it ended so the caller can fall back to sending the invite link.
 */
async function addToTarget(client: TelegramClient, peer: Api.TypeInputPeer, target: string): Promise<'added' | 'privacy' | 'closed' | 'silent'> {
  const entity = await resolveTarget(client, target)
  const user = toInputUser(peer)
  let res: Api.messages.InvitedUsers
  if (entity instanceof Api.Channel) {
    const channel = new Api.InputChannel({ channelId: entity.id, accessHash: entity.accessHash ?? bigInt(0) })
    res = await client.invoke(new Api.channels.InviteToChannel({ channel, users: [user] }))
    const missing = res.missingInvitees ?? []
    if (missing.length) return missing.some((m) => m.premiumRequiredForPm) ? 'closed' : 'privacy'
    return (await isParticipant(client, channel, user)) ? 'added' : 'silent'
  }
  if (entity instanceof Api.Chat) {
    res = await client.invoke(new Api.messages.AddChatUser({ chatId: entity.id, userId: user, fwdLimit: 0 }))
    const missing = res.missingInvitees ?? []
    if (!missing.length) return 'added'
    return missing.some((m) => m.premiumRequiredForPm) ? 'closed' : 'privacy'
  }
  throw new Skip('Цель — не канал и не группа')
}

async function isParticipant(client: TelegramClient, channel: Api.InputChannel, user: Api.TypeInputUser) {
  try {
    const peer =
      user instanceof Api.InputUser
        ? new Api.InputPeerUser({ userId: user.userId, accessHash: user.accessHash })
        : user instanceof Api.InputUserFromMessage
          ? new Api.InputPeerUserFromMessage({ peer: user.peer, msgId: user.msgId, userId: user.userId })
          : null
    if (!peer) return true
    await client.invoke(new Api.channels.GetParticipant({ channel, participant: peer }))
    return true
  } catch (raw) {
    if (/USER_NOT_PARTICIPANT/.test(String((raw as Error)?.message ?? raw))) return false
    // Any other answer (no rights to look up members, flood) is not evidence of a failed invite.
    return true
  }
}

/** Accounts of the pool that still have room in the 24-hour limit, least used first. */
async function freeAccounts(pool: ID[], usedSql: string, limit: number) {
  if (!pool.length) return []
  const rows = await q<{ id: ID; used: number }>(
    `select t.id, (${usedSql})::int as used from telegram_accounts t
     where t.id = any($1::uuid[]) and t.session_encrypted is not null and t.status = 'active'
     order by used, random()`,
    [pool],
  )
  return rows.filter((r) => r.used < limit).map((r) => r.id)
}

// ───────────── Invites of category leads ─────────────

export async function runInvites(provider: ClientProvider, opts: { deadline: number; errors: string[] }) {
  const tasks = await q<Row>(
    `update invite_tasks t set next_attempt_at = now() + interval '5 minutes', attempts = t.attempts + 1
     where t.id in (select id from invite_tasks where status = 'pending' and next_attempt_at <= now() order by next_attempt_at for update skip locked limit 3)
     returning t.id`,
  )
  for (const { id } of tasks) {
    if (Date.now() > opts.deadline) break
    const t = await q1<Row>(
      `select t.*, coalesce(a.account_id, m.account_id) as parser_id, c.invite_settings,
              array(select ca.account_id from category_accounts ca where ca.category_id = t.category_id and ca.role = 'sender' order by ca.created_at) as sender_account_ids,
              array(select ga.id from telegram_accounts ga where ga.role = 'inviter' and ga.status = 'active' order by ga.id) as role_inviter_ids,
              m.author_name, m.author_username, m.author_telegram_id, m.author_access_hash, m.telegram_message_id,
              ch.telegram_id as chat_tg_id, ch.access_hash as chat_hash
       from invite_tasks t left join applications a on a.id = t.application_id
       join incoming_messages m on m.id = coalesce(t.message_id, a.message_id)
       left join categories c on c.id = t.category_id left join telegram_chats ch on ch.id = m.chat_id
       where t.id = $1`,
      [id],
    )
    if (!t) continue
    const settings = normalizeInvite(t.invite_settings)
    if (!settings.enabled) {
      await q(`update invite_tasks set status = 'skipped', error = 'Инвайт выключен в категории' where id = $1`, [id])
      continue
    }
    const last = await q1<{ at: string | null }>(`select max(done_at) as at from invite_tasks where category_id = $1 and status = 'done'`, [t.category_id])
    if (last?.at && Date.now() - new Date(last.at).getTime() < settings.delayMinutes * 60_000) {
      await q(`update invite_tasks set next_attempt_at = $2, attempts = greatest(0, attempts - 1) where id = $1`, [
        id,
        new Date(new Date(last.at).getTime() + settings.delayMinutes * 60_000),
      ])
      continue
    }
    await runOneInvite(provider, t, settings, opts.errors)
  }
}

/**
 * Who invites: an author with @username can be found by any account, so technical inviters do it — they only need to be in the
 * target chat. An author without @username is visible only to the collector that received the message.
 */
function invitePool(t: Row, settings: InviteSettings): ID[] {
  if (t.author_username) {
    if (settings.accountIds.length) return settings.accountIds
    const byRole = (t.role_inviter_ids as ID[] | null) ?? []
    if (byRole.length) return byRole
    const senders = (t.sender_account_ids as ID[] | null) ?? []
    return senders.length ? senders : [t.parser_id as ID]
  }
  return settings.noUsername === 'collector' && t.parser_id ? [t.parser_id as ID] : []
}

async function runOneInvite(provider: ClientProvider, t: Row, settings: InviteSettings, errors: string[]) {
  const pool = invitePool(t, settings)
  if (!pool.length) {
    await q(`update invite_tasks set status = 'skipped', error = $2, done_at = now() where id = $1`, [
      t.id,
      'У автора нет @username: техническому инвайтеру его не найти, а приглашение сборщиком выключено',
    ])
    return
  }
  const accounts = await freeAccounts(
    pool.filter(Boolean),
    `select count(*) from invite_tasks x where x.account_id = t.id and x.status = 'done' and x.done_at > now() - interval '24 hours'`,
    settings.dailyLimitPerAccount,
  )
  if (!accounts.length) {
    await q(`update invite_tasks set next_attempt_at = now() + interval '1 hour', attempts = greatest(0, attempts - 1), error = $2 where id = $1`, [
      t.id,
      t.author_username
        ? 'Нет свободных инвайтеров: дневной лимит исчерпан или аккаунты не активны — подключите ещё технический аккаунт'
        : 'Сборщик, видевший автора, исчерпал дневной лимит или не активен',
    ])
    return
  }
  const accountId = accounts[0]
  try {
    const { client } = await provider(accountId)
    const isParser = accountId === t.parser_id
    let peer: Api.TypeInputPeer
    if (t.author_username) peer = await client.getInputEntity(String(t.author_username))
    else if (isParser && t.author_telegram_id && t.author_access_hash)
      peer = new Api.InputPeerUser({ userId: bigInt(String(t.author_telegram_id)), accessHash: bigInt(String(t.author_access_hash)) })
    else if (isParser && t.author_telegram_id && t.chat_tg_id)
      peer = new Api.InputPeerUserFromMessage({
        peer: inputPeerFor({ telegram_id: String(t.chat_tg_id), access_hash: (t.chat_hash as string | null) ?? null }),
        msgId: Number(t.telegram_message_id),
        userId: bigInt(String(t.author_telegram_id)),
      })
    else throw new Skip('У автора нет @username, а инвайтер не видел его сообщение')

    const sendLink = async () => {
      const name = String(t.author_name ?? '')
      const text = fillPlaceholders(settings.linkMessage, { firstName: name.split(' ')[0], name, username: (t.author_username as string | null) ?? null, link: targetLink(String(t.target)) })
      await client.sendMessage(peer, { message: text, linkPreview: true })
    }
    let note: string | null = null
    if (t.mode === 'add') {
      const outcome = await addToTarget(client, peer, String(t.target))
      if (outcome === 'closed') throw new Skip('Приватность запрещает добавлять, а личка закрыта для не-Premium')
      if (outcome === 'privacy') {
        await sendLink()
        note = 'Приватность запрещает добавлять — отправлена ссылка в ЛС'
      }
      if (outcome === 'silent') {
        await sendLink()
        note = 'Telegram принял приглашение, но человек в группе не появился (скрытое ограничение на приглашения от этого аккаунта) — отправлена ссылка в ЛС'
      }
    } else await sendLink()
    await q(`update invite_tasks set status = 'done', account_id = $2, done_at = now(), error = $3 where id = $1`, [t.id, accountId, note])
    await notifyInvite(t.id as ID)
  } catch (raw) {
    const err = classify(raw)
    if (err instanceof Defer) {
      await q(`update invite_tasks set next_attempt_at = now() + make_interval(secs => $2), error = $3 where id = $1`, [t.id, err.seconds, err.message])
      // PEER_FLOOD is Telegram's spam block: recorded like a @SpamBot check so reports and alerts see it.
      if (err.message.includes('PEER_FLOOD')) {
        await q(
          `insert into account_spam_checks (account_id, status, limited_until, reply) values ($1, 'limited', now() + make_interval(secs => $2), 'PEER_FLOOD при инвайте')`,
          [accountId, err.seconds],
        )
      }
    } else if (err instanceof Skip) {
      await q(`update invite_tasks set status = 'skipped', account_id = $2, error = $3, done_at = now() where id = $1`, [t.id, accountId, err.message])
    } else {
      const final = Number(t.attempts ?? 0) + 1 >= 3
      await q(`update invite_tasks set status = case when $3 then 'failed' else 'pending' end, account_id = $2, error = $4, next_attempt_at = now() + interval '30 minutes' where id = $1`, [
        t.id,
        accountId,
        final,
        err.message.slice(0, 500),
      ])
      if (final) errors.push(`Инвайт: ${err.message}`)
    }
  }
}

// ───────────── Activity right after a mass join ─────────────

const commentSchema = z.object({ text: z.string().min(1).max(400) })

async function runJoinActivity(provider: ClientProvider, opts: { deadline: number; errors: string[] }) {
  const rows = await q<Row>(
    `update catalog_assignments ca set activity_at = now()
     from catalog_chats cc, categories c, telegram_chats tc
     where cc.id = ca.catalog_chat_id and c.id = cc.category_id and tc.id = ca.chat_id
       and (ca.catalog_chat_id, ca.account_id) in (
         select x.catalog_chat_id, x.account_id from catalog_assignments x
         join catalog_chats xc on xc.id = x.catalog_chat_id join categories xg on xg.id = xc.category_id
         where x.state = 'joined' and x.activity_at is null and x.chat_id is not null
           and x.joined_at > now() - interval '3 days'
           and (xg.invite_settings->'joinActivity'->>'enabled')::boolean is true
           and x.joined_at < now() - make_interval(mins => coalesce((xg.invite_settings->'joinActivity'->>'delayMinutes')::int, 30))
         order by x.joined_at for update of x skip locked limit 3)
     returning ca.catalog_chat_id, ca.account_id, c.id as category_id, c.invite_settings, tc.telegram_id, tc.access_hash, tc.type, tc.title`,
  )
  for (const r of rows) {
    if (Date.now() > opts.deadline) {
      await q('update catalog_assignments set activity_at = null where catalog_chat_id = $1 and account_id = $2', [r.catalog_chat_id, r.account_id])
      continue
    }
    const s = normalizeInvite(r.invite_settings).joinActivity
    const notes: string[] = []
    try {
      const { client } = await provider(r.account_id as ID)
      const peer = inputPeerFor({ telegram_id: String(r.telegram_id), access_hash: (r.access_hash as string | null) ?? null })
      const messages = s.viewPosts || s.commentEnabled ? await client.getMessages(peer, { limit: Math.max(s.viewPosts, 5) }) : []
      const posts = messages.filter((m) => m instanceof Api.Message)
      if (s.viewPosts && posts.length) {
        const ids = posts.slice(0, s.viewPosts).map((m) => m.id)
        await client.invoke(new Api.messages.GetMessagesViews({ peer, id: ids, increment: true }))
        notes.push(`просмотрено ${ids.length}`)
      }
      let reacted = 0
      if (s.reactions.length && s.reactProbability) {
        for (const m of posts.slice(0, s.viewPosts || 5)) {
          if (Math.random() * 100 >= s.reactProbability) continue
          const emoticon = s.reactions[Math.floor(Math.random() * s.reactions.length)]
          try {
            await client.invoke(new Api.messages.SendReaction({ peer, msgId: m.id, reaction: [new Api.ReactionEmoji({ emoticon })] }))
            reacted++
            await sleep(1500 + Math.random() * 2500)
          } catch (err) {
            if (floodWaitSeconds(err) !== null) break
          }
        }
        if (reacted) notes.push(`реакций ${reacted}`)
      }
      if (s.commentEnabled && r.type !== 'channel' && Math.random() * 100 < s.commentProbability) {
        const context = posts
          .slice(0, 8)
          .map((m) => (m as Api.Message).message)
          .filter(Boolean)
          .reverse()
          .join('\n---\n')
          .slice(0, 3000)
        const out = await generateJson(commentSchema, {
          stage: 'join_comment',
          instructions: s.commentPrompt,
          prompt: `Чат «${r.title}». Последние сообщения:\n${context || '(пусто)'}`,
          model: s.model || undefined,
          categoryId: r.category_id as ID,
          temperature: 0.8,
        })
        await client.sendMessage(peer, { message: out.text })
        notes.push('написал сообщение')
      }
      await q('update catalog_assignments set activity_note = $3 where catalog_chat_id = $1 and account_id = $2', [r.catalog_chat_id, r.account_id, notes.join(', ') || 'нечего делать'])
    } catch (err) {
      await q('update catalog_assignments set activity_note = $3 where catalog_chat_id = $1 and account_id = $2', [
        r.catalog_chat_id,
        r.account_id,
        `Ошибка: ${errorText(err)}`.slice(0, 400),
      ])
      opts.errors.push(`Активность в «${r.title}»: ${errorText(err)}`)
    }
  }
}

// ───────────── Campaigns over a contact base ─────────────

const messageSchema = z.object({ text: z.string().min(1).max(1500) })

export async function writeBaseMessage(c: { prompt: string; template: string; model: string; categoryId?: ID | null }, who: { name: string; username: string | null }) {
  if (!c.prompt.trim()) return fillPlaceholders(c.template, { firstName: who.name.split(' ')[0], name: who.name, username: who.username })
  const out = await generateJson(messageSchema, {
    stage: 'base_message',
    instructions: `${c.prompt}\n\nНапиши одно личное сообщение получателю. Без markdown.${c.template.trim() ? `\nОриентир по смыслу:\n${c.template}` : ''}`,
    prompt: `Получатель: ${who.name || 'имя неизвестно'}${who.username ? ` (@${who.username})` : ''}`,
    model: c.model || undefined,
    temperature: 0.8,
  })
  return out.text.trim()
}

async function runBaseCampaigns(provider: ClientProvider, opts: { deadline: number; errors: string[] }) {
  for (let i = 0; i < 3 && Date.now() < opts.deadline; i++) {
    const c = await q1<Row>(
      `update base_campaigns set next_run_at = now() + interval '2 minutes'
       where id = (select id from base_campaigns where enabled and next_run_at <= now() order by next_run_at for update skip locked limit 1)
       returning *`,
    )
    if (!c) return
    await q(
      `insert into base_campaign_targets (campaign_id, entry_id) select $1, e.id from lead_base_entries e where e.base_id = $2 on conflict do nothing`,
      [c.id, c.base_id],
    )
    const target = await q1<Row>(
      `select t.entry_id, t.attempts, e.kind, e.value, e.note from base_campaign_targets t join lead_base_entries e on e.id = t.entry_id
       where t.campaign_id = $1 and t.status = 'pending' order by t.attempts, t.created_at limit 1`,
      [c.id],
    )
    if (!target) {
      await q(`update base_campaigns set enabled = false, updated_at = now() where id = $1`, [c.id])
      continue
    }
    const accounts = await freeAccounts(
      (c.account_ids as ID[]) ?? [],
      `select count(*) from base_campaign_targets x where x.account_id = t.id and x.status = 'done' and x.done_at > now() - interval '24 hours'`,
      Number(c.daily_limit_per_account),
    )
    if (!accounts.length) {
      await q(`update base_campaigns set next_run_at = now() + interval '30 minutes' where id = $1`, [c.id])
      continue
    }
    const accountId = accounts[0]
    const delay = Number(c.delay_min_seconds) + Math.random() * Math.max(0, Number(c.delay_max_seconds) - Number(c.delay_min_seconds))
    try {
      const { client } = await provider(accountId)
      const { peer, name, username, imported } = await resolveEntry(client, String(target.kind), String(target.value), String(target.note ?? ''))
      let text: string | null = null
      try {
        if (c.mode === 'invite') await addToTarget(client, peer, String(c.target))
        else {
          text = await writeBaseMessage({ prompt: String(c.prompt), template: String(c.template), model: String(c.model) }, { name, username })
          await client.sendMessage(peer, { message: fillPlaceholders(text, { firstName: name.split(' ')[0], name, username, link: c.target ? targetLink(String(c.target)) : '' }) })
        }
      } finally {
        if (imported) await client.invoke(new Api.contacts.DeleteContacts({ id: [toInputUser(peer)] })).catch(() => {})
      }
      await q(`update base_campaign_targets set status = 'done', account_id = $3, text = $4, error = null, done_at = now() where campaign_id = $1 and entry_id = $2`, [
        c.id,
        target.entry_id,
        accountId,
        text,
      ])
      await q(`update base_campaigns set next_run_at = now() + make_interval(secs => $2) where id = $1`, [c.id, Math.round(delay)])
    } catch (raw) {
      const err = classify(raw)
      if (err instanceof Defer) {
        await q(`update base_campaigns set next_run_at = now() + make_interval(secs => $2) where id = $1`, [c.id, Math.min(err.seconds, 6 * 3600)])
        await q(`update base_campaign_targets set error = $3 where campaign_id = $1 and entry_id = $2`, [c.id, target.entry_id, err.message])
      } else {
        const final = err instanceof Skip || Number(target.attempts ?? 0) + 1 >= 3
        await q(
          `update base_campaign_targets set status = $3, attempts = attempts + 1, account_id = $4, error = $5, done_at = case when $6 then now() else null end
           where campaign_id = $1 and entry_id = $2`,
          [c.id, target.entry_id, err instanceof Skip ? 'skipped' : final ? 'failed' : 'pending', accountId, err.message.slice(0, 500), final],
        )
        await q(`update base_campaigns set next_run_at = now() + make_interval(secs => $2) where id = $1`, [c.id, Math.round(delay / 2)])
      }
    }
  }
}

async function resolveEntry(client: TelegramClient, kind: string, value: string, note: string) {
  if (kind === 'username') {
    const peer = await client.getInputEntity(value)
    const user = await client.getEntity(peer).catch(() => null)
    const name = user instanceof Api.User ? [user.firstName, user.lastName].filter(Boolean).join(' ') : note
    return { peer, name: name || note, username: value, imported: false }
  }
  if (kind === 'phone') {
    const res = await client.invoke(
      new Api.contacts.ImportContacts({
        contacts: [new Api.InputPhoneContact({ clientId: bigInt(Math.floor(Math.random() * 1e9)), phone: `+${value}`, firstName: note || value, lastName: '' })],
      }),
    )
    const user = res.users.find((u): u is Api.User => u instanceof Api.User)
    if (!user || !user.accessHash) throw new Skip('Номер не зарегистрирован в Telegram или скрыт настройками приватности')
    return {
      peer: new Api.InputPeerUser({ userId: user.id, accessHash: user.accessHash }),
      name: [user.firstName, user.lastName].filter(Boolean).join(' ') || note,
      username: user.username ?? null,
      imported: true,
    }
  }
  throw new Skip('По числовому ID без @username или номера написать нельзя')
}
