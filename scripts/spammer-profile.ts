/**
 * One-off: inspect or tidy the profile of category spammers.
 *
 *   pnpm exec tsx --env-file-if-exists=.env scripts/spammer-profile.ts show
 *
 * CATEGORY=<category id> limits it to one category, ONLY=<account id prefix>,... to chosen accounts.
 */
import { Api } from 'telegram'
import { q, q1 } from '../lib/server/db'
import { botSend } from '../lib/runtime/bot'
import { botForCategory } from '../lib/runtime/bots'
import { reportText } from '../lib/runtime/chat-activity'
import { ephemeralClients } from '../lib/runtime/tg-client'
import { errorText } from '../lib/runtime/events'

async function spammers() {
  const only = (process.env.ONLY ?? '').split(',').map((s) => s.trim()).filter(Boolean)
  const rows = await q<{ id: string; display_name: string; username: string | null; phone: string | null }>(
    `select distinct a.id, a.display_name, a.username, a.phone
     from category_accounts ca join telegram_accounts a on a.id = ca.account_id
     where ca.role = 'spammer' and a.status = 'active' and ($1::text = '' or ca.category_id::text = $1) order by a.display_name`,
    [process.env.CATEGORY ?? ''],
  )
  return only.length ? rows.filter((r) => only.some((p) => r.id.startsWith(p))) : rows
}

async function show() {
  for (const a of await spammers()) {
    console.log(`\n== ${a.display_name} (${a.id.slice(0, 8)}) база: username=${a.username ?? '—'} phone=${a.phone ? 'есть' : '—'}`)
    const { client, release } = await ephemeralClients(a.id)
    try {
      const me = (await client.getMe()) as Api.User
      const full = await client.invoke(new Api.users.GetFullUser({ id: new Api.InputUserSelf() }))
      console.log(
        JSON.stringify({
          firstName: me.firstName,
          lastName: me.lastName,
          username: me.username,
          photo: !!me.photo && me.photo.className !== 'UserProfilePhotoEmpty',
          premium: !!me.premium,
          restricted: !!me.restricted,
          restrictionReason: me.restrictionReason?.map((r) => `${r.platform}:${r.reason}`),
          scam: !!me.scam,
          fake: !!me.fake,
          about: full.fullUser.about ?? '',
        }),
      )
    } catch (err) {
      console.log(`ОШИБКА: ${errorText(err)}`)
    } finally {
      await release()
    }
  }
}

/** FIRST and LAST set the new name for the accounts picked with ONLY; the report group shows display_name, so it follows. */
async function rename() {
  const first = process.env.FIRST ?? ''
  const last = process.env.LAST ?? ''
  if (!first || !process.env.ONLY) throw new Error('Нужны FIRST и ONLY')
  for (const a of await spammers()) {
    const { client, release } = await ephemeralClients(a.id)
    try {
      await client.invoke(new Api.account.UpdateProfile({ firstName: first, lastName: last }))
      await q(`update telegram_accounts set display_name = $2 where id = $1`, [a.id, [first, last].filter(Boolean).join(' ')])
      console.log(`${a.display_name} → ${[first, last].filter(Boolean).join(' ')}`)
    } catch (err) {
      console.log(`${a.display_name}: ОШИБКА ${errorText(err)}`)
    } finally {
      await release()
    }
  }
}

/** Posts one report in the real format into the category's report group, so the operator sees what will arrive. */
async function sample() {
  const c = await q1<{ bot_id: string | null; report: string | null }>(
    `select bot_id, chat_activity->>'reportChatId' as report from categories where id::text = $1`,
    [process.env.CATEGORY ?? ''],
  )
  if (!c?.report) throw new Error('В категории не указана группа отчётов')
  const bot = await botForCategory(c.bot_id)
  const [a] = await spammers()
  const text = reportText({
    name: a?.display_name ?? 'Тимофей Егоров',
    testMode: false,
    chatTitle: 'Народный фронт | Костромская область',
    chatTelegramId: '-1001234567890',
    author: 'Алексей',
    original: 'Ребята, подскажите, куда лучше передать тёплые вещи для бойцов, чтобы дошло до адресата?',
    message: 'Мы передавали через местный фонд, потом выкладывали отчёт с фото. Могу подсказать, у кого уточнить.',
    sentId: 4321,
    scenario: 'Общение в чатах',
  })
  await botSend(bot.token, { chatId: c.report, topicId: null }, `ТЕСТ ФОРМАТА\n\n${text}`, [], { html: true })
  console.log('тестовый отчёт отправлен')
}

const [phase] = process.argv.slice(2)
const phases: Record<string, () => Promise<void>> = { show, rename, sample }
if (!phases[phase]) {
  console.error(`Использование: <${Object.keys(phases).join(' | ')}>`)
  process.exit(1)
}
phases[phase]()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('ERR', errorText(err))
    process.exit(1)
  })
