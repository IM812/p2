import bigInt from 'big-integer'
import { Api, type TelegramClient } from 'telegram'
import { q, q1 } from '../server/db'
import type { AppSettings, ID } from '../types'
import { errorText, floodWaitSeconds, logEvent, telegramErrorCode } from './events'
import { joinByLink, leaveChat, syncChats } from './tg-chats'
import { inputChannelFor } from './tg-client'

/** Errors after which retrying the same link is pointless until an admin changes something. */
const PERMANENT = new Set([
  'INVITE_HASH_EXPIRED',
  'INVITE_HASH_INVALID',
  'USERNAME_NOT_OCCUPIED',
  'USERNAME_INVALID',
  'CHANNEL_PRIVATE',
  'CHANNEL_INVALID',
  'USER_BANNED_IN_CHANNEL',
  'CHANNELS_TOO_MUCH',
  'USER_CHANNELS_TOO_MUCH',
])

const ERROR_TEXT: Record<string, string> = {
  INVITE_HASH_EXPIRED: 'Ссылка-приглашение истекла',
  INVITE_HASH_INVALID: 'Ссылка-приглашение недействительна',
  USERNAME_NOT_OCCUPIED: 'Чат с таким @username не найден',
  USERNAME_INVALID: 'Некорректный @username',
  CHANNEL_PRIVATE: 'Чат закрыт или аккаунт заблокирован в нём',
  CHANNEL_INVALID: 'Чат не найден',
  USER_BANNED_IN_CHANNEL: 'Аккаунт заблокирован в этом чате',
  CHANNELS_TOO_MUCH: 'Аккаунт состоит в максимуме чатов (500)',
  USER_CHANNELS_TOO_MUCH: 'Аккаунт состоит в максимуме чатов (500)',
  INVITE_REQUEST_SENT: 'Заявка на вступление отправлена — ждём одобрения админа',
}

export interface ReconcileOptions {
  /** Re-read the account's dialog list from Telegram (otherwise only due joins run). */
  syncDialogs: boolean
  settings: Pick<AppSettings, 'joinIntervalSeconds' | 'autoRejoinKicked' | 'autoLeaveExtraChats' | 'joinsPaused'>
  deadline: number
}

export interface ReconcileResult {
  joined: number
  kicked: number
  failed: number
  /** Chats outside the catalog that appeared since the previous check. */
  extra: number
  left: number
}

/**
 * Chats used by the system itself (delivery groups, test chats, report and alert groups, bot groups of categories).
 * An account someone added there by hand is not a stranger's invite, so it must neither be reported as "extra"
 * nor auto-left. Expects alias `c` (telegram_chats).
 */
const NOT_SERVICE_CHAT = `not exists (
    select 1 from categories k
    where k.notify_chat_id = c.id
      or (k.reply_test_chat <> '' and k.reply_test_chat = c.telegram_id)
      or c.telegram_id in (k.bot_chat_id, k.bot_keywords_chat, k.bot_applications_chat, k.bot_replies_chat))
  and not exists (
    select 1 from app_settings s
    where s.id = 1 and c.telegram_id in (s.data->>'summaryChatId', s.data->>'alertsChatId'))
  and not exists (select 1 from category_reports r where r.chat_id <> '' and r.chat_id = c.telegram_id)`

/**
 * Chats the account is in that the catalog does not assign to this account. Shared with the admin list so both
 * agree on what "extra" means. Notification groups used for delivery are never extra.
 */
/** The operators' feed group is never in the catalog, but accounts must stay in it: it is not an "extra" chat. */
const FEED_CHAT_ID = (process.env.NC_FEED_CHAT_ID?.trim() || '-5344622884')
const NOT_FEED_CHAT = /^-?\d+$/.test(FEED_CHAT_ID) ? `c.telegram_id <> '${FEED_CHAT_ID}'` : 'true'

/**
 * Neurocommenting accounts join channel discussion groups and the feed group on their own, outside the catalog.
 * Leaving those as "extra" would break commenting, so their chat set is not the catalog's business.
 */
const NOT_NEUROCOMMENT_ACCOUNT = `not exists (select 1 from neurocomment_accounts na where na.account_id = c.account_id)`

export const EXTRA_CHATS_WHERE = `
  c.status <> 'unavailable'
  and ${NOT_FEED_CHAT}
  and ${NOT_NEUROCOMMENT_ACCOUNT}
  and not exists (
    select 1 from catalog_assignments a join catalog_chats cc on cc.id = a.catalog_chat_id
    where a.account_id = c.account_id
      and (a.chat_id = c.id or cc.telegram_id = c.telegram_id or (cc.username is not null and lower(cc.username) = lower(c.username))))
  and ${NOT_SERVICE_CHAT}`

const MAX_AUTO_LEAVE = 3
/**
 * Auto-leave is switched off regardless of the panel setting: it removed accounts from chats they need.
 * Extra chats are still reported and handled by hand in "Каталог чатов → Лишние".
 */
const AUTO_LEAVE_ENABLED = false

const CHAT_LINK_KEY = `case when c.username is not null then 'u:' || lower(c.username) else 'id:' || c.telegram_id end`

/** Puts every chat the account already has into the catalog once, so categories can pick them right away. */
export async function seedCatalogFromAccount(accountId: ID) {
  const pending = await q1('select 1 from telegram_accounts where id = $1 and catalog_seeded_at is null', [accountId])
  if (!pending) return 0
  return adoptAccountChats(accountId)
}

/** Set-based: one statement per table regardless of how many chats the account has. */
export async function adoptAccountChats(accountId: ID) {
  const source = `from telegram_chats c
     where c.account_id = $1 and c.status <> 'unavailable'
       and ${NOT_SERVICE_CHAT}`
  await q(
    `insert into catalog_chats (link, link_key, username, telegram_id, title, category_id)
     select distinct on (${CHAT_LINK_KEY})
       case when c.username is not null then 'https://t.me/' || c.username else c.title end,
       ${CHAT_LINK_KEY}, c.username, c.telegram_id, c.title, c.category_id
     ${source}
     on conflict (link_key) do update set telegram_id = coalesce(catalog_chats.telegram_id, excluded.telegram_id), updated_at = now()`,
    [accountId],
  )
  const linked = await q(
    `insert into catalog_assignments (catalog_chat_id, account_id, state, chat_id, joined_at, checked_at)
     select cc.id, c.account_id, 'joined', c.id, now(), now()
     ${source.replace('from telegram_chats c', `from telegram_chats c join catalog_chats cc on cc.link_key = ${CHAT_LINK_KEY}`)}
     on conflict do nothing returning 1`,
    [accountId],
  )
  await q('update telegram_accounts set catalog_seeded_at = now() where id = $1', [accountId])
  if (linked.length) {
    await logEvent({ level: 'info', type: 'settings_changed', accountId, summary: `Чаты аккаунта добавлены в каталог: ${linked.length}` })
  }
  return linked.length
}

/**
 * A chat the account created or administers is never "someone else's": leaving it would drop the owner out of their
 * own group. Any failure to check counts as "owned", so an uncertain case never triggers a leave.
 */
async function isOwnedOrAdmin(client: TelegramClient, chat: { telegram_id: string; access_hash: string | null }) {
  try {
    if (chat.telegram_id.startsWith('-100')) {
      const res = await client.invoke(new Api.channels.GetChannels({ id: [inputChannelFor(chat)] }))
      const channel = res.chats[0]
      return !(channel instanceof Api.Channel) || Boolean(channel.creator) || !!channel.adminRights
    }
    const res = await client.invoke(new Api.messages.GetChats({ id: [bigInt(chat.telegram_id.slice(1))] }))
    const group = res.chats[0]
    return !(group instanceof Api.Chat) || Boolean(group.creator) || !!group.adminRights
  } catch {
    return true
  }
}

/** Reports (and optionally leaves) chats someone added the account to since the previous check. */
async function handleExtras(client: TelegramClient, accountId: ID, since: Date | null, autoLeave: boolean) {
  // First check of an account: everything is "new", which says nothing about strangers adding it.
  if (!since) return { extra: 0, left: 0 }
  const found = await q<{ id: ID; title: string; username: string | null; telegram_id: string; access_hash: string | null }>(
    `select c.id, c.title, c.username, c.telegram_id, c.access_hash from telegram_chats c
     where c.account_id = $1 and c.member_since > $2 and ${EXTRA_CHATS_WHERE}
     order by c.member_since`,
    [accountId, since],
  )
  const fresh = found
  if (fresh.length === 0) return { extra: 0, left: 0 }
  let left = 0
  if (autoLeave) {
    let attempts = 0
    for (const chat of fresh) {
      if (attempts >= MAX_AUTO_LEAVE) break
      if (await isOwnedOrAdmin(client, chat)) continue
      attempts++
      try {
        await leaveChat(client, accountId, chat.id)
        left++
      } catch (err) {
        await logEvent({ level: 'error', type: 'telegram_api_error', accountId, chatId: chat.id, summary: `Не удалось выйти из лишнего чата «${chat.title}»: ${errorText(err)}` })
      }
    }
  }
  const names = fresh.slice(0, 5).map((c) => `«${c.title}»`).join(', ') + (fresh.length > 5 ? ` и ещё ${fresh.length - 5}` : '')
  await logEvent({
    level: 'warning',
    type: 'chat_joined',
    accountId,
    chatId: fresh.length === 1 ? fresh[0].id : null,
    summary: autoLeave
      ? `Аккаунт добавили в чаты не из каталога: ${names}. Вышел автоматически: ${left}`
      : `Аккаунт добавили в чаты не из каталога: ${names}. Решите в «Каталог чатов → Лишние»`,
  })
  return { extra: fresh.length, left }
}

/**
 * Category a joined chat is monitored under: the catalog entry's own category, then its category link, then the
 * account's work category. Relying on `cc.category_id` alone left joined chats unassigned and unmonitored.
 * Expects aliases `cc` (catalog_chats) and `a` (catalog_assignments).
 */
const CATALOG_CATEGORY = `coalesce(
  cc.category_id,
  (select ccc.category_id from category_catalog_chats ccc where ccc.catalog_chat_id = cc.id limit 1),
  (select ta.work_category_id from telegram_accounts ta where ta.id = a.account_id)
)`

const KICKS_TO_GIVE_UP = 3

/** Assignments for which the account must currently be in the chat — matched against the stored dialogs. */
async function matchMemberships(accountId: ID) {
  const rows = await q<{ catalog_chat_id: ID; state: string; title: string | null; link: string; chat_id: ID | null; telegram_id: string | null; chat_title: string | null; category_id: ID | null }>(
    `select a.catalog_chat_id, a.state, cc.title, cc.link, ${CATALOG_CATEGORY} as category_id, ch.id as chat_id, ch.telegram_id, ch.title as chat_title
     from catalog_assignments a
     join catalog_chats cc on cc.id = a.catalog_chat_id
     left join lateral (
       select c.id, c.telegram_id, c.title from telegram_chats c
       where c.account_id = a.account_id and c.status <> 'unavailable'
         and ((cc.telegram_id is not null and c.telegram_id = cc.telegram_id)
           or (cc.username is not null and lower(c.username) = lower(cc.username)))
       limit 1
     ) ch on true
     where a.account_id = $1`,
    [accountId],
  )
  let kicked = 0
  for (const r of rows) {
    if (r.chat_id) {
      await q(
        `update catalog_assignments set state = 'joined', chat_id = $3, last_error = null, attempts = 0, checked_at = now(),
           joined_at = case when state = 'joined' then joined_at else now() end, left_at = null
         where catalog_chat_id = $1 and account_id = $2`,
        [r.catalog_chat_id, accountId, r.chat_id],
      )
      await q(`update catalog_chats set telegram_id = coalesce(telegram_id, $2), title = $3, updated_at = now() where id = $1`, [r.catalog_chat_id, r.telegram_id, r.chat_title])
      if (r.category_id) await applyCategory(r.chat_id, r.category_id)
      continue
    }
    if (r.state === 'joined') {
      kicked++
      const k = await q1<{ kicks: number; state: string }>(
        `update catalog_assignments set
           kicks = case when last_kick_at > now() - interval '3 days' then kicks + 1 else 1 end,
           last_kick_at = now(), left_at = now(), checked_at = now(), chat_id = null,
           state = case when last_kick_at > now() - interval '3 days' and kicks + 1 >= ${KICKS_TO_GIVE_UP} then 'failed' else 'kicked' end,
           next_attempt_at = now() + case when last_kick_at > now() - interval '3 days' then interval '24 hours' else interval '6 hours' end,
           last_error = case when last_kick_at > now() - interval '3 days' and kicks + 1 >= ${KICKS_TO_GIVE_UP}
             then 'Чат исключает аккаунт вскоре после вступления (${KICKS_TO_GIVE_UP} раза за 3 дня) — скорее всего, там антиспам-бот или капча. Автовступление остановлено.'
             else 'Аккаунта больше нет в чате — его исключили или он вышел' end
         where catalog_chat_id = $1 and account_id = $2
         returning kicks, state`,
        [r.catalog_chat_id, accountId],
      )
      const title = r.title ?? r.link
      await logEvent({
        level: 'warning',
        type: 'chat_left',
        accountId,
        summary:
          k?.state === 'failed'
            ? `Аккаунт снова исключён из «${title}» — уже ${k.kicks}-й раз за 3 дня. Скорее всего, в чате антиспам-бот или капча, выкидывающая новичков. Автовступление в этот чат остановлено, чтобы не получить спамблок.`
            : k && k.kicks > 1
              ? `Аккаунт снова исключён из «${title}» (${k.kicks}-й раз за 3 дня). Повторим вступление через 24 ч; после ${KICKS_TO_GIVE_UP}-го раза перестанем.`
              : `Аккаунт исключён из «${title}» — чат из каталога. Повторим вступление через 6 ч.`,
      })
    } else {
      await q(`update catalog_assignments set checked_at = now() where catalog_chat_id = $1 and account_id = $2`, [r.catalog_chat_id, accountId])
    }
  }
  return kicked
}

/** Chats joined via the catalog inherit the catalog category and start being monitored. */
async function applyCategory(chatId: ID, categoryId: ID) {
  await q(
    `update telegram_chats set category_id = $2, status = 'active', updated_at = now()
     where id = $1 and category_id is null and status in ('pending','stopped')`,
    [chatId, categoryId],
  )
}

async function joinDue(client: TelegramClient, accountId: ID, opts: ReconcileOptions): Promise<{ joined: number; failed: number }> {
  if (opts.settings.joinsPaused) return { joined: 0, failed: 0 }
  const spacing = Math.max(30, opts.settings.joinIntervalSeconds ?? 180)
  const ready = await q1<{ ok: boolean }>(
    `select (last_join_at is null or last_join_at < now() - make_interval(secs => $2)) as ok from telegram_accounts where id = $1`,
    [accountId, spacing],
  )
  if (!ready?.ok || Date.now() > opts.deadline) return { joined: 0, failed: 0 }

  const states = opts.settings.autoRejoinKicked ? ['pending', 'kicked'] : ['pending']
  const due = await q1<{ catalog_chat_id: ID; link: string; link_key: string; title: string | null; category_id: ID | null; attempts: number }>(
    `select a.catalog_chat_id, cc.link, cc.link_key, cc.title, ${CATALOG_CATEGORY} as category_id, a.attempts
     from catalog_assignments a join catalog_chats cc on cc.id = a.catalog_chat_id
     where a.account_id = $1 and a.state = any($2::text[]) and a.next_attempt_at <= now()
     order by a.next_attempt_at limit 1`,
    [accountId, states],
  )
  if (!due) return { joined: 0, failed: 0 }
  await q(`update telegram_accounts set last_join_at = now() where id = $1`, [accountId])

  if (due.link_key.startsWith('id:')) {
    await markFailed(due.catalog_chat_id, accountId, 'У чата нет публичной ссылки или приглашения — укажите ссылку в каталоге')
    return { joined: 0, failed: 1 }
  }

  try {
    const joined = await joinByLink(client, accountId, due.link)
    if (!joined) {
      await retryLater(due.catalog_chat_id, accountId, 'Telegram не вернул чат — проверим при следующей сверке', 30 * 60)
      return { joined: 0, failed: 0 }
    }
    await q(
      `update catalog_assignments set state = 'joined', chat_id = $3, last_error = null, attempts = 0, joined_at = now(), left_at = null, checked_at = now()
       where catalog_chat_id = $1 and account_id = $2`,
      [due.catalog_chat_id, accountId, joined.chatId],
    )
    await q(
      `update catalog_chats set telegram_id = $2, title = $3, username = coalesce(username, $4), updated_at = now() where id = $1`,
      [due.catalog_chat_id, joined.telegramId, joined.title, joined.username],
    )
    if (due.category_id) await applyCategory(joined.chatId, due.category_id)
    await logEvent({ level: 'info', type: 'chat_joined', accountId, chatId: joined.chatId, summary: `Аккаунт вступил в «${joined.title}» по каталогу` })
    return { joined: 1, failed: 0 }
  } catch (err) {
    const code = telegramErrorCode(err)
    const wait = floodWaitSeconds(err)
    if (wait !== null) {
      // The whole account is rate-limited, not just this chat.
      await q(`update telegram_accounts set last_join_at = now() + make_interval(secs => $2) where id = $1`, [accountId, wait])
      await retryLater(due.catalog_chat_id, accountId, `Ограничение Telegram: повтор через ${Math.ceil(wait / 60)} мин`, wait, false)
      return { joined: 0, failed: 0 }
    }
    if (code === 'INVITE_REQUEST_SENT') {
      await retryLater(due.catalog_chat_id, accountId, ERROR_TEXT[code], 60 * 60, false)
      return { joined: 0, failed: 0 }
    }
    const message = (code && ERROR_TEXT[code]) || errorText(err)
    if ((code && PERMANENT.has(code)) || due.attempts >= 4) {
      await markFailed(due.catalog_chat_id, accountId, message)
      await logEvent({ level: 'error', type: 'telegram_api_error', accountId, summary: `Не удалось вступить в «${due.title ?? due.link}»: ${message}` })
      return { joined: 0, failed: 1 }
    }
    await retryLater(due.catalog_chat_id, accountId, message, 10 * 60 * 2 ** due.attempts)
    return { joined: 0, failed: 0 }
  }
}

async function retryLater(catalogChatId: ID, accountId: ID, error: string, seconds: number, countAttempt = true) {
  await q(
    `update catalog_assignments set last_error = $3, attempts = attempts + $5, next_attempt_at = now() + make_interval(secs => $4), checked_at = now()
     where catalog_chat_id = $1 and account_id = $2`,
    [catalogChatId, accountId, error, seconds, countAttempt ? 1 : 0],
  )
}

async function markFailed(catalogChatId: ID, accountId: ID, error: string) {
  await q(
    `update catalog_assignments set state = 'failed', last_error = $3, attempts = attempts + 1, checked_at = now() where catalog_chat_id = $1 and account_id = $2`,
    [catalogChatId, accountId, error],
  )
}

/**
 * Brings one account in line with the catalog: refreshes its dialogs, confirms memberships, flags kicks and joins
 * at most one missing chat (joins are spaced out per account to avoid Telegram flood limits).
 */
export async function reconcileAccount(client: TelegramClient, accountId: ID, opts: ReconcileOptions): Promise<ReconcileResult> {
  let kicked = 0
  let extras = { extra: 0, left: 0 }
  if (opts.syncDialogs) {
    const prev = await q1<{ chats_checked_at: Date | null }>('select chats_checked_at from telegram_accounts where id = $1', [accountId])
    // Claimed up front: an account whose sync keeps failing must move to the back of the queue, not block it.
    await q(`update telegram_accounts set chats_checked_at = now() where id = $1`, [accountId])
    await syncChats(client, accountId, { quiet: true })
    await seedCatalogFromAccount(accountId)
    kicked = await matchMemberships(accountId)
    extras = await handleExtras(client, accountId, prev?.chats_checked_at ?? null, AUTO_LEAVE_ENABLED && !!opts.settings.autoLeaveExtraChats)
  }
  const { joined, failed } = await joinDue(client, accountId, opts)
  return { joined, kicked, failed, ...extras }
}

/** Accounts whose dialog list is older than the sync interval, or that have joins waiting. */
export async function accountsDueForCatalog(intervalMinutes: number) {
  return q<{ id: ID; sync: boolean }>(
    `select a.id, (a.chats_checked_at is null or a.chats_checked_at < now() - make_interval(mins => $1)) as sync
     from telegram_accounts a
     where a.session_encrypted is not null and a.status = 'active'
       and (a.chats_checked_at is null or a.chats_checked_at < now() - make_interval(mins => $1)
            or exists (select 1 from catalog_assignments x where x.account_id = a.id and x.state = 'pending' and x.next_attempt_at <= now()))
     order by a.chats_checked_at nulls first`,
    [Math.max(5, intervalMinutes)],
  )
}
