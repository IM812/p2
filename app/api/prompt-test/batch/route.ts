import { z } from 'zod'
import { runQualification } from '@/lib/pipeline/ai'
import { resolveStageCall } from '@/lib/runtime/ai-runner'
import { recordAiCall } from '@/lib/runtime/ai-usage'
import { requireAdmin } from '@/lib/server/admin-session'
import { q, q1 } from '@/lib/server/db'
import type { BatchTestItem, BatchTestResponse } from '@/lib/api/prompt-test'

export const maxDuration = 300

const CONCURRENCY = 8
const CALL_TIMEOUT_MS = 30_000

const requestSchema = z.object({
  categoryId: z.string().uuid(),
  systemPrompt: z.string().trim().min(1).max(20_000),
  model: z.string().trim().regex(/^[\w.:/@+-]{2,200}$/, 'Некорректный идентификатор модели'),
  temperature: z.number().min(0).max(1),
  minConfidence: z.number().min(0).max(1),
  limit: z.number().int().min(1).max(100),
  source: z.enum(['recent', 'feedback']).default('recent'),
})

interface MessageRow {
  id: string
  text: string
  received_at: string
  author_name: string
  author_username: string | null
  chat_title: string | null
  outcome: string | null
  ai1: { relevant: boolean; confidence: number; reason: string } | null
  expected: boolean | null
}

export async function POST(req: Request) {
  const denied = await requireAdmin()
  if (denied) return denied
  const parsed = requestSchema.safeParse(await req.json().catch(() => null))
  if (!parsed.success) {
    return Response.json({ error: parsed.error.issues.map((i) => i.message).join('; ') || 'Некорректный запрос' }, { status: 400 })
  }
  const { categoryId, limit, minConfidence, source, ...prompt } = parsed.data

  const category = await q1<{ name: string; description: string }>('select name, description from categories where id = $1', [categoryId])
  if (!category) return Response.json({ error: 'Категория не найдена' }, { status: 404 })

  const rows =
    source === 'feedback'
      ? // Operator 👍/👎 are the ground truth; ai_relevant is what AI № 1 said before the operator stepped in.
        await q<MessageRow>(
          `select f.id, f.text, f.updated_at as received_at, coalesce(f.reacted_by, '') as author_name, null as author_username,
                  f.chat_title, case when f.ai_relevant then 'application' when not f.ai_relevant then 'ai1_rejected' end as outcome,
                  null as ai1, f.human_relevant as expected
             from ai_feedback f
            where f.category_id = $1
            order by f.updated_at desc
            limit $2`,
          [categoryId, limit],
        )
      : // Only messages that passed keywords and stop-words: those are the ones AI № 1 actually sees.
        await q<MessageRow>(
          `select m.id, m.text, m.received_at, m.author_name, m.author_username, c.title as chat_title, pr.outcome, pr.ai1, null as expected
             from incoming_messages m
             join processing_results pr on pr.message_id = m.id
             left join telegram_chats c on c.id = m.chat_id
            where m.category_id = $1 and pr.filter_passed
            order by m.received_at desc
            limit $2`,
          [categoryId, limit],
        )
  if (rows.length === 0) {
    const error = source === 'feedback' ? 'Операторы ещё не оценили ни одной заявки этой категории' : 'В категории ещё нет сообщений, прошедших ключевые слова'
    return Response.json({ error }, { status: 404 })
  }

  const items: BatchTestItem[] = new Array(rows.length)
  let inputTokens = 0
  let outputTokens = 0
  let cursor = 0

  async function worker() {
    while (cursor < rows.length) {
      const index = cursor++
      const row = rows[index]
      const before =
        row.outcome === 'application' ? 'passed' : row.outcome === 'ai1_rejected' ? 'rejected' : null
      const base = {
        messageId: row.id,
        text: row.text,
        receivedAt: row.received_at,
        author: row.author_username ? `@${row.author_username}` : row.author_name,
        chatTitle: row.chat_title ?? '',
        before,
        beforeConfidence: row.ai1?.confidence ?? null,
        expected: row.expected === null ? null : row.expected ? 'passed' : 'rejected',
      } as const
      try {
        const call = await resolveStageCall({
          ...prompt,
          message: row.text,
          context: { categoryName: category!.name, categoryDescription: category!.description, chatTitle: row.chat_title ?? undefined },
          timeoutMs: CALL_TIMEOUT_MS,
          maxRetries: 1,
        })
        const res = await runQualification(call)
        inputTokens += res.usage.inputTokens ?? 0
        outputTokens += res.usage.outputTokens ?? 0
        const passed = res.output.relevant && res.output.confidence >= minConfidence
        items[index] = { ...base, after: passed ? 'passed' : 'rejected', confidence: res.output.confidence, reason: res.output.reason, error: null }
      } catch (err) {
        items[index] = { ...base, after: 'error', confidence: null, reason: '', error: err instanceof Error ? err.message : 'Ошибка AI-провайдера' }
      }
    }
  }

  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, rows.length) }, worker))
  await recordAiCall({ stage: 'test', model: prompt.model, categoryId, usage: { inputTokens, outputTokens } }).catch(() => {})

  const body: BatchTestResponse = { model: prompt.model, source, items, usage: { inputTokens, outputTokens } }
  return Response.json(body)
}
