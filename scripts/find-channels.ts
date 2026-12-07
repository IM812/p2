/**
 * One-off: find public channels for the Военфонд neurocommenting campaign.
 *
 *   pnpm exec tsx --env-file-if-exists=.env scripts/find-channels.ts search   – look up and score candidates, print them
 *   pnpm exec tsx --env-file-if-exists=.env scripts/find-channels.ts add a,b  – add the given usernames to the campaign
 *
 * A candidate qualifies when comments are open (linked discussion group, no join request),
 * it is not already in the campaign, and it posted recently.
 */
import { Api } from 'telegram'
import { q } from '../lib/server/db'
import { ephemeralClients } from '../lib/runtime/tg-client'
import { errorText, floodWaitSeconds, sleep } from '../lib/runtime/events'

const CAMPAIGN_ID = '3a45d05b-8b95-4f5e-9860-8dfe8e468318'
const QUERIES = [
  'помощь фронту',
  'помощь СВО',
  'волонтеры СВО',
  'гуманитарная помощь бойцам',
  'сбор для военных',
  'ветераны СВО',
  'помощь участникам СВО',
  'семьи военнослужащих',
  'помощь мобилизованным',
  'плетем сети',
  'окопные свечи',
  'гуманитарка для фронта',
]
const POST_QUERIES = ['собираем для бойцов', 'гуманитарный груз отправили', 'сбор на дроны', 'отчет о передаче помощи на фронт', 'помощь участникам СВО и их семьям']
const SKIP_SEEDS = new Set(['ftfront', 'finfeniks_svo', 'taktika_zov', 'svoipp', 'sbrosy3d'])
const MIN_MEMBERS = 800
const MIN_POSTS_14D = 3
const DAY = 86400

type Candidate = {
  username: string
  title: string
  members: number
  posts14d: number
  avgReplies: number
  score: number
}

async function guarded<T>(fn: () => Promise<T>): Promise<T | null> {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      return await fn()
    } catch (err) {
      const wait = floodWaitSeconds(err)
      if (wait && wait < 120) {
        console.log(`  flood wait ${wait}s`)
        await sleep((wait + 2) * 1000)
        continue
      }
      console.log(`  skip: ${errorText(err)}`)
      return null
    }
  }
  return null
}

async function search() {
  const existing = new Set(
    (await q<{ link: string }>(`select link from neurocomment_channels where campaign_id = $1`, [CAMPAIGN_ID])).map((r) =>
      r.link.replace(/^https?:\/\/t\.me\//i, '').replace(/^@/, '').toLowerCase(),
    ),
  )
  const [account] = await q<{ id: string; name: string }>(
    `select a.id, a.display_name as name from neurocomment_accounts na join telegram_accounts a on a.id = na.account_id
     where na.campaign_id = $1 and a.status = 'active' order by na.last_used_at nulls first limit 1`,
    [CAMPAIGN_ID],
  )
  console.log(`аккаунт: ${account.name}`)
  const { client, release } = await ephemeralClients(account.id)
  const found = new Map<string, Api.Channel>()
  try {
    for (const query of QUERIES) {
      const res = await guarded(() => client.invoke(new Api.contacts.Search({ q: query, limit: 50 })))
      if (res) {
        for (const chat of res.chats) {
          if (!(chat instanceof Api.Channel) || !chat.broadcast) continue
          const username = chat.username ?? chat.usernames?.find((u) => u.active)?.username
          if (!username || existing.has(username.toLowerCase())) continue
          if ((chat.participantsCount ?? 0) < MIN_MEMBERS) continue
          found.set(username.toLowerCase(), chat)
        }
      }
      console.log(`«${query}» → всего уникальных каналов: ${found.size}`)
      await sleep(1500)
    }

    const keep = (chat: Api.Channel) => {
      const username = chat.username ?? chat.usernames?.find((u) => u.active)?.username
      if (!chat.broadcast || !username || existing.has(username.toLowerCase())) return
      if ((chat.participantsCount ?? 0) < MIN_MEMBERS) return
      found.set(username.toLowerCase(), chat)
    }

    for (const query of POST_QUERIES) {
      const res = await guarded(() =>
        client.invoke(new Api.messages.SearchGlobal({ q: query, filter: new Api.InputMessagesFilterEmpty(), offsetRate: 0, offsetPeer: new Api.InputPeerEmpty(), offsetId: 0, limit: 100 })),
      )
      if (res && 'chats' in res) for (const chat of res.chats) if (chat instanceof Api.Channel) keep(chat)
      console.log(`посты «${query}» → всего уникальных каналов: ${found.size}`)
      await sleep(2000)
    }

    const seeds = [...existing].filter((u) => !SKIP_SEEDS.has(u))
    for (const username of seeds) {
      const entity = await guarded(() => client.getEntity(username))
      if (!(entity instanceof Api.Channel)) continue
      const res = await guarded(() => client.invoke(new Api.channels.GetChannelRecommendations({ channel: entity })))
      if (res) for (const chat of res.chats) if (chat instanceof Api.Channel) keep(chat)
      console.log(`похожие на @${username} → всего уникальных каналов: ${found.size}`)
      await sleep(2000)
    }

    const now = Math.floor(Date.now() / 1000)
    const good: Candidate[] = []
    for (const [username, chat] of found) {
      if (chat.joinRequest) {
        console.log(`  - @${username}: вход по заявке`)
        continue
      }
      const full = await guarded(() => client.invoke(new Api.channels.GetFullChannel({ channel: chat })))
      await sleep(1200)
      if (!full || !(full.fullChat instanceof Api.ChannelFull) || !full.fullChat.linkedChatId) {
        console.log(`  - @${username}: комментарии закрыты`)
        continue
      }
      const linkedId = String(full.fullChat.linkedChatId)
      const linked = full.chats.find((c) => c instanceof Api.Channel && String(c.id) === linkedId)
      if (linked instanceof Api.Channel && linked.joinRequest) {
        console.log(`  - @${username}: группа комментариев по заявке`)
        continue
      }
      const history = await guarded(() => client.invoke(new Api.messages.GetHistory({ peer: chat, limit: 30, offsetId: 0, offsetDate: 0, addOffset: 0, maxId: 0, minId: 0, hash: 0 as never })))
      await sleep(1200)
      if (!history || !('messages' in history)) continue
      const recent = history.messages.filter((m): m is Api.Message => m instanceof Api.Message && now - m.date <= 14 * DAY && !!m.message && m.message.length > 40)
      if (recent.length < MIN_POSTS_14D) {
        console.log(`  - @${username}: мало свежих постов (${recent.length})`)
        continue
      }
      const avgReplies = recent.reduce((s, m) => s + (m.replies?.replies ?? 0), 0) / recent.length
      const members = chat.participantsCount ?? 0
      good.push({
        username,
        title: chat.title,
        members,
        posts14d: recent.length,
        avgReplies: Math.round(avgReplies * 10) / 10,
        score: Math.round(Math.min(recent.length, 20) * 2 + avgReplies * 3 + Math.log10(members) * 5),
      })
      console.log(`  + @${username} (${members}) постов за 14д: ${recent.length}, комментариев/пост: ${avgReplies.toFixed(1)}`)
    }
    good.sort((a, b) => b.score - a.score)
    console.log('\nКАНДИДАТЫ:')
    for (const c of good.slice(0, 30)) console.log(`${c.score}\t@${c.username}\t${c.members}\t${c.posts14d}п\t${c.avgReplies}к\t${c.title}`)
  } finally {
    await release()
  }
}

async function add(list: string) {
  const links = list
    .split(',')
    .map((s) => s.trim().replace(/^@/, ''))
    .filter(Boolean)
    .map((u) => `https://t.me/${u}`)
  const rows = await q<{ id: string; link: string }>(
    'insert into neurocomment_channels (campaign_id, link) select $1, unnest($2::text[]) on conflict (campaign_id, link) do nothing returning id, link',
    [CAMPAIGN_ID, links],
  )
  console.log(`добавлено: ${rows.length} из ${links.length}`)
  for (const r of rows) console.log(r.link)
}

const [cmd, arg] = process.argv.slice(2)
const run = cmd === 'search' ? search() : cmd === 'add' && arg ? add(arg) : Promise.reject(new Error('Использование: search | add a,b,c'))
run
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('ERR', errorText(err))
    process.exit(1)
  })
