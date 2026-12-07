import { z } from 'zod'
import { q, tx } from '../server/db'
import type { ID } from '../types'
import { generateJson } from './ai-runner'
import { errorText } from './events'

const BATCH = 20

const taggingSchema = z.object({
  chats: z.array(
    z.object({
      n: z.number().int().describe('Номер чата из списка'),
      tags: z.array(z.string()).describe('Темы чата строго из списка тегов, 0–4 штуки'),
      region: z.string().nullable().describe('Регион строго из списка регионов или null, если не ясно'),
    }),
  ),
})

interface ChatRow {
  id: ID
  title: string | null
  username: string | null
  note: string
  samples: string[] | null
}

const norm = (s: string) => s.trim().toLowerCase().replace(/ё/g, 'е')

/**
 * Tags catalog chats with the AI from the controlled vocabulary only: anything outside the lists is dropped,
 * manual tags are kept, and a failed batch is recorded on its chats so the operator sees why.
 */
export async function tagCatalogChats(opts: { onlyUntagged: boolean; limit: number; deadline: number }) {
  const [tags, regions] = await Promise.all([
    q<{ id: ID; name: string }>('select id, name from chat_tags order by name'),
    q<{ id: ID; name: string }>('select id, name from chat_regions order by name'),
  ])
  if (!tags.length && !regions.length) throw new Error('Сначала заполните списки тегов и регионов')
  const tagByName = new Map(tags.map((t) => [norm(t.name), t.id]))
  const regionByName = new Map(regions.map((r) => [norm(r.name), r.id]))

  const chats = await q<ChatRow>(
    `select cc.id, cc.title, cc.username, cc.note,
       (select array_agg(left(m.text, 200)) from (
          select m.text from telegram_chats tc join incoming_messages m on m.chat_id = tc.id
          where cc.telegram_id is not null and tc.telegram_id = cc.telegram_id order by m.received_at desc limit 3) m) as samples
     from catalog_chats cc
     where ($1::boolean = false or cc.tagged_at is null)
     order by cc.tagged_at nulls first, cc.created_at
     limit $2`,
    [opts.onlyUntagged, Math.min(500, Math.max(1, opts.limit))],
  )

  let tagged = 0
  let failed = 0
  const errors: string[] = []
  for (let i = 0; i < chats.length; i += BATCH) {
    if (Date.now() > opts.deadline) break
    const batch = chats.slice(i, i + BATCH)
    try {
      const out = await generateJson(taggingSchema, {
        stage: 'tagging',
        temperature: 0.1,
        instructions: `Ты размечаешь Telegram-чаты для каталога. Для каждого чата выбери темы из списка тегов и регион из списка регионов.
Используй только значения из списков, дословно. Если тема или регион не следуют из названия, описания или сообщений — не выдумывай: пустой список тегов и region = null.

Теги: ${tags.map((t) => t.name).join('; ') || '— нет'}
Регионы: ${regions.map((r) => r.name).join('; ') || '— нет'}`,
        prompt: batch
          .map((c, n) =>
            [
              `${n + 1}. «${c.title ?? 'без названия'}»${c.username ? ` @${c.username}` : ''}`,
              c.note ? `   Описание: ${c.note.slice(0, 300)}` : '',
              ...(c.samples ?? []).map((s) => `   Сообщение: ${s.replace(/\s+/g, ' ')}`),
            ]
              .filter(Boolean)
              .join('\n'),
          )
          .join('\n'),
      })
      const byN = new Map(out.chats.map((c) => [c.n, c]))
      await tx(async (client) => {
        for (const [n, chat] of batch.entries()) {
          const r = byN.get(n + 1)
          const tagIds = [...new Set((r?.tags ?? []).map((t) => tagByName.get(norm(t))).filter((x): x is ID => !!x))].slice(0, 4)
          const regionId = r?.region ? (regionByName.get(norm(r.region)) ?? null) : null
          await q(`delete from catalog_chat_tags where catalog_chat_id = $1 and source = 'ai'`, [chat.id], client)
          if (tagIds.length) {
            await q(
              `insert into catalog_chat_tags (catalog_chat_id, tag_id, source) select $1, unnest($2::uuid[]), 'ai' on conflict do nothing`,
              [chat.id, tagIds],
              client,
            )
          }
          await q(`update catalog_chats set region_id = coalesce($2, region_id), tagged_at = now(), tag_error = null where id = $1`, [chat.id, regionId], client)
        }
      })
      tagged += batch.length
    } catch (err) {
      failed += batch.length
      errors.push(errorText(err))
      await q(`update catalog_chats set tag_error = $2 where id = any($1::uuid[])`, [batch.map((c) => c.id), errorText(err).slice(0, 300)])
    }
  }
  const left = await q<{ n: number }>(`select count(*)::int as n from catalog_chats where tagged_at is null`)
  return { tagged, failed, remaining: left[0]?.n ?? 0, errors: errors.slice(0, 5) }
}
