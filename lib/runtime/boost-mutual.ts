import { Api } from 'telegram'
import { MUTUAL_BOOST_SETTINGS } from '../api/boost'
import { q, q1 } from '../server/db'
import type { ID } from '../types'
import { errorText, floodWaitSeconds } from './events'
import type { ClientProvider } from './tg-client'

const ELIGIBLE = `a.status = 'active' and a.session_encrypted is not null`
const RESCAN_DAYS = 3
const SCANS_PER_RUN = 2
const SCAN_TIMEOUT_MS = 30_000
const TOPUP_EVERY_MINUTES = 10

/** Compares a stored link (`@name`, `t.me/name`, `https://t.me/name`) with a bare username. */
const LINK_USERNAME_SQL = `lower(regexp_replace(channel_link, '^(https?://)?(www\\.)?(t\\.me/)?@?', '', 'i'))`

function withTimeout<T>(work: Promise<T>, ms: number) {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`нет ответа от Telegram за ${Math.round(ms / 1000)} с`)), ms)
  })
  return Promise.race([work, timeout]).finally(() => clearTimeout(timer))
}

async function adoptChannel(ownerId: ID, channel: Api.Channel) {
  const username = channel.username!.toLowerCase()
  const title = channel.title?.trim() || `@${channel.username}`
  const existing = await q1<{ id: ID }>(`select id from boost_campaigns where ${LINK_USERNAME_SQL} = $1 or channel_id = $2 limit 1`, [username, channel.id.toString()])
  if (existing) {
    await q(
      `update boost_campaigns set owner_account_id = coalesce(owner_account_id, $2), channel_id = coalesce(channel_id, $3),
         channel_title = case when channel_title = '' then $4 else channel_title end
       where id = $1`,
      [existing.id, ownerId, channel.id.toString(), title],
    )
    return
  }
  await q(
    `insert into boost_campaigns (name, channel_link, channel_title, channel_id, enabled, settings, owner_account_id, auto)
     values ($1, $2, $1, $3, true, $4::jsonb, $5, true)`,
    [title, `https://t.me/${channel.username}`, channel.id.toString(), JSON.stringify(MUTUAL_BOOST_SETTINGS), ownerId],
  )
}

async function scanAccount(provider: ClientProvider, accountId: ID) {
  const handle = await provider(accountId)
  try {
    const res = await handle.client.invoke(new Api.channels.GetAdminedPublicChannels({}))
    // Only channels the account created: a group it merely moderates is not "ours" to promote.
    const own = res.chats.filter((c): c is Api.Channel => c instanceof Api.Channel && !!c.creator && !!c.broadcast && !!c.username)
    for (const channel of own) await adoptChannel(accountId, channel)
    return own.length
  } finally {
    await handle.release()
  }
}

async function scanSome(provider: ClientProvider, deadline: number, errors: string[]) {
  const due = await q<{ id: ID }>(
    `select a.id from telegram_accounts a left join boost_owned_scans s on s.account_id = a.id
      where ${ELIGIBLE} and (s.checked_at is null or s.checked_at < now() - make_interval(days => $1))
      order by s.checked_at nulls first, random() limit $2`,
    [RESCAN_DAYS, SCANS_PER_RUN],
  )
  for (const { id } of due) {
    if (Date.now() > deadline - SCAN_TIMEOUT_MS) break
    try {
      const channels = await withTimeout(scanAccount(provider, id), SCAN_TIMEOUT_MS)
      await q(
        `insert into boost_owned_scans (account_id, checked_at, channels, error) values ($1, now(), $2, null)
         on conflict (account_id) do update set checked_at = now(), channels = excluded.channels, error = null`,
        [id, channels],
      )
    } catch (err) {
      // A failed account is retried in a day rather than on every cycle.
      await q(
        `insert into boost_owned_scans (account_id, checked_at, channels, error) values ($1, now() - make_interval(days => $2), 0, $3)
         on conflict (account_id) do update set checked_at = excluded.checked_at, error = excluded.error`,
        [id, RESCAN_DAYS - 1, errorText(err)],
      )
      if (floodWaitSeconds(err) !== null) break
      errors.push(`Взаимная раскачка: поиск каналов — ${errorText(err)}`)
    }
  }
}

/** Keeps every one of our channels at the target number of our subscribers, each joining at its own random moment. */
async function topUp(subscribers: number, spreadHours: number) {
  await q(
    `insert into boost_tasks (campaign_id, account_id, action, scheduled_at)
     select c.id, pick.id, 'subscribe', now() + interval '5 minutes' + random() * make_interval(hours => $2)
       from boost_campaigns c
       cross join lateral (
         select a.id from telegram_accounts a
          where ${ELIGIBLE} and a.id is distinct from c.owner_account_id
            and not exists (select 1 from boost_members m where m.campaign_id = c.id and m.account_id = a.id)
            and not exists (select 1 from boost_tasks t where t.campaign_id = c.id and t.account_id = a.id and t.action = 'subscribe' and t.status in ('scheduled', 'done', 'failed'))
          order by random()
          limit greatest(0, $1
            - (select count(*) from boost_members m where m.campaign_id = c.id)
            - (select count(*) from boost_tasks t where t.campaign_id = c.id and t.action = 'subscribe' and t.status = 'scheduled'))
       ) pick
      where c.auto and c.enabled
     on conflict do nothing`,
    [subscribers, spreadHours],
  )
}

export async function runMutualBoost(provider: ClientProvider, opts: { deadline: number }) {
  const errors: string[] = []
  const m = await q1<{ enabled: boolean; subscribers: number; spread_hours: number; topup_due: boolean }>(
    `select enabled, subscribers, spread_hours, (last_topup_at is null or last_topup_at < now() - make_interval(mins => $1)) as topup_due from boost_mutual where id = 1`,
    [TOPUP_EVERY_MINUTES],
  ).catch(() => null)
  if (!m?.enabled) return { errors }
  await scanSome(provider, opts.deadline, errors).catch((err) => errors.push(`Взаимная раскачка: ${errorText(err)}`))
  if (m.topup_due) {
    await q('update boost_mutual set last_topup_at = now() where id = 1')
    await topUp(m.subscribers, m.spread_hours).catch((err) => errors.push(`Взаимная раскачка: подписки — ${errorText(err)}`))
  }
  return { errors }
}
