/**
 * Finds live Telegram channels for the Военфонд neurocommenting campaigns and live group chats for the
 * «воен фонд» spammers, then adds them through the regular paths (campaign channels, category catalog).
 *
 *   pnpm exec tsx --env-file-if-exists=.env scripts/find-fund-targets.ts search          – look up and score, save to OUT_DIR
 *   pnpm exec tsx --env-file-if-exists=.env scripts/find-fund-targets.ts add-channels 200 – spread the best N channels over the campaigns
 *   pnpm exec tsx --env-file-if-exists=.env scripts/find-fund-targets.ts add-chats 200    – put the best N chats in the catalog for the spammers
 *
 * Searching uses the campaign neurocommenters, never the spammers, so search limits cannot slow down replies.
 * Joining is left to the worker: campaign channels are joined by the commenting loop, catalog chats by the
 * catalog reconcile with its usual spacing between joins.
 */
import fs from 'node:fs'
import { Api, type TelegramClient } from 'telegram'
import { q } from '../lib/server/db'
import { ephemeralClients } from '../lib/runtime/tg-client'
import { errorText, floodWaitSeconds, sleep } from '../lib/runtime/events'

const CATEGORY_ID = 'c25cd594-02cb-43ab-8346-bd648effb625'
const CAMPAIGN_PREFIX = 'Военфонд'
const OUT_DIR = process.env.OUT_DIR ?? '/tmp'
const CHANNELS_FILE = `${OUT_DIR}/fund-channels.json`
const CHATS_FILE = `${OUT_DIR}/fund-chats.json`
const SEEN_FILE = `${OUT_DIR}/fund-seen.json`
const SPAMMERS_PER_CHAT = Number(process.env.SPAMMERS_PER_CHAT ?? 2)

// Off-topic finds that slipped in: refugee help for Ukraine and currency exchange chats.
const BLOCKED_USERNAMES = new Set(['zh_helps_uarefugee', 'rostovexch'])
const BLOCKED_TITLE = /беженц|обменник|обмен\s+(валют|крипт|usdt)|exchange|refugee/i
const allowed = (c: { username: string; title: string }) => !BLOCKED_USERNAMES.has(c.username.toLowerCase()) && !BLOCKED_TITLE.test(c.title)

const HOUR = 3600
const DAY = 24 * HOUR

const CHANNEL_QUERIES = [
  'помощь фронту', 'помощь СВО', 'волонтеры СВО', 'гуманитарная помощь бойцам', 'сбор для военных', 'ветераны СВО',
  'помощь участникам СВО', 'семьи военнослужащих', 'помощь мобилизованным', 'плетем сети', 'окопные свечи', 'гуманитарка для фронта',
  'военкор', 'военные новости', 'СВО новости', 'фронтовые сводки', 'сводки с фронта', 'Донбасс', 'Новороссия', 'Z',
  'спецоперация', 'Россия армия', 'армия России', 'наши бойцы', 'русская армия', 'герои СВО', 'своих не бросаем',
  'помощь Донбассу', 'гуманитарный конвой', 'дроны для фронта', 'FPV для фронта', 'тактическая медицина', 'военная медицина',
  'добровольцы', 'добровольческий батальон', 'казаки', 'ВДВ', 'морская пехота', 'спецназ', 'Росгвардия', 'военный блог',
  'военные пенсионеры', 'ветераны боевых действий', 'контракт СВО', 'служба по контракту', 'жены военных', 'матери солдат',
  'Белгород новости', 'Курск новости', 'Херсон новости', 'Запорожье новости', 'ЛНР новости', 'ДНР новости', 'Мариуполь',
  'Брянск новости', 'Донецк новости', 'Луганск новости', 'Горловка', 'Крым новости', 'Севастополь новости', 'Ростов новости',
  'военная аналитика', 'фронт сегодня', 'передовая', 'штурмовики', 'артиллерия', 'операторы БПЛА', 'военная техника',
  'помощь госпиталям', 'реабилитация ветеранов', 'семьи погибших', 'поддержка семей бойцов', 'патриотическое воспитание',
]

const CHAT_QUERIES = [
  'чат СВО', 'чат участников СВО', 'СВО чат', 'чат военных', 'военный чат', 'армейский чат', 'чат мобилизованных',
  'мобилизованные', 'жены мобилизованных', 'жены военнослужащих', 'жены СВО', 'семьи мобилизованных', 'семьи участников СВО',
  'матери военнослужащих', 'ветераны боевых действий', 'чат ветеранов', 'ветераны СВО чат', 'чат добровольцев', 'добровольцы чат',
  'чат волонтеров', 'волонтеры фронта', 'помощь фронту чат', 'гуманитарка чат', 'плетем сети чат', 'чат контрактников',
  'контрактники', 'контракт СВО чат', 'резервисты', 'БАРС', 'чат десантников', 'ВДВ чат', 'морпехи чат', 'спецназ чат',
  'казаки чат', 'военкоры чат', 'Донбасс чат', 'ЛНР чат', 'ДНР чат', 'Херсон чат', 'Запорожье чат', 'Белгород чат',
  'Курск чат', 'Мариуполь чат', 'Новороссия чат', 'Z чат', 'чат патриотов', 'патриоты России чат', 'военные пенсионеры чат',
  'выплаты участникам СВО', 'льготы участникам СВО', 'юристы СВО', 'ранение СВО', 'военная ипотека', 'чат призывников',
  'Брянск чат', 'Донецк чат', 'Луганск чат', 'Горловка чат', 'Крым чат', 'Севастополь чат', 'Ростов чат', 'Шебекино',
  'Курская область чат', 'Белгородская область чат', 'гуманитарная помощь чат', 'волонтеры чат',
  'жены участников СВО чат', 'родные военных', 'ждём своих', 'поиск пропавших бойцов', 'госпиталь чат', 'ветераны чат',
]

const MESSAGE_QUERIES = [
  'участник СВО', 'выплаты СВО', 'мобилизованный муж', 'муж на СВО', 'сын на СВО', 'контракт с минобороны', 'военкомат',
  'гуманитарка для бойцов', 'отправили на фронт', 'наши парни на передке', 'ранен на СВО', 'отпуск с СВО', 'ветеран СВО',
  'удостоверение ветерана боевых действий', 'помогите бойцам', 'сбор для бойцов', 'маскировочные сети', 'окопные свечи',
  'наш батальон', 'родственники военнослужащих', 'пункт отбора на контракт', 'единовременная выплата', 'статус ветерана',
]
const MAX_INSPECT = Number(process.env.MAX_INSPECT ?? 220)

type ChannelCandidate = { username: string; title: string; members: number; posts7d: number; avgReplies: number; score: number }
type ChatCandidate = { username: string; title: string; members: number; msgs24h: number; senders24h: number; score: number; via: string }

async function guarded<T>(fn: () => Promise<T>): Promise<T | null> {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      return await fn()
    } catch (err) {
      const wait = floodWaitSeconds(err)
      if (wait && wait <= 300) {
        console.log(`  flood wait ${wait}s`)
        await sleep((wait + 2) * 1000)
        continue
      }
      if (wait) throw Object.assign(new Error(`FLOOD_WAIT ${wait}s`), { flood: wait })
      console.log(`  skip: ${errorText(err)}`)
      return null
    }
  }
  return null
}

const usernameOf = (c: Api.Channel) => c.username ?? c.usernames?.find((u) => u.active)?.username ?? null
const cleanLink = (link: string) => link.replace(/^https?:\/\/t\.me\//i, '').replace(/^@/, '').split(/[/?]/)[0].toLowerCase()

async function searchAccounts() {
  return q<{ id: string; name: string }>(
    `select distinct on (a.id) a.id, a.display_name as name
     from neurocomment_accounts na
     join neurocomment_campaigns c on c.id = na.campaign_id
     join telegram_accounts a on a.id = na.account_id
     where c.name like $1 || '%' and a.status = 'active' and a.session_encrypted is not null
       and not exists (select 1 from category_accounts ca where ca.account_id = a.id and ca.role = 'spammer')`,
    [CAMPAIGN_PREFIX],
  )
}

async function knownChannels() {
  const rows = await q<{ link: string; username: string | null }>(
    `select ch.link, ch.username from neurocomment_channels ch join neurocomment_campaigns c on c.id = ch.campaign_id where c.name like $1 || '%'`,
    [CAMPAIGN_PREFIX],
  )
  return new Set(rows.flatMap((r) => [cleanLink(r.link), r.username?.toLowerCase()].filter((x): x is string => !!x)))
}

/** Chats any spammer is already in, plus catalog entries for the category, so nothing is joined twice. */
async function knownChats() {
  const rows = await q<{ u: string }>(
    `select lower(ch.username) as u from telegram_chats ch
     join category_accounts ca on ca.account_id = ch.account_id and ca.role = 'spammer' and ca.category_id = $1
     where ch.username is not null and ch.status = 'active'
     union
     select substr(cc.link_key, 3) from catalog_chats cc where cc.link_key like 'u:%'
       and (cc.category_id = $1 or exists (select 1 from category_catalog_chats ccc where ccc.catalog_chat_id = cc.id and ccc.category_id = $1))`,
    [CATEGORY_ID],
  )
  return new Set(rows.map((r) => r.u))
}

async function recentMessages(client: TelegramClient, peer: Api.Channel, limit: number) {
  const history = await guarded(() =>
    client.invoke(new Api.messages.GetHistory({ peer, limit, offsetId: 0, offsetDate: 0, addOffset: 0, maxId: 0, minId: 0, hash: 0 as never })),
  )
  await sleep(1100)
  if (!history || !('messages' in history)) return []
  return history.messages.filter((m): m is Api.Message => m instanceof Api.Message)
}

/** A group is useful to spammers when anyone can join and write and people actually talk there. */
async function inspectChat(client: TelegramClient, chat: Api.Channel, via: string): Promise<ChatCandidate | null> {
  const username = usernameOf(chat)
  if (!username || !chat.megagroup || chat.joinRequest || chat.defaultBannedRights?.sendMessages) return null
  const members = chat.participantsCount ?? 0
  if (members && members < 200) return null
  const now = Math.floor(Date.now() / 1000)
  const msgs = (await recentMessages(client, chat, 100)).filter((m) => now - m.date <= DAY && !m.out)
  const senders = new Set(msgs.map((m) => (m.fromId && 'userId' in m.fromId ? String(m.fromId.userId) : null)).filter(Boolean))
  if (msgs.length < 15 || senders.size < 5) {
    console.log(`  - @${username}: тихо (${msgs.length} сообщ., ${senders.size} авторов за сутки)`)
    return null
  }
  const score = Math.round(Math.min(msgs.length, 100) + senders.size * 3 + Math.log10(Math.max(members, 10)) * 5)
  console.log(`  + чат @${username} (${members}) за сутки: ${msgs.length} сообщ., ${senders.size} авторов`)
  return { username, title: chat.title, members, msgs24h: msgs.length, senders24h: senders.size, score, via }
}

/** A channel suits neurocommenting when comments are open to anyone and it posts often. */
async function inspectChannel(client: TelegramClient, chat: Api.Channel): Promise<{ channel: ChannelCandidate | null; discussion: Api.Channel | null }> {
  const username = usernameOf(chat)!
  if (chat.joinRequest) return { channel: null, discussion: null }
  const full = await guarded(() => client.invoke(new Api.channels.GetFullChannel({ channel: chat })))
  await sleep(1100)
  if (!full || !(full.fullChat instanceof Api.ChannelFull) || !full.fullChat.linkedChatId) {
    console.log(`  - @${username}: комментарии закрыты`)
    return { channel: null, discussion: null }
  }
  const linkedId = String(full.fullChat.linkedChatId)
  const linked = full.chats.find((c): c is Api.Channel => c instanceof Api.Channel && String(c.id) === linkedId) ?? null
  if (linked?.joinRequest || linked?.defaultBannedRights?.sendMessages) {
    console.log(`  - @${username}: комментарии по заявке или запрещены`)
    return { channel: null, discussion: null }
  }
  const now = Math.floor(Date.now() / 1000)
  const recent = (await recentMessages(client, chat, 40)).filter((m) => now - m.date <= 7 * DAY && !!m.message && m.message.length > 40)
  if (recent.length < 3) {
    console.log(`  - @${username}: мало свежих постов (${recent.length})`)
    return { channel: null, discussion: linked }
  }
  const avgReplies = recent.reduce((s, m) => s + (m.replies?.replies ?? 0), 0) / recent.length
  if (avgReplies < 1) {
    console.log(`  - @${username}: под постами не комментируют (${avgReplies.toFixed(1)})`)
    return { channel: null, discussion: linked }
  }
  const members = chat.participantsCount ?? full.fullChat.participantsCount ?? 0
  const score = Math.round(Math.min(recent.length, 30) * 2 + Math.min(avgReplies, 60) * 3 + Math.log10(Math.max(members, 10)) * 5)
  console.log(`  + канал @${username} (${members}) постов за 7д: ${recent.length}, комментариев/пост: ${avgReplies.toFixed(1)}`)
  return { channel: { username, title: chat.title, members, posts7d: recent.length, avgReplies: Math.round(avgReplies * 10) / 10, score }, discussion: linked }
}

async function search() {
  const accounts = await searchAccounts()
  if (!accounts.length) throw new Error('Нет активных нейрокомментаторов Военфонда для поиска')
  const skipChannels = await knownChannels()
  const skipChats = await knownChats()
  const seenChannels = new Set<string>()
  const seenChats = new Set<string>()
  // Earlier runs are kept: their finds stay in the result and nothing they already looked at is inspected again.
  const readJson = <T>(file: string, empty: T): T => (fs.existsSync(file) ? (JSON.parse(fs.readFileSync(file, 'utf8')) as T) : empty)
  const channels = readJson<ChannelCandidate[]>(CHANNELS_FILE, []).filter((c) => !skipChannels.has(c.username.toLowerCase()))
  const chats = readJson<ChatCandidate[]>(CHATS_FILE, []).filter((c) => !skipChats.has(c.username.toLowerCase()))
  const seen = readJson<{ channels: string[]; chats: string[] }>(SEEN_FILE, { channels: [], chats: [] })
  for (const u of [...seen.channels, ...channels.map((c) => c.username.toLowerCase())]) seenChannels.add(u)
  for (const u of [...seen.chats, ...chats.map((c) => c.username.toLowerCase())]) seenChats.add(u)
  const save = () => {
    fs.writeFileSync(CHANNELS_FILE, JSON.stringify(channels.sort((a, b) => b.score - a.score), null, 1))
    fs.writeFileSync(CHATS_FILE, JSON.stringify(chats.sort((a, b) => b.score - a.score), null, 1))
    fs.writeFileSync(SEEN_FILE, JSON.stringify({ channels: [...seenChannels], chats: [...seenChats] }))
  }
  console.log(
    `аккаунты для поиска: ${accounts.map((a) => a.name).join(', ')}; в кампаниях каналов ${skipChannels.size}, у чаттеров чатов ${skipChats.size}; ` +
      `с прошлых запусков: каналов ${channels.length}, чатов ${chats.length}, просмотрено ${seenChannels.size + seenChats.size}`,
  )

  const seeds = [...skipChannels, ...channels.map((c) => c.username.toLowerCase())]
  const slice = <T>(list: T[], i: number) => list.filter((_, k) => k % accounts.length === i)

  for (const [i, account] of accounts.entries()) {
    console.log(`\n=== ${account.name}`)
    let session: Awaited<ReturnType<typeof ephemeralClients>> | null = null
    // The database pool is shared with the worker and sometimes times out; a short pause usually clears it.
    for (let attempt = 1; !session && attempt <= 3; attempt++) {
      try {
        session = await ephemeralClients(account.id)
      } catch (err) {
        console.log(`  не подключился (попытка ${attempt}): ${errorText(err)}`)
        await sleep(15_000)
      }
    }
    if (!session) continue
    const { client, release } = session
    const pending: Api.Channel[] = []
    const queue = (chat: Api.TypeChat) => {
      if (!(chat instanceof Api.Channel)) return
      const u = usernameOf(chat)?.toLowerCase()
      if (!u) return
      if (chat.broadcast) {
        if (skipChannels.has(u) || seenChannels.has(u) || (chat.participantsCount ?? 1000) < 500) return
        seenChannels.add(u)
      } else if (chat.megagroup) {
        if (skipChats.has(u) || seenChats.has(u)) return
        seenChats.add(u)
      } else return
      pending.push(chat)
    }
    const recommendations = async (channel: Api.Channel) => {
      const res = await guarded(() => client.invoke(new Api.channels.GetChannelRecommendations({ channel })))
      for (const chat of res?.chats ?? []) queue(chat)
      await sleep(2000)
    }
    const takeDiscussion = async (discussion: Api.Channel | null, owner: string) => {
      const du = discussion && usernameOf(discussion)?.toLowerCase()
      if (!discussion || !du || skipChats.has(du) || seenChats.has(du)) return
      seenChats.add(du)
      const c = await inspectChat(client, discussion, `обсуждение @${owner}`)
      if (c) chats.push(c)
    }
    try {
      for (const query of [...slice(CHANNEL_QUERIES, i), ...slice(CHAT_QUERIES, i)]) {
        const res = await guarded(() => client.invoke(new Api.contacts.Search({ q: query, limit: 100 })))
        for (const chat of res?.chats ?? []) queue(chat)
        console.log(`«${query}» → в очереди ${pending.length}`)
        await sleep(2500)
      }
      // People talking about the topic right now point straight at live groups.
      for (const query of slice(MESSAGE_QUERIES, i)) {
        const res = await guarded(() =>
          client.invoke(
            new Api.messages.SearchGlobal({ q: query, filter: new Api.InputMessagesFilterEmpty(), offsetRate: 0, offsetPeer: new Api.InputPeerEmpty(), offsetId: 0, limit: 100 }),
          ),
        )
        if (res && 'chats' in res) for (const chat of res.chats) queue(chat)
        console.log(`сообщения «${query}» → в очереди ${pending.length}`)
        await sleep(3000)
      }
      for (const username of slice(seeds, i)) {
        const entity = await guarded(() => client.getEntity(username))
        await sleep(1000)
        if (!(entity instanceof Api.Channel)) continue
        await recommendations(entity)
        if (!skipChannels.has(username)) continue
        const full = await guarded(() => client.invoke(new Api.channels.GetFullChannel({ channel: entity })))
        await sleep(1100)
        const linkedId = full?.fullChat instanceof Api.ChannelFull ? String(full.fullChat.linkedChatId ?? '') : ''
        const linked = linkedId ? (full!.chats.find((c): c is Api.Channel => c instanceof Api.Channel && String(c.id) === linkedId) ?? null) : null
        await takeDiscussion(linked, username)
        console.log(`от @${username} → в очереди ${pending.length}, найдено каналов ${channels.length}, чатов ${chats.length}`)
      }
      // Recommendations of every good find are queued too, so the search widens around what works.
      for (let k = 0; k < pending.length && k < MAX_INSPECT; k++) {
        const chat = pending[k]
        if (chat.broadcast) {
          const { channel, discussion } = await inspectChannel(client, chat)
          if (channel) {
            channels.push(channel)
            await recommendations(chat)
          }
          await takeDiscussion(discussion, usernameOf(chat)!)
        } else {
          const c = await inspectChat(client, chat, 'поиск')
          if (c) chats.push(c)
        }
        save()
      }
      if (pending.length > MAX_INSPECT) console.log(`  не проверено (лимит на аккаунт): ${pending.length - MAX_INSPECT}`)
    } catch (err) {
      console.log(`  остановлен: ${errorText(err)}`)
    } finally {
      await release()
    }
    save()
    console.log(`итого: каналов ${channels.length}, чатов ${chats.length}`)
  }
  save()
  console.log(`\nГОТОВО: каналов ${channels.length} → ${CHANNELS_FILE}, чатов ${chats.length} → ${CHATS_FILE}`)
}

async function addChannels(limit: number) {
  const list = (JSON.parse(fs.readFileSync(CHANNELS_FILE, 'utf8')) as ChannelCandidate[]).filter(allowed).slice(0, limit)
  const campaigns = await q<{ id: string; name: string; n: number }>(
    `select c.id, c.name, count(ch.id)::int as n from neurocomment_campaigns c left join neurocomment_channels ch on ch.campaign_id = c.id
     where c.name like $1 || '%' and c.enabled group by c.id, c.name order by n, c.name`,
    [CAMPAIGN_PREFIX],
  )
  if (!campaigns.length) throw new Error('Нет включённых кампаний Военфонда')
  const known = await knownChannels()
  let added = 0
  for (const c of list) {
    if (known.has(c.username.toLowerCase())) continue
    // The campaign with the fewest channels gets the next one, so the three end up even.
    campaigns.sort((a, b) => a.n - b.n)
    const target = campaigns[0]
    const row = await q(
      `insert into neurocomment_channels (campaign_id, link, title, username) values ($1, $2, $3, $4) on conflict (campaign_id, link) do nothing returning id`,
      [target.id, `https://t.me/${c.username}`, c.title, c.username],
    )
    if (row.length) {
      target.n++
      added++
      known.add(c.username.toLowerCase())
    }
  }
  console.log(`каналов добавлено: ${added}`)
  for (const c of campaigns) console.log(`  ${c.name}: ${c.n}`)
}

/**
 * Live chats the category already reads through other accounts but no spammer is in. Leads from them fail with
 * «Ни один чаттер категории не состоит в чате», so they go first; chats that already produced leads get every spammer.
 */
async function liveCategoryChats() {
  return q<{ username: string; title: string; leads: number }>(
    `select max(ch.username) as username, max(ch.title) as title,
       (select count(*)::int from applications ap join telegram_chats c2 on c2.id = ap.chat_id
        where c2.telegram_id = ch.telegram_id and ap.category_id = $1 and ap.created_at > now() - interval '14 days') as leads
     from telegram_chats ch
     where ch.category_id = $1 and ch.status = 'active' and ch.username is not null and ch.last_activity_at > now() - interval '3 days'
       and not exists (
         select 1 from telegram_chats s join category_accounts ca on ca.account_id = s.account_id and ca.role = 'spammer' and ca.category_id = $1
         where s.telegram_id = ch.telegram_id and s.status = 'active')
     group by ch.telegram_id order by leads desc`,
    [CATEGORY_ID],
  )
}

async function addChats(limit: number) {
  const found = (JSON.parse(fs.readFileSync(CHATS_FILE, 'utf8')) as ChatCandidate[]).filter(allowed).map((c) => ({ username: c.username, title: c.title, leads: 0 }))
  const live = await liveCategoryChats()
  const spammers = await q<{ id: string; name: string }>(
    `select a.id, a.display_name as name from category_accounts ca join telegram_accounts a on a.id = ca.account_id
     where ca.category_id = $1 and ca.role = 'spammer' and a.status = 'active' order by a.display_name`,
    [CATEGORY_ID],
  )
  if (!spammers.length) throw new Error('В категории нет активных чаттеров')
  const perChat = Math.min(SPAMMERS_PER_CHAT, spammers.length)
  const known = await knownChats()
  const liveKeys = new Set(live.map((c) => c.username.toLowerCase()))
  const list = [...live, ...found.filter((c) => !liveKeys.has(c.username.toLowerCase()))].slice(0, limit)
  const load = new Map(spammers.map((s) => [s.id, 0]))
  let added = 0
  for (const c of list) {
    const key = c.username.toLowerCase()
    if (known.has(key) && !liveKeys.has(key)) continue
    const row = await q<{ id: string }>(
      `insert into catalog_chats (link, link_key, username, title, category_id) values ($1, $2, $3, $4, $5)
       on conflict (link_key) do update set category_id = coalesce(catalog_chats.category_id, excluded.category_id), updated_at = now()
       returning id`,
      [`https://t.me/${c.username}`, `u:${key}`, c.username, c.title, CATEGORY_ID],
    )
    const chosen = c.leads > 0 ? spammers : [...spammers].sort((a, b) => load.get(a.id)! - load.get(b.id)!).slice(0, perChat)
    await q(`insert into catalog_assignments (catalog_chat_id, account_id) select $1, unnest($2::uuid[]) on conflict do nothing`, [
      row[0].id,
      chosen.map((s) => s.id),
    ])
    for (const s of chosen) load.set(s.id, load.get(s.id)! + 1)
    known.add(key)
    added++
  }
  await q(`update telegram_accounts set chats_checked_at = null where id = any($1::uuid[])`, [spammers.map((s) => s.id)])
  console.log(`чатов в каталог добавлено: ${added} (из них уже читаемых категорией без чаттеров: ${Math.min(live.length, added)}), по ${perChat} чаттера на чат`)
  for (const s of spammers) console.log(`  ${s.name}: ${load.get(s.id)} новых чатов на вступление`)
}

const [cmd, arg] = process.argv.slice(2)
const n = Number(arg ?? 200)
const run =
  cmd === 'search' ? search() : cmd === 'add-channels' ? addChannels(n) : cmd === 'add-chats' ? addChats(n) : Promise.reject(new Error('Использование: search | add-channels N | add-chats N'))
run
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('ERR', errorText(err))
    process.exit(1)
  })
