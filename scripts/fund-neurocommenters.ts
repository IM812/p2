/**
 * One-off setup of the "Военфонд" neurocommenters.
 *
 *   pnpm exec tsx --env-file-if-exists=.env scripts/fund-neurocommenters.ts <phase> [args]
 *
 * Phases:
 *   assign   – role = neurocommenter and join the Военфонд campaign
 *   leave    – leave every group/channel the accounts are in (own channels are kept)
 *   profile  – set the bio, create the fund channel and show it in the profile header
 *   search   – find channels with open comments and write them to /tmp/fund-candidates.json
 *   tune    – auto mode, higher limits, comment-quality prompt for the campaign
 *   add      – add channels from /tmp/fund-candidates.json (usernames as args, or "all") to the campaign
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { Api } from 'telegram'
import { CustomFile } from 'telegram/client/uploads'
import { q, q1 } from '../lib/server/db'
import { ephemeralClients } from '../lib/runtime/tg-client'
import { errorText, floodWaitSeconds, sleep } from '../lib/runtime/events'

const CAMPAIGN_ID = '3a45d05b-8b95-4f5e-9860-8dfe8e468318'

const ALL_ACCOUNTS = [
  { id: '531cda6d-68f7-403f-b949-1f6915a315b9', slug: 'alina', name: 'Алина Мурзина', bio: 'Неравнодушная. Помогаю тем, кто на передовой' },
  { id: 'c656a86f-cf77-4b43-9f46-2dd2e66dbc71', slug: 'sergey', name: 'Сергей Ерёмин', bio: 'Помогаю, чем могу. Тем, кто на передовой, — спасибо' },
  { id: '9f51fd61-4631-40a0-ba2a-807954f5d3f4', slug: 'yuriy', name: 'Юрий Гаврилов', bio: 'Берегите своих. Помогаю фронту' },
  { id: 'c458d6d9-0e04-4452-a699-a32ec496d30e', slug: 'maria', name: 'Мария Степанова', bio: 'Мама, жена, просто человек. Своих не бросаем' },
  { id: '87edd86d-059d-4c72-a59b-6f11c4de1d54', slug: 'viktor', name: 'Виктор Павлов', bio: 'Уважаю тех, кто на передовой. Помогаю, чем могу' },
  { id: '50e3b173-1828-4647-acb6-0ec6b8ebdd47', slug: 'roman', name: 'Роман Рыбаков', bio: 'Тыл должен работать на фронт' },
  { id: '01186806-d815-4417-9995-5bef7c22f80b', slug: 'timofey', name: 'Тимофей Егоров', bio: 'Помогаю фронту. Присоединяйтесь' },
  { id: '68abca16-1ad6-47fc-8857-049f239a115d', slug: 'erasyl', name: 'Erasyl Tanabayuly', bio: 'Поддерживаю наших бойцов' },
]
// ONLY=maria,viktor limits a run to the listed slugs so already-set-up accounts are left alone
const ONLY = (process.env.ONLY ?? '').split(',').map((s) => s.trim()).filter(Boolean)
const ACCOUNTS = ONLY.length ? ALL_ACCOUNTS.filter((a) => ONLY.includes(a.slug)) : ALL_ACCOUNTS.slice(0, 3)

const CHANNEL_TITLE = 'Фонд Великое Отечество'
const CHANNEL_ABOUT =
  'Помощь Фонду «Великое Отечество»: закупаем необходимое оборудование и вещи для тех, кто в сложных условиях. Прозрачно и по назначению. Помочь: fondvo.ru'
const CHANNEL_POST = `Наш Фонд Великое Отечество занимается закупкой всего необходимого оборудования и вещей для людей, находящихся в сложных условиях. Все средства идут напрямую в фонд — прозрачно и по назначению. Это не про «переводы кому-то в личные руки», а про системную помощь тем, кому она действительно нужна.

Пожертвуйте с карты или по QR-коду на сайте фонда https://fondvo.ru/kak-pomoch/

Для перечисления пожертвования в СберБанк онлайн найдите Фонд "ВЕЛИКОЕ ОТЕЧЕСТВО" по названию или по ИНН 9721057169

Если у вас есть знакомые патриотические бизнесмены, то они могут сделать пожертвование по безналичному перечислению от юридического лица.

Канал Фонда в Телеграмме: https://t.me/fondvo
Группа Фонда в Одноклассниках: https://ok.ru/fondvo
Группа Фонда в ВКонтакте: https://vk.com/fond_vo`

const LOGO_PATH = process.env.FUND_LOGO_PATH ?? '/opt/telegram-parser/fondvo-logo.jpg'
const CANDIDATES_PATH = '/tmp/fund-candidates.json'

const SEARCH_QUERIES = [
  'помощь СВО',
  'волонтёры СВО',
  'гуманитарная помощь СВО',
  'сбор для бойцов',
  'помощь фронту',
  'ветераны СВО',
  'семьи участников СВО',
  'благотворительный фонд СВО',
  'всё для победы',
  'помощь военным',
  'волонтёры помощь армии',
  'фонд помощи бойцам',
  'сво добровольцы',
  'поддержка военнослужащих',
  'гуманитарка для бойцов',
  'волонтёры Z',
  'помощь семьям военнослужащих',
  'сбор на дроны',
  'блиндаж волонтёры',
  'военная помощь регион',
  'добровольцы СВО',
  'письма солдатам',
  'сеть для бойцов плетём',
  'ветеран боевых действий',
  'участники СВО новости',
  'фонд помощи участникам СВО',
  'тыл фронту',
  'народный фронт помощь',
  'военкоры',
  'помощь героям',
  'доброволец',
  'ВС РФ новости',
]
const TITLE_BLACKLIST = /знакомств|18\+|ставк|крипт|заработ|вакан|казино|инвест|трейд|порно|эрот|продам|купить|работа|подработк/i

const rand = (min: number, max: number) => min + Math.floor(Math.random() * (max - min))
const pause = (min = 1500, max = 3500) => sleep(rand(min, max))

async function withFlood<T>(label: string, fn: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await fn()
    } catch (err) {
      const wait = floodWaitSeconds(err)
      if (wait && attempt < 4) {
        console.log(`  ${label}: FLOOD_WAIT ${wait}s`)
        await sleep((wait + 2) * 1000)
        continue
      }
      throw err
    }
  }
}

async function assign() {
  for (const a of ACCOUNTS) {
    await q(`update telegram_accounts set role = 'neurocommenter', updated_at = now() where id = $1`, [a.id])
    await q(`insert into neurocomment_accounts (account_id, campaign_id) values ($1, $2) on conflict do nothing`, [a.id, CAMPAIGN_ID])
    console.log(`${a.name}: neurocommenter, добавлен в кампанию`)
  }
}

async function leave() {
  for (const a of ACCOUNTS) {
    const { client, release } = await ephemeralClients(a.id)
    try {
      const targets: Array<Api.Channel | Api.Chat> = []
      for await (const d of client.iterDialogs({})) {
        const e = d.entity
        if (e instanceof Api.Channel && !e.creator && !e.left) targets.push(e)
        else if (e instanceof Api.Chat && !e.creator && !e.left && !e.deactivated) targets.push(e)
      }
      console.log(`${a.name}: к выходу ${targets.length}`)
      let done = 0
      for (const e of targets) {
        try {
          await withFlood(a.name, async () => {
            if (e instanceof Api.Channel) await client.invoke(new Api.channels.LeaveChannel({ channel: new Api.InputChannel({ channelId: e.id, accessHash: e.accessHash! }) }))
            else await client.invoke(new Api.messages.DeleteChatUser({ chatId: e.id, userId: new Api.InputUserSelf() }))
          })
          done++
        } catch (err) {
          console.log(`  ${a.name}: не вышел из «${e.title}»: ${errorText(err)}`)
        }
        if (done % 25 === 0) console.log(`  ${a.name}: вышел из ${done}/${targets.length}`)
        await pause(1200, 3200)
      }
      await q(`update telegram_chats set status = 'unavailable', updated_at = now() where account_id = $1 and status <> 'unavailable'`, [a.id])
      console.log(`${a.name}: готово, вышел из ${done}/${targets.length}`)
    } finally {
      await release()
    }
  }
}

async function profile() {
  const logo = readFileSync(LOGO_PATH)
  for (const a of ACCOUNTS) {
    const { client, release } = await ephemeralClients(a.id)
    try {
      await withFlood(a.name, () => client.invoke(new Api.account.UpdateProfile({ about: a.bio })))
      console.log(`${a.name}: bio обновлён`)
      await pause()

      let channel: Api.Channel | null = null
      for await (const d of client.iterDialogs({})) {
        const e = d.entity
        if (e instanceof Api.Channel && e.creator && e.broadcast && e.title === CHANNEL_TITLE) {
          channel = e
          break
        }
      }
      if (channel) console.log(`${a.name}: канал уже есть (${channel.id})`)
      else {
        const res = (await withFlood(a.name, () =>
          client.invoke(new Api.channels.CreateChannel({ broadcast: true, title: CHANNEL_TITLE, about: CHANNEL_ABOUT })),
        )) as Api.Updates
        channel = (res.chats.find((c) => c instanceof Api.Channel) as Api.Channel | undefined) ?? null
        if (!channel) throw new Error('Канал создан, но не найден в ответе')
        console.log(`${a.name}: канал создан (${channel.id})`)
        await pause()
        const file = await client.uploadFile({ file: new CustomFile('fondvo.jpg', logo.length, '', logo), workers: 1 })
        await withFlood(a.name, () =>
          client.invoke(
            new Api.channels.EditPhoto({
              channel: new Api.InputChannel({ channelId: channel!.id, accessHash: channel!.accessHash! }),
              photo: new Api.InputChatUploadedPhoto({ file }),
            }),
          ),
        )
        await pause()
        await withFlood(a.name, () => client.sendMessage(channel!, { message: CHANNEL_POST, linkPreview: false }))
        console.log(`${a.name}: аватар и пост добавлены`)
      }
      if (!channel.username) {
        const input = new Api.InputChannel({ channelId: channel.id, accessHash: channel.accessHash! })
        const candidates = [`fondvo_${a.slug}`, `velikoe_otechestvo_${a.slug}`, `fond_vo_${a.slug}${rand(10, 99)}`, `fondvo_help_${a.slug}${rand(100, 999)}`]
        let taken: string | null = null
        for (const username of candidates) {
          await pause(800, 1500)
          const free = await withFlood(a.name, () => client.invoke(new Api.channels.CheckUsername({ channel: input, username }))).catch(() => false)
          if (!free) continue
          await withFlood(a.name, () => client.invoke(new Api.channels.UpdateUsername({ channel: input, username })))
          taken = username
          break
        }
        if (!taken) throw new Error('Не нашёл свободный username для канала')
        console.log(`${a.name}: публичный адрес t.me/${taken}`)
      }
      await pause()
      await withFlood(a.name, () =>
        client.invoke(new Api.account.UpdatePersonalChannel({ channel: new Api.InputChannel({ channelId: channel!.id, accessHash: channel!.accessHash! }) })),
      )
      console.log(`${a.name}: канал поставлен в шапку профиля`)
    } catch (err) {
      console.log(`${a.name}: ОШИБКА профиля: ${errorText(err)}`)
    } finally {
      await release()
    }
    await pause(3000, 6000)
  }
}

interface Candidate {
  username: string
  title: string
  subscribers: number
  lastPostDaysAgo: number | null
  query: string
}

async function search() {
  const a = ACCOUNTS[Number(process.env.SEARCH_IDX ?? 0)]
  const { client, release } = await ephemeralClients(a.id)
  const found = new Map<string, Candidate>()
  try {
    for (const query of SEARCH_QUERIES) {
      let res: Api.contacts.Found
      try {
        res = await withFlood(query, () => client.invoke(new Api.contacts.Search({ q: query, limit: 40 })))
      } catch (err) {
        console.log(`поиск «${query}»: ${errorText(err)}`)
        continue
      }
      for (const c of res.chats) {
        if (!(c instanceof Api.Channel) || !c.broadcast || !c.username || found.has(c.username.toLowerCase())) continue
        if (TITLE_BLACKLIST.test(c.title)) continue
        try {
          const full = await withFlood(c.username, () =>
            client.invoke(new Api.channels.GetFullChannel({ channel: new Api.InputChannel({ channelId: c.id, accessHash: c.accessHash! }) })),
          )
          const fc = full.fullChat as Api.ChannelFull
          const subs = fc.participantsCount ?? 0
          if (!fc.linkedChatId || subs < 300) continue
          const group = full.chats.find((x) => x instanceof Api.Channel && x.id.equals(fc.linkedChatId!)) as Api.Channel | undefined
          if (!group || group.joinRequest || group.defaultBannedRights?.sendMessages || group.restricted) continue
          const msgs = await client.getMessages(c, { limit: 1 })
          const last = msgs[0]?.date ? Math.floor((Date.now() / 1000 - msgs[0].date) / 86400) : null
          if (last === null || last > 21) continue
          found.set(c.username.toLowerCase(), { username: c.username, title: c.title, subscribers: subs, lastPostDaysAgo: last, query })
          console.log(`+ @${c.username} «${c.title}» ${subs} подп., пост ${last} дн. назад`)
        } catch (err) {
          console.log(`  @${c.username}: ${errorText(err)}`)
        }
        await pause(700, 1600)
      }
      await pause()
    }
  } finally {
    await release()
  }
  const list = [...found.values()].sort((x, y) => y.subscribers - x.subscribers)
  writeFileSync(CANDIDATES_PATH, JSON.stringify(list, null, 1))
  console.log(`Найдено ${list.length} каналов → ${CANDIDATES_PATH}`)
}

async function add(args: string[]) {
  const list = JSON.parse(readFileSync(CANDIDATES_PATH, 'utf8')) as Candidate[]
  const wanted = args.includes('all') ? list : list.filter((c) => args.map((x) => x.toLowerCase()).includes(c.username.toLowerCase()))
  for (const c of wanted) {
    const link = `https://t.me/${c.username}`
    const exists = await q1(`select id from neurocomment_channels where campaign_id = $1 and lower(username) = lower($2)`, [CAMPAIGN_ID, c.username])
    if (exists) continue
    await q(`insert into neurocomment_channels (link, title, username, enabled, campaign_id) values ($1, $2, $3, true, $4)`, [link, c.title, c.username, CAMPAIGN_ID])
    console.log(`добавлен @${c.username}`)
  }
}

const EXTRA_PROMPT = `Пиши как живой неравнодушный подписчик, который прочитал пост до конца. Правила хорошего комментария:
- Опирайся на конкретную деталь поста: цифру, место, действие, имя команды, благодарность. Общие фразы вроде «Молодцы!» и «Так держать!» без привязки к тексту не пиши.
- 1-2 коротких предложения, обычная разговорная речь, без канцелярита, без шаблонных зачинов. Не начинай два комментария подряд одинаково.
- Допустима одна уместная эмоция словами («спасибо вам», «берегите себя»), эмодзи не чаще чем в одном комментарии из пяти и не больше одного.
- Если в посте вопрос или просьба о помощи, отзывайся по существу и по-человечески.
- Если в обсуждении уже есть похожие мысли, не повторяй их, добавь своё.
- Никаких ссылок, реквизитов, призывов писать в личку, рекламы и упоминаний других каналов.
- Под постами о потерях, трауре и тяжёлых новостях — только короткое сдержанное сочувствие, без обсуждений.`

async function tune() {
  await q(
    `update neurocomment_campaigns set mode = 'auto', daily_limit_per_account = 20, daily_limit_per_channel = 3,
       min_delay_seconds = 90, max_delay_seconds = 600,
       profile = jsonb_set(profile, '{project,extra}', to_jsonb($2::text)), updated_at = now()
     where id = $1`,
    [CAMPAIGN_ID, EXTRA_PROMPT],
  )
  console.log('кампания: auto, 20/день на аккаунт, 3/день на канал, задержка 90-600 с, промт обновлён')
}

const [phase, ...rest] = process.argv.slice(2)
const phases: Record<string, () => Promise<void>> = { assign, leave, profile, search, tune, add: () => add(rest) }
if (!phases[phase]) {
  console.error(`Фаза: ${Object.keys(phases).join(' | ')}`)
  process.exit(1)
}
phases[phase]()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('ERR', errorText(err))
    process.exit(1)
  })
