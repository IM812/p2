import { z } from 'zod'
import { evaluateFilters } from '../filter-engine'
import { fillPlaceholders, normalizeVk, type VkSettings } from '../growth-settings'
import { q, q1 } from '../server/db'
import { globalStopRules } from '../server/lead-guard'
import { mapRule } from '../server/mappers'
import type { ID } from '../types'
import { generateJson } from './ai-runner'
import { decryptSession } from './crypto'
import { errorText } from './events'

const VK_API = 'https://api.vk.com/method/'
const VK_VERSION = '5.199'

export class VkError extends Error {
  constructor(
    message: string,
    readonly code: number,
  ) {
    super(message)
  }
}

/** VK auth errors: the token is revoked, expired or lacks the scope — the account must be fixed by hand. */
const AUTH_CODES = new Set([5, 15, 17, 27, 28])

export async function vkCall<T = unknown>(token: string, method: string, params: Record<string, string | number | boolean | undefined> = {}): Promise<T> {
  const body = new URLSearchParams({ access_token: token, v: VK_VERSION })
  for (const [k, v] of Object.entries(params)) if (v !== undefined) body.set(k, String(v))
  const res = await fetch(VK_API + method, { method: 'POST', body, signal: AbortSignal.timeout(20_000) })
  if (!res.ok) throw new VkError(`VK API ответил ${res.status}`, res.status)
  const json = (await res.json()) as { response?: T; error?: { error_code: number; error_msg: string } }
  if (json.error) throw new VkError(`VK: ${json.error.error_msg} (код ${json.error.error_code})`, json.error.error_code)
  return json.response as T
}

interface VkProfile {
  id: number
  first_name?: string
  last_name?: string
}

interface VkPost {
  id: number
  owner_id: number
  from_id: number
  signer_id?: number
  date: number
  text: string
  is_pinned?: number
  comments?: { count: number }
}

interface VkComment {
  id: number
  from_id: number
  date: number
  text: string
  post_id?: number
}

interface VkAccountRow {
  id: ID
  name: string
  token_encrypted: string
}

const profileName = (profiles: VkProfile[] | undefined, id: number) => {
  const p = profiles?.find((x) => x.id === id)
  return p ? [p.first_name, p.last_name].filter(Boolean).join(' ') : ''
}

async function accountsWithRole(role: 'parser' | 'sender' | 'spammer') {
  return q<VkAccountRow>(`select id, name, token_encrypted from vk_accounts where status = 'active' and $1 = any(roles) order by last_used_at nulls first`, [role])
}

async function markAccount(id: ID, err: unknown | null) {
  if (err === null) {
    await q(`update vk_accounts set last_used_at = now() where id = $1`, [id])
  } else if (err instanceof VkError && AUTH_CODES.has(err.code)) {
    await q(`update vk_accounts set status = 'error', last_error = $2 where id = $1`, [id, err.message.slice(0, 400)])
  } else {
    await q(`update vk_accounts set last_error = $2, last_used_at = now() where id = $1`, [id, errorText(err).slice(0, 400)])
  }
}

const checkSchema = z.object({ isLead: z.boolean(), reason: z.string().max(300) })
const replySchema = z.object({ text: z.string().min(1).max(1500) })

export async function runVk(opts: { deadline: number; force?: boolean }) {
  const out = { checked: 0, found: 0, replied: 0, errors: [] as string[] }
  const categories = await q<{ id: ID; name: string; description: string; vk_settings: unknown }>(
    `select id, name, description, vk_settings from categories where (vk_settings->>'enabled')::boolean is true`,
  )
  if (!categories.length) return out
  const byId = new Map(categories.map((c) => [c.id, { ...c, settings: normalizeVk(c.vk_settings) }]))

  const parsers = await accountsWithRole('parser')
  const sources = await q<Record<string, unknown>>(
    `update vk_sources s set last_checked_at = now()
     where s.id in (
       select v.id from vk_sources v join categories c on c.id = v.category_id
       where v.status <> 'paused' and (c.vk_settings->>'enabled')::boolean is true
         and ($1 or v.last_checked_at is null
              or v.last_checked_at < now() - make_interval(mins => coalesce((c.vk_settings->>'pollMinutes')::int, 10)))
       order by v.last_checked_at nulls first for update of v skip locked limit 10)
     returning s.*`,
    [!!opts.force],
  )
  if (sources.length && !parsers.length) {
    out.errors.push('ВКонтакте: нет активного VK-аккаунта с ролью «Парсер»')
  } else {
    let i = 0
    for (const s of sources) {
      if (Date.now() > opts.deadline) break
      const account = parsers[i++ % parsers.length]
      const cat = byId.get(s.category_id as ID)
      if (!cat) continue
      try {
        out.found += await pollSource(decryptSession(account.token_encrypted), s, cat)
        out.checked++
        await markAccount(account.id, null)
      } catch (err) {
        await q(`update vk_sources set status = 'error', last_error = $2 where id = $1`, [s.id, errorText(err).slice(0, 400)])
        await markAccount(account.id, err)
        out.errors.push(`VK ${s.screen_name}: ${errorText(err)}`)
      }
    }
  }

  out.replied = await replyToLeads(byId, opts.deadline, out.errors)
  return out
}

async function pollSource(token: string, s: Record<string, unknown>, cat: { id: ID; name: string; description: string; settings: VkSettings }) {
  let groupId = s.group_id ? Number(s.group_id) : null
  if (!groupId) {
    const res = await vkCall<{ groups?: { id: number; name: string }[] } | { id: number; name: string }[]>(token, 'groups.getById', { group_id: String(s.screen_name) })
    const g = Array.isArray(res) ? res[0] : res.groups?.[0]
    if (!g) throw new Error('Группа не найдена')
    groupId = g.id
    await q(`update vk_sources set group_id = $2, title = $3 where id = $1`, [s.id, g.id, g.name])
  }
  const ownerId = -groupId
  const wall = await vkCall<{ items: VkPost[]; profiles?: VkProfile[] }>(token, 'wall.get', { owner_id: ownerId, count: 20, extended: 1 })
  const lastPostId = Number(s.last_post_id ?? 0)
  const dayAgo = Date.now() / 1000 - 86_400
  const rules = [...(await q('select * from filter_rules where category_id = $1', [cat.id])).map(mapRule), ...(await globalStopRules(cat.id))]

  const candidates: { postId: number; commentId: number | null; authorId: number; authorName: string; text: string; date: number }[] = []
  for (const p of wall.items) {
    const authorId = p.signer_id || p.from_id
    const isNew = lastPostId ? p.id > lastPostId : p.date > dayAgo
    if (isNew && authorId > 0 && p.text?.trim()) {
      candidates.push({ postId: p.id, commentId: null, authorId, authorName: profileName(wall.profiles, authorId), text: p.text, date: p.date })
    }
  }
  if (s.include_comments) {
    const recent = wall.items.filter((p) => (p.comments?.count ?? 0) > 0 && p.date > Date.now() / 1000 - 3 * 86_400).slice(0, 5)
    for (const p of recent) {
      const c = await vkCall<{ items: VkComment[]; profiles?: VkProfile[] }>(token, 'wall.getComments', {
        owner_id: ownerId,
        post_id: p.id,
        count: 50,
        sort: 'desc',
        extended: 1,
      })
      for (const cm of c.items) {
        if (cm.from_id > 0 && cm.text?.trim() && cm.date > dayAgo) {
          candidates.push({ postId: p.id, commentId: cm.id, authorId: cm.from_id, authorName: profileName(c.profiles, cm.from_id), text: cm.text, date: cm.date })
        }
      }
    }
  }

  let found = 0
  for (const it of candidates) {
    const evaluation = evaluateFilters(it.text, rules, { categoryId: cat.id })
    if (!evaluation.passed) continue
    const exists = await q1(`select 1 from vk_leads where source_id = $1 and post_id = $2 and coalesce(comment_id, 0) = $3`, [s.id, it.postId, it.commentId ?? 0])
    if (exists) continue
    let status: 'new' | 'rejected' = 'new'
    let reason = evaluation.matches.map((m) => m.value).join(', ')
    if (cat.settings.checkPrompt.trim()) {
      const verdict = await generateJson(checkSchema, {
        stage: 'vk_check',
        instructions: `${cat.settings.checkPrompt}\n\nКатегория «${cat.name}». ${cat.description}`.trim(),
        prompt: `Сообщение ВКонтакте от ${it.authorName || 'автора'}:\n${it.text.slice(0, 3000)}`,
        model: cat.settings.model || undefined,
        categoryId: cat.id,
        temperature: 0.1,
      })
      status = verdict.isLead ? 'new' : 'rejected'
      reason = verdict.reason
    }
    const url = it.commentId ? `https://vk.com/wall${ownerId}_${it.postId}?reply=${it.commentId}` : `https://vk.com/wall${ownerId}_${it.postId}`
    const inserted = await q(
      `insert into vk_leads (category_id, source_id, owner_id, post_id, comment_id, author_id, author_name, text, url, posted_at, status, reason)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, to_timestamp($10), $11, $12) on conflict do nothing returning id`,
      [cat.id, s.id, ownerId, it.postId, it.commentId, it.authorId, it.authorName, it.text.slice(0, 8000), url, it.date, status, reason.slice(0, 400)],
    )
    if (inserted.length && status === 'new') found++
  }
  const maxPost = Math.max(lastPostId, ...wall.items.map((p) => p.id))
  await q(`update vk_sources set last_post_id = $2, status = 'active', last_error = null where id = $1`, [s.id, maxPost])
  return found
}

async function replyToLeads(categories: Map<ID, { id: ID; name: string; settings: VkSettings }>, deadline: number, errors: string[]) {
  let replied = 0
  for (const cat of categories.values()) {
    const s = cat.settings
    if (s.replyMode === 'none' || Date.now() > deadline) continue
    const role = s.replyMode === 'dm' ? 'sender' : 'spammer'
    const accounts = await accountsWithRole(role)
    if (!accounts.length) {
      errors.push(`ВКонтакте, «${cat.name}»: нет VK-аккаунта с ролью «${role === 'sender' ? 'Сендер' : 'Чаттер'}»`)
      continue
    }
    if (s.dailyLimit) {
      const used = await q1<{ n: number }>(`select count(*)::int as n from vk_leads where category_id = $1 and status = 'replied' and replied_at > now() - interval '24 hours'`, [cat.id])
      if ((used?.n ?? 0) >= s.dailyLimit) continue
    }
    // replied_at doubles as the claim, so the panel tick and the VPS worker never answer the same lead twice.
    const leads = await q<Record<string, unknown>>(
      `update vk_leads set replied_at = now() where id in (
         select id from vk_leads where category_id = $1 and status = 'new' and replied_at is null and created_at > now() - interval '2 days'
         order by created_at for update skip locked limit 3)
       returning *`,
      [cat.id],
    )
    let i = 0
    for (const lead of leads) {
      const account = accounts[i++ % accounts.length]
      const name = String(lead.author_name ?? '')
      try {
        const text =
          s.replySource === 'ai'
            ? (
                await generateJson(replySchema, {
                  stage: 'vk_reply',
                  instructions: s.prompt,
                  prompt: `Автор: ${name || 'без имени'}\nЕго сообщение:\n${String(lead.text).slice(0, 3000)}`,
                  model: s.model || undefined,
                  categoryId: cat.id,
                  temperature: 0.7,
                })
              ).text
            : fillPlaceholders(s.template, { firstName: name.split(' ')[0], name })
        const token = decryptSession(account.token_encrypted)
        if (s.replyMode === 'dm') {
          await vkCall(token, 'messages.send', { user_id: Number(lead.author_id), random_id: Math.floor(Math.random() * 2 ** 31), message: text })
        } else {
          await vkCall(token, 'wall.createComment', {
            owner_id: Number(lead.owner_id),
            post_id: Number(lead.post_id),
            reply_to_comment: lead.comment_id ? Number(lead.comment_id) : undefined,
            message: text,
          })
        }
        await q(`update vk_leads set status = 'replied', reply_text = $2, replied_by = $3, replied_at = now() where id = $1`, [lead.id, text, account.id])
        await markAccount(account.id, null)
        replied++
      } catch (err) {
        await q(`update vk_leads set status = 'failed', reason = $2, replied_by = $3 where id = $1`, [lead.id, errorText(err).slice(0, 400), account.id])
        await markAccount(account.id, err)
        errors.push(`VK ответ: ${errorText(err)}`)
      }
    }
  }
  return replied
}
