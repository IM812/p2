import type { NeurocommentEvent, NeurocommentMode, PostAnalysis, QualityCheck } from '../neurocomment'
import { q, q1, tx } from '../server/db'
import type { ID } from '../types'
import { errorText } from './events'
import { analyzePost, analyzePosts, checkQuality, type CommentBrief, generateVariants, normalizeProfile, obviousAd, type PostContext } from './neurocomment-ai'

export interface NcSettings extends CommentBrief {
  campaignId: ID
  name: string
  enabled: boolean
  mode: NeurocommentMode
  minRelevance: number
  maxRegenerations: number
  analyzeDiscussion: boolean
  minDelaySeconds: number
  maxDelaySeconds: number
  dailyLimitPerAccount: number
  dailyLimitPerChannel: number
  autoPause: boolean
  pauseAfterDeletions: number
  minPostLength: number
}

export async function loadNcSettings(campaignId: ID): Promise<NcSettings | null> {
  const s = await q1<Record<string, unknown>>('select * from neurocomment_campaigns where id = $1', [campaignId])
  return s ? toNcSettings(s) : null
}

/** The project a queued post belongs to: editing or regenerating it uses that project's brief. */
export async function loadNcSettingsForComment(commentId: ID): Promise<NcSettings | null> {
  const s = await q1<Record<string, unknown>>(
    `select p.* from neurocomment_comments c join neurocomment_channels ch on ch.id = c.channel_id
     join neurocomment_campaigns p on p.id = ch.campaign_id where c.id = $1`,
    [commentId],
  )
  return s ? toNcSettings(s) : null
}

export async function loadEnabledCampaigns(): Promise<NcSettings[]> {
  const rows = await q<Record<string, unknown>>('select * from neurocomment_campaigns where enabled order by created_at')
  return rows.map(toNcSettings)
}

export function toNcSettings(s: Record<string, unknown>): NcSettings {
  return {
    campaignId: String(s.id),
    name: String(s.name ?? ''),
    enabled: Boolean(s.enabled),
    mode: s.mode === 'auto' ? 'auto' : 'moderation',
    profile: normalizeProfile(s.profile),
    prompt: String(s.prompt ?? ''),
    model: String(s.model ?? ''),
    minQuality: Number(s.min_quality ?? 70),
    variantsCount: Number(s.variants_count ?? 3),
    minRelevance: Number(s.min_relevance ?? 60),
    maxRegenerations: Number(s.max_regenerations ?? 1),
    analyzeDiscussion: s.analyze_discussion !== false,
    minDelaySeconds: Number(s.min_delay_seconds),
    maxDelaySeconds: Number(s.max_delay_seconds),
    dailyLimitPerAccount: Number(s.daily_limit_per_account),
    dailyLimitPerChannel: Number(s.daily_limit_per_channel ?? 3),
    autoPause: s.auto_pause !== false,
    pauseAfterDeletions: Number(s.pause_after_deletions ?? 1),
    minPostLength: Number(s.min_post_length),
  }
}

async function insertEvent(campaignId: ID | null, commentId: ID | null, stage: NeurocommentEvent['stage'], level: NeurocommentEvent['level'], message: string, details?: unknown) {
  try {
    await q(
      `insert into neurocomment_events (campaign_id, comment_id, stage, level, message, details)
       values (coalesce($1::uuid, (select ch.campaign_id from neurocomment_comments c join neurocomment_channels ch on ch.id = c.channel_id where c.id = $2::uuid)),
               $2, $3, $4, $5, $6::jsonb)`,
      [campaignId, commentId, stage, level, message.slice(0, 2000), details === undefined ? null : JSON.stringify(details)],
    )
  } catch (err) {
    console.error('[neurocomment] log failed', errorText(err))
  }
}

/** A line in the log of one post; the project is taken from the post's channel. */
export function ncLog(commentId: ID, stage: NeurocommentEvent['stage'], level: NeurocommentEvent['level'], message: string, details?: unknown) {
  return insertEvent(null, commentId, stage, level, message, details)
}

/** A project-wide line: channel connected, post skipped, project switched on. */
export function ncCampaignLog(campaignId: ID, stage: NeurocommentEvent['stage'], level: NeurocommentEvent['level'], message: string, details?: unknown) {
  return insertEvent(campaignId, null, stage, level, message, details)
}

interface ItemRow {
  id: ID
  status: string
  post_text: string
  discussion: string[] | null
  analysis: PostAnalysis | null
  regenerations: number
  channel_title: string
}

async function loadItem(id: ID) {
  return q1<ItemRow>(
    `select c.id, c.status, c.post_text, c.discussion, c.analysis, c.regenerations, coalesce(nullif(ch.title, ''), ch.link) as channel_title
     from neurocomment_comments c join neurocomment_channels ch on ch.id = c.channel_id where c.id = $1`,
    [id],
  )
}

/** Our recent published or approved texts, so new comments don't reuse the same phrasing. */
async function recentHistory(excludeId: ID) {
  const rows = await q<{ comment_text: string }>(
    `select comment_text from neurocomment_comments
     where id <> $1 and comment_text is not null and status in ('sent', 'approved', 'sending')
     order by coalesce(sent_at, approved_at, created_at) desc limit 15`,
    [excludeId],
  )
  return rows.map((r) => r.comment_text)
}

async function contextFor(row: ItemRow): Promise<PostContext> {
  return { channelTitle: row.channel_title, post: row.post_text, discussion: row.discussion ?? [], history: await recentHistory(row.id) }
}

async function saveAnalysis(id: ID, s: NcSettings, analysis: PostAnalysis) {
  let status: 'relevant' | 'rejected' = 'relevant'
  let reason: string | null = null
  if (analysis.spam) reason = 'spam'
  else if (!analysis.suitable || !analysis.canEngage) reason = 'unsuitable'
  else if (analysis.relevance < s.minRelevance) reason = 'relevance'
  if (reason) status = 'rejected'
  await q(
    `update neurocomment_comments set status = $2, relevance_score = $3, analysis = $4::jsonb, reject_reason = $5, analyzed_at = now(),
       locked_at = null, error = null, updated_at = now() where id = $1`,
    [id, status, analysis.relevance, JSON.stringify(analysis), reason],
  )
  await ncLog(
    id,
    'analysis',
    'info',
    reason
      ? `Отфильтрован: релевантность ${analysis.relevance}${reason === 'spam' ? ', нежелательный контент' : reason === 'unsuitable' ? ', не подходит для комментария' : ` ниже порога ${s.minRelevance}`}`
      : `Подходит: релевантность ${analysis.relevance}`,
    { analysis },
  )
  return status
}

/** An AI outage must not drop posts: they go back to the queue until the provider recovers. */
async function analysisFailed(id: ID, message: string) {
  await q(`update neurocomment_comments set status = 'found', locked_at = null, error = $2, attempts = attempts + 1, updated_at = now() where id = $1`, [id, message])
  await q(`update neurocomment_comments set status = 'failed', reject_reason = 'ai' where id = $1 and attempts >= 3`, [id])
  await ncLog(id, 'analysis', 'error', `Анализ не выполнен: ${message}`)
}

/**
 * Relevance filter for several claimed posts at once: obvious ads are rejected by rule, the rest share one AI request.
 * Returns how many posts got a verdict.
 */
export async function analyzeItems(ids: ID[], s: NcSettings) {
  const rows = (await Promise.all(ids.map(loadItem))).filter((r): r is ItemRow => !!r)
  const toAi: ItemRow[] = []
  let done = 0
  for (const row of rows) {
    if (!obviousAd(row.post_text)) {
      toAi.push(row)
      continue
    }
    await saveAnalysis(row.id, s, {
      relevance: 0,
      topicMatch: 0,
      audienceInterest: 0,
      canEngage: false,
      suitable: false,
      spam: true,
      summary: '',
      reason: 'Рекламная публикация (метка erid, «реклама», розыгрыш или промокод) — отфильтрована без нейросети',
    })
    done++
  }
  if (!toAi.length) return done
  let results: (PostAnalysis | null)[]
  try {
    results = await analyzePosts(
      s,
      toAi.map((row) => ({ channelTitle: row.channel_title, post: row.post_text, discussion: [], history: [] })),
    )
  } catch (err) {
    const message = errorText(err)
    for (const row of toAi) await analysisFailed(row.id, message)
    throw err
  }
  for (const [i, row] of toAi.entries()) {
    const analysis = results[i]
    if (analysis) {
      await saveAnalysis(row.id, s, analysis)
      done++
    } else {
      await analysisFailed(row.id, 'нейросеть не вернула оценку этого поста')
    }
  }
  return done
}

/** Relevance filter: a post below the threshold never reaches generation. */
export async function analyzeItem(id: ID, s: NcSettings) {
  const row = await loadItem(id)
  if (!row) return null
  try {
    return await saveAnalysis(id, s, await analyzePost(s, await contextFor(row)))
  } catch (err) {
    await analysisFailed(id, errorText(err))
    throw err
  }
}

export interface GenerateOptions {
  /** 'user' — operator pressed «regenerate»: result always waits for a human, regardless of mode. */
  by: 'system' | 'user'
  instructions?: string
}

/**
 * Writes variants, runs the quality check on all of them and decides what happens next:
 * auto-approve the best passing variant (auto mode), hand it to a human, or regenerate with the reviewer's notes.
 */
export async function generateItem(id: ID, s: NcSettings, opts: GenerateOptions) {
  const row = await loadItem(id)
  if (!row) return null
  const ctx = await contextFor(row)
  const previous = await q<{ text: string; quality: QualityCheck | null }>(
    `select text, quality from neurocomment_variants where comment_id = $1 and passed = false order by created_at desc limit 6`,
    [id],
  )
  const round = (await q1<{ r: number | null }>('select max(round) as r from neurocomment_variants where comment_id = $1', [id]))?.r
  const nextRound = round === null || round === undefined ? 0 : Number(round) + 1

  let generation: Awaited<ReturnType<typeof generateVariants>>
  try {
    generation = await generateVariants(s, ctx, row.analysis, {
      rejected: previous.map((p) => ({ text: p.text, issues: p.quality?.issues ?? [] })),
      instructions: opts.instructions,
    })
  } catch (err) {
    const message = errorText(err)
    await q(
      `update neurocomment_comments set status = $2, locked_at = null, error = $3, attempts = attempts + 1, updated_at = now() where id = $1`,
      [id, opts.by === 'user' ? 'awaiting_approval' : 'awaiting_generation', message],
    )
    if (opts.by === 'system') await q(`update neurocomment_comments set status = 'failed', reject_reason = 'ai' where id = $1 and attempts >= 3`, [id])
    await ncLog(id, 'generation', 'error', `Генерация не удалась: ${message}`)
    throw err
  }

  if (generation.skip) {
    if (opts.by === 'user') {
      await q(`update neurocomment_comments set status = 'awaiting_approval', locked_at = null, error = $2, updated_at = now() where id = $1`, [
        id,
        `Нейросеть не нашла, что написать: ${generation.reason}`,
      ])
    } else {
      await q(`update neurocomment_comments set status = 'rejected', reject_reason = 'ai', locked_at = null, error = $2, updated_at = now() where id = $1`, [
        id,
        generation.reason || 'Нейросеть решила не комментировать пост',
      ])
    }
    await ncLog(id, 'generation', 'info', `Нейросеть отказалась комментировать: ${generation.reason || 'нечего добавить'}`)
    return 'skipped'
  }

  await q(`update neurocomment_comments set status = 'generated', generated_at = now(), updated_at = now() where id = $1`, [id])
  await ncLog(id, 'generation', 'info', `Сгенерировано вариантов: ${generation.variants.length}${nextRound ? ` (раунд ${nextRound + 1})` : ''}`)

  let checks: QualityCheck[]
  try {
    checks = await checkQuality(s, ctx, generation.variants.map((v) => v.text))
  } catch (err) {
    // Unchecked text is never auto-published: it is saved and handed to a human.
    const message = errorText(err)
    await tx(async (client) => {
      for (const v of generation.variants) {
        await client.query('insert into neurocomment_variants (comment_id, round, text, angle) values ($1, $2, $3, $4)', [id, nextRound, v.text, v.angle])
      }
      await client.query(
        `update neurocomment_comments set status = 'awaiting_approval', needs_review = true, locked_at = null, error = $2,
           regenerations = regenerations + $3, updated_at = now() where id = $1`,
        [id, `Проверка качества не выполнена: ${message}`, nextRound > 0 ? 1 : 0],
      )
    })
    await ncLog(id, 'quality', 'error', `Проверка качества не выполнена, нужна ручная модерация: ${message}`)
    return 'awaiting_approval'
  }

  const inserted = await tx(async (client) => {
    const ids: { id: ID; score: number; passed: boolean; text: string }[] = []
    for (const [i, v] of generation.variants.entries()) {
      const c = checks[i]
      const r = await client.query<{ id: ID }>(
        `insert into neurocomment_variants (comment_id, round, text, angle, quality_score, quality, passed) values ($1, $2, $3, $4, $5, $6::jsonb, $7) returning id`,
        [id, nextRound, v.text, v.angle, c.score, JSON.stringify(c), c.passed],
      )
      ids.push({ id: r.rows[0].id, score: c.score, passed: c.passed, text: v.text })
    }
    return ids
  })

  const best = [...inserted].sort((a, b) => Number(b.passed) - Number(a.passed) || b.score - a.score)[0]
  const anyPassed = best.passed
  const regenerationsAfter = row.regenerations + (nextRound > 0 ? 1 : 0)

  if (!anyPassed && opts.by === 'system' && regenerationsAfter < s.maxRegenerations) {
    await q(
      `update neurocomment_comments set status = 'awaiting_generation', regenerations = $2, quality_score = $3, locked_at = null, error = null, updated_at = now() where id = $1`,
      [id, regenerationsAfter, best.score],
    )
    await ncLog(id, 'quality', 'warning', `Ни один вариант не прошёл проверку (лучший — ${best.score}), отправлено на повторную генерацию`)
    return 'awaiting_generation'
  }

  const autoApprove = anyPassed && s.mode === 'auto' && opts.by === 'system'
  await q(
    `update neurocomment_comments set status = $2, selected_variant_id = $3, comment_text = $4, quality_score = $5, needs_review = $6,
       regenerations = $7, approved_at = case when $8 then now() else null end, approved_by = case when $8 then 'rules' else null end,
       scheduled_at = case when $8 then greatest(scheduled_at, now()) else scheduled_at end,
       locked_at = null, error = null, updated_at = now() where id = $1`,
    [id, autoApprove ? 'approved' : 'awaiting_approval', best.id, best.text, best.score, !anyPassed, regenerationsAfter, autoApprove],
  )
  await ncLog(
    id,
    'quality',
    anyPassed ? 'info' : 'warning',
    autoApprove
      ? `Проверка пройдена (${best.score}), одобрено правилами автоматического режима`
      : anyPassed
        ? `Проверка пройдена (${best.score}), ожидает подтверждения`
        : `Варианты не прошли проверку (лучший — ${best.score}), передано на ручную модерацию`,
  )
  return autoApprove ? 'approved' : 'awaiting_approval'
}

/** Re-checks a variant the operator edited, so the score shown matches the text that will be published. */
export async function recheckVariant(commentId: ID, variantId: ID, s: NcSettings) {
  const row = await loadItem(commentId)
  const v = await q1<{ text: string }>('select text from neurocomment_variants where id = $1 and comment_id = $2', [variantId, commentId])
  if (!row || !v) return null
  const [check] = await checkQuality(s, await contextFor(row), [v.text])
  await q('update neurocomment_variants set quality_score = $2, quality = $3::jsonb, passed = $4 where id = $1', [variantId, check.score, JSON.stringify(check), check.passed])
  await q(
    `update neurocomment_comments set quality_score = $2, needs_review = $3, updated_at = now() where id = $1 and selected_variant_id = $4`,
    [commentId, check.score, !check.passed, variantId],
  )
  await ncLog(commentId, 'quality', check.passed ? 'info' : 'warning', `Отредактированный вариант проверен: ${check.score}${check.passed ? '' : ', есть замечания'}`)
  return check
}
