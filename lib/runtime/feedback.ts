import { q, q1, tx } from '../server/db'
import type { Ai1Result, ID } from '../types'
import { logEvent } from './events'

const CANCELLED = 'Отменено: оператор отметил 👎'

/**
 * The operator's 👍/👎 on a bot post wins over AI № 1:
 * 👍 on a rejected message sends it on through routing and creates the application,
 * 👎 on an application dismisses it and cancels everything not yet sent.
 * Every verdict is stored, so the same text is never asked of AI again and the disagreements become prompt examples.
 */
export async function applyHumanVerdict(messageId: ID, relevant: boolean, who: string | null) {
  const row = await q1<{
    text: string
    text_hash: string
    category_id: ID | null
    chat_id: ID
    chat_title: string
    status: string
    outcome: string | null
    ai1: Ai1Result | null
    application_id: ID | null
  }>(
    `select m.text, m.text_hash, coalesce(ap.category_id, m.category_id) as category_id, m.chat_id, c.title as chat_title,
            r.status, r.outcome, r.ai1, ap.id as application_id
     from incoming_messages m
     join telegram_chats c on c.id = m.chat_id
     join processing_results r on r.message_id = m.id
     left join applications ap on ap.message_id = m.id
     where m.id = $1`,
    [messageId],
  )
  if (!row) return null

  const aiRelevant = row.ai1 ? row.ai1.relevant : null
  const verdict: Ai1Result = {
    relevant,
    confidence: 1,
    reason: `Оператор отметил ${relevant ? '👍' : '👎'}${who ? ` (${who})` : ''}${row.ai1?.reason ? ` · AI считал: ${row.ai1.reason}` : ''}`,
    latencyMs: 0,
  }
  const isApplication = row.outcome === 'application'
  let action = 'none' as 'none' | 'requeued' | 'dismissed'

  await tx(async (client) => {
    await q(
      `insert into ai_feedback (message_id, category_id, chat_title, text_hash, text, human_relevant, ai_relevant, ai_reason, reacted_by)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       on conflict (message_id) do update set human_relevant = excluded.human_relevant, reacted_by = excluded.reacted_by, updated_at = now()`,
      [messageId, row.category_id, row.chat_title, row.text_hash, row.text, relevant, aiRelevant, row.ai1?.reason ?? null, who],
      client,
    )
    if (relevant && !isApplication) {
      // Back into the queue with the operator's verdict as AI № 1; routing and the application follow as usual.
      await q(
        `update processing_results set ai1 = $2::jsonb, ai1_at = now(), filter_passed = true, status = 'pending', outcome = null,
           failed_stage = null, rejection_reason = null, error = null, attempts = 0, next_attempt_at = now(), locked_at = null, updated_at = now()
         where message_id = $1`,
        [messageId, JSON.stringify(verdict)],
        client,
      )
      action = 'requeued'
    } else if (!relevant && (isApplication || row.status !== 'done')) {
      await q(
        `update processing_results set ai1 = $2::jsonb, ai1_at = now(), updated_at = now(),
           outcome = case when status = 'done' then 'ai1_rejected' else outcome end,
           failed_stage = case when status = 'done' then 'ai1' else failed_stage end,
           rejection_reason = case when status = 'done' then $3 else rejection_reason end
         where message_id = $1`,
        [messageId, JSON.stringify(verdict), 'Оператор отметил 👎'],
        client,
      )
      if (row.application_id) {
        await q(`update applications set status = 'dismissed' where id = $1`, [row.application_id], client)
        await q(
          `update outgoing_messages set status = 'failed', error = $2, locked_at = null
           where application_id = $1 and status = 'pending' and kind in ('notify', 'reply', 'bot_application', 'bot_edit')`,
          [row.application_id, CANCELLED],
          client,
        )
      }
      if (row.status === 'done') {
        // The bot's own reaction flips to match.
        await q(
          `update outgoing_messages set status = 'pending', attempts = 0, error = null, next_attempt_at = now()
           where message_id = $1 and kind = 'bot_reaction'`,
          [messageId],
          client,
        )
      }
      action = 'dismissed'
    }
  })

  const agreed = aiRelevant === relevant
  await logEvent({
    level: agreed ? 'info' : 'warning',
    type: 'operator_verdict',
    chatId: row.chat_id,
    categoryId: row.category_id,
    messageId,
    summary:
      action === 'requeued'
        ? `Оператор отметил 👍 вопреки AI — сообщение отправлено на создание заявки`
        : action === 'dismissed'
          ? `Оператор отметил 👎 — заявка отклонена, неотправленные сообщения отменены`
          : `Оператор ${relevant ? 'подтвердил заявку' : 'подтвердил отказ'}`,
    details: { aiRelevant, humanRelevant: relevant, by: who },
  })
  return { action, agreed }
}

/** A stored operator verdict for an identical text wins over any cached or fresh AI answer. */
export async function findHumanVerdict(categoryId: ID, textHash: string): Promise<Ai1Result | null> {
  const row = await q1<{ human_relevant: boolean; reacted_by: string | null }>(
    `select human_relevant, reacted_by from ai_feedback where category_id = $1 and text_hash = $2 order by updated_at desc limit 1`,
    [categoryId, textHash],
  )
  if (!row) return null
  return {
    relevant: row.human_relevant,
    confidence: 1,
    reason: `Такой же текст оператор уже отметил ${row.human_relevant ? '👍' : '👎'}`,
    latencyMs: 0,
  }
}
