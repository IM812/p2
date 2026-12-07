/**
 * One-off: put the Военфонд neurocommenters into the live-feed group.
 *
 *   pnpm exec tsx --env-file-if-exists=.env scripts/join-feed-group.ts <phase> <chat_id>
 *
 * Phases:
 *   check – is the report bot in the group, and can it hand out an invite link
 *   join  – accounts join through the bot's invite link
 *   hello – every account posts one line into the group
 */
import { Api } from 'telegram'
import { q, q1 } from '../lib/server/db'
import { botCall } from '../lib/runtime/bot'
import { botForCategory } from '../lib/runtime/bots'
import { ephemeralClients } from '../lib/runtime/tg-client'
import { errorText, floodWaitSeconds, sleep } from '../lib/runtime/events'

const CAMPAIGN_ID = '3a45d05b-8b95-4f5e-9860-8dfe8e468318'

async function reportBot() {
  if (process.env.BOT_ID) return botForCategory(process.env.BOT_ID)
  if (process.env.WHO === 'spammers') {
    // The spammer reports go through the category's own bot, which is the one sitting in the group.
    const c = await q1<{ bot_id: string | null }>(`select bot_id from categories where id::text = $1`, [process.env.CATEGORY ?? ''])
    return botForCategory(c?.bot_id ?? null)
  }
  const s = await q1<{ bot: string | null }>(`select data->>'reportBotId' as bot from app_settings where id = 1`)
  return botForCategory(s?.bot ?? null)
}

// Every neurocommenter, whichever campaign it works for; WHO=spammers takes the category spammers instead
// (CATEGORY=<category id> narrows them to one category). ONLY=<account id prefix>,... limits a run to new accounts.
async function campaignAccounts() {
  const only = (process.env.ONLY ?? '').split(',').map((s) => s.trim()).filter(Boolean)
  if (process.env.WHO === 'ids') {
    // Exactly the accounts named in ONLY, whatever their role (used to take wrongly added ones back out).
    return q<{ id: string; name: string; username: string | null }>(
      `select a.id, a.display_name as name, a.username from telegram_accounts a
       where exists (select 1 from unnest($1::text[]) p where a.id::text like p || '%') order by a.display_name`,
      [only],
    )
  }
  const rows =
    process.env.WHO === 'report'
      ? // Accounts hand-added to a category report (category_report_accounts), CATEGORY=<category id>.
        await q<{ id: string; name: string; username: string | null }>(
          `select distinct a.id, a.display_name as name, a.username
           from category_report_accounts r join telegram_accounts a on a.id = r.account_id
           where a.status = 'active' and r.category_id::text = $1 order by a.display_name`,
          [process.env.CATEGORY ?? ''],
        )
      : process.env.WHO === 'spammers'
      ? await q<{ id: string; name: string; username: string | null }>(
          `select distinct a.id, a.display_name as name, a.username
           from category_accounts ca join telegram_accounts a on a.id = ca.account_id
           where ca.role = 'spammer' and a.status = 'active' and ($1::text = '' or ca.category_id::text = $1) order by a.display_name`,
          [process.env.CATEGORY ?? ''],
        )
      : await q<{ id: string; name: string; username: string | null }>(
          `select distinct a.id, a.display_name as name, a.username
           from neurocomment_accounts na join telegram_accounts a on a.id = na.account_id
           where a.status = 'active' order by a.display_name`,
        )
  return only.length ? rows.filter((r) => only.some((p) => r.id.startsWith(p))) : rows
}

async function inviteLink(chatId: string) {
  const bot = await reportBot()
  // exportChatInviteLink would revoke the link the owner already shares, so the current one is reused.
  const chat = await botCall<{ invite_link?: string }>(bot.token, 'getChat', { chat_id: chatId })
  return chat.invite_link ?? (await botCall<string>(bot.token, 'exportChatInviteLink', { chat_id: chatId }))
}

async function check(chatId: string) {
  const bot = await reportBot()
  console.log(`бот: @${bot.username}`)
  const chat = await botCall<{ id: number; title?: string; type: string }>(bot.token, 'getChat', { chat_id: chatId }).catch((e) => ({ error: errorText(e) }))
  console.log('getChat:', JSON.stringify(chat))
  const me = await botCall<{ id: number }>(bot.token, 'getMe', {})
  const member = await botCall<{ status: string; can_invite_users?: boolean }>(bot.token, 'getChatMember', { chat_id: chatId, user_id: me.id }).catch((e) => ({ error: errorText(e) }))
  console.log('getChatMember:', JSON.stringify(member))
}

async function join(chatId: string) {
  const link = await inviteLink(chatId)
  const hash = link.split('/').pop()!.replace(/^\+/, '')
  console.log('ссылка-приглашение получена')
  for (const a of await campaignAccounts()) {
    const { client, release } = await ephemeralClients(a.id)
    try {
      for (let attempt = 0; ; attempt++) {
        try {
          await client.invoke(new Api.messages.ImportChatInvite({ hash }))
          console.log(`${a.name}: вошёл в группу`)
          break
        } catch (err) {
          const msg = errorText(err)
          if (/USER_ALREADY_PARTICIPANT/.test(msg)) {
            console.log(`${a.name}: уже в группе`)
            break
          }
          const wait = floodWaitSeconds(err)
          if (wait && attempt < 3) {
            await sleep((wait + 2) * 1000)
            continue
          }
          console.log(`${a.name}: ОШИБКА входа: ${msg}`)
          break
        }
      }
    } finally {
      await release()
    }
    await sleep(2500 + Math.floor(Math.random() * 2500))
  }
}

async function hello(chatId: string) {
  for (const a of await campaignAccounts()) {
    const { client, release } = await ephemeralClients(a.id)
    try {
      const dialogs = await client.getDialogs({ limit: 200 })
      const target = dialogs.find((d) => String(d.id).replace(/^-100/, '-').replace(/^-/, '') === chatId.replace(/^-100/, '').replace(/^-/, ''))
      if (!target?.entity) {
        console.log(`${a.name}: группа не найдена среди диалогов`)
        continue
      }
      const message = process.env.WHO === 'spammers' ? 'На связи.' : 'На связи. Сюда буду писать, что и куда прокомментировал(а).'
      await client.sendMessage(target.entity, { message, linkPreview: false })
      console.log(`${a.name}: написал(а) в группу`)
    } catch (err) {
      console.log(`${a.name}: ОШИБКА: ${errorText(err)}`)
    } finally {
      await release()
    }
    await sleep(3000 + Math.floor(Math.random() * 3000))
  }
}

async function leave(chatId: string) {
  for (const a of await campaignAccounts()) {
    const { client, release } = await ephemeralClients(a.id)
    try {
      const dialogs = await client.getDialogs({ limit: 200 })
      const target = dialogs.find((d) => String(d.id).replace(/^-100/, '-').replace(/^-/, '') === chatId.replace(/^-100/, '').replace(/^-/, ''))
      if (!target?.entity) {
        console.log(`${a.name}: в группе не состоит`)
        continue
      }
      await client.invoke(new Api.channels.LeaveChannel({ channel: target.entity as Api.Channel }))
      console.log(`${a.name}: вышел(а) из группы`)
    } catch (err) {
      console.log(`${a.name}: ОШИБКА: ${errorText(err)}`)
    } finally {
      await release()
    }
    await sleep(2500 + Math.floor(Math.random() * 2500))
  }
}

async function members(chatId: string) {
  const bot = await reportBot()
  for (const a of await campaignAccounts()) {
    const row = await q1<{ telegram_id: string | null }>(`select telegram_id from telegram_accounts where id = $1`, [a.id])
    const m = await botCall<{ status: string }>(bot.token, 'getChatMember', { chat_id: chatId, user_id: row?.telegram_id }).catch((e) => ({ status: `ошибка: ${errorText(e)}` }))
    console.log(`${a.name}: ${m.status}`)
  }
}

// A removed account shows up as "kicked" and cannot re-enter by link until it is unbanned.
async function unban(chatId: string) {
  const bot = await reportBot()
  for (const a of await campaignAccounts()) {
    const row = await q1<{ telegram_id: string | null }>(`select telegram_id from telegram_accounts where id = $1`, [a.id])
    const r = await botCall<boolean>(bot.token, 'unbanChatMember', { chat_id: chatId, user_id: row?.telegram_id, only_if_banned: true }).then(() => 'разбанен').catch((e) => `ошибка: ${errorText(e)}`)
    console.log(`${a.name}: ${r}`)
  }
}

const [phase, chatId] = process.argv.slice(2)
const phases: Record<string, (id: string) => Promise<void>> = { check, join, hello, leave, members, unban }
if (!phases[phase] || !chatId) {
  console.error(`Использование: <${Object.keys(phases).join(' | ')}> <chat_id>`)
  process.exit(1)
}
phases[phase](chatId)
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('ERR', errorText(err))
    process.exit(1)
  })
