import bigInt from 'big-integer'
import { Api } from 'telegram'
import { z } from 'zod'
import { hitsStopWord, isStopRequest, normalizeDialog, normalizeReplyRules } from '../category-settings'
import { q, q1 } from '../server/db'
import type { CategoryDialog, CategoryReplyRules, ConversationIntent, ConversationMode, ID } from '../types'
import { generateJson } from './ai-runner'
import { queueDialog } from './delivery'
import type { ClientProvider } from './tg-client'

export const dialogDecisionSchema = z.object({
  action: z
    .enum(['reply', 'handoff', 'stop', 'done'])
    .describe('reply — ответить и продолжить; handoff — клиент готов к сделке, передать коллеге; stop — клиент отказался или просит не писать; done — диалог естественно завершён'),
  intent: z.enum(['none', 'interested', 'buying', 'refused']).describe('Намерение клиента по всей переписке'),
  reply: z.string().describe('Текст следующего сообщения клиенту; пусто для handoff/stop/done'),
  reason: z.string().describe('Коротко: почему выбрано это действие'),
})

export type DialogDecision = z.infer<typeof dialogDecisionSchema> & { text: string }

interface DialogContext {
  conversationId: ID
  applicationId: ID
  accountId: ID
  peerTelegramId: string | null
  peerAccessHash: string | null
  mode: ConversationMode
  aiTurns: number
  categoryId: ID
  categoryName: string
  replyModel: string
  dialog: CategoryDialog
  rules: CategoryReplyRules
  leadText: string
  authorName: string
  chatTitle: string
}

async function loadDialog(conversationId: ID): Promise<DialogContext | null> {
  const r = await q1<Record<string, unknown>>(
    `select cv.id, cv.application_id, cv.account_id, cv.peer_telegram_id, cv.peer_access_hash, cv.mode, cv.ai_turns,
            cat.id as category_id, cat.name as category_name, cat.reply_model, cat.dialog, cat.reply_rules, m.text, m.author_name, c.title
     from conversations cv
     join applications ap on ap.id = cv.application_id
     join categories cat on cat.id = ap.category_id
     join incoming_messages m on m.id = ap.message_id
     join telegram_chats c on c.id = m.chat_id
     where cv.id = $1`,
    [conversationId],
  )
  if (!r) return null
  return {
    conversationId: r.id as ID,
    applicationId: r.application_id as ID,
    accountId: r.account_id as ID,
    peerTelegramId: (r.peer_telegram_id as string | null) ?? null,
    peerAccessHash: (r.peer_access_hash as string | null) ?? null,
    mode: r.mode as ConversationMode,
    aiTurns: Number(r.ai_turns ?? 0),
    categoryId: r.category_id as ID,
    categoryName: String(r.category_name ?? ''),
    replyModel: String(r.reply_model ?? ''),
    dialog: normalizeDialog(r.dialog),
    rules: normalizeReplyRules(r.reply_rules),
    leadText: String(r.text ?? ''),
    authorName: String(r.author_name ?? ''),
    chatTitle: String(r.title ?? ''),
  }
}

/**
 * Called by the poller after new incoming lines are stored. One pending reply per conversation is enough:
 * it reads the whole history at send time, so a burst of client messages gets a single answer.
 */
export async function queueDialogReply(conversationId: ID, triggerMessageId: ID) {
  const ctx = await loadDialog(conversationId)
  if (!ctx || !ctx.dialog.enabled || ctx.mode !== 'auto') return false
  const rows = await q<{ id: ID }>(
    `insert into outgoing_messages (application_id, conversation_message_id, kind, next_attempt_at)
     select $1, $2, 'dialog_reply', now() + make_interval(secs => $3)
     where not exists (
       select 1 from outgoing_messages o join conversation_messages cm on cm.id = o.conversation_message_id
       where o.kind = 'dialog_reply' and cm.conversation_id = $4 and o.status in ('pending', 'sending')
     )
     on conflict (conversation_message_id) where kind = 'dialog_reply' do nothing returning id`,
    [ctx.applicationId, triggerMessageId, ctx.dialog.replyDelaySeconds, conversationId],
  )
  return rows.length > 0
}

function historyText(lines: { direction: 'in' | 'out'; text: string }[]) {
  return lines.map((l) => `${l.direction === 'in' ? 'Клиент' : 'Ты'}: ${l.text.replace(/\s+/g, ' ').slice(0, 800)}`).join('\n')
}

export function fillHandoff(template: string, contact: string) {
  return template.replaceAll('{contact}', contact).trim()
}

/**
 * The decision is made once and stored in the outbox row, so a retry after a Telegram error sends the same text
 * and never pays for a second AI call.
 */
export async function decideDialog(ctx: DialogContext, history: { direction: 'in' | 'out'; text: string }[]): Promise<DialogDecision> {
  const lastIn = [...history].reverse().find((h) => h.direction === 'in')
  const d = ctx.dialog
  if (lastIn && isStopRequest(lastIn.text)) {
    return { action: 'stop', intent: 'refused', reply: '', reason: 'Клиент попросил не писать', text: d.stopMessage.trim() }
  }
  const stopWord = lastIn ? hitsStopWord(lastIn.text, ctx.rules.stopWords) : null
  if (stopWord) {
    return { action: 'stop', intent: 'refused', reply: '', reason: `Стоп-слово категории: «${stopWord}»`, text: d.stopMessage.trim() }
  }
  if (ctx.aiTurns >= d.maxTurns) {
    return d.handoffContact
      ? { action: 'handoff', intent: 'interested', reply: '', reason: `AI отправил ${ctx.aiTurns} сообщений — лимит переписки`, text: d.handoffMessage ? fillHandoff(d.handoffMessage, d.handoffContact) : '' }
      : { action: 'done', intent: 'none', reply: '', reason: `Лимит ${d.maxTurns} сообщений AI исчерпан`, text: '' }
  }
  const out = await generateJson(dialogDecisionSchema, {
    stage: 'dialog',
    categoryId: ctx.categoryId,
    model: d.model || ctx.replyModel,
    fallbackModels: ctx.rules.fallbackModels,
    instructions: `${d.prompt.trim()}

Ты продолжаешь личную переписку с потенциальным клиентом в Telegram от лица исполнителя услуг из категории «${ctx.categoryName}». Первое сообщение уже отправлено.

Как решать:
- reply — клиент задаёт вопросы или ещё не определился: ответь коротко (до 500 символов), на «вы», без ссылок и смайликов, закончи одним вопросом.
- handoff — клиент готов обсуждать заказ предметно (спрашивает цену, сроки, просит созвониться, называет адрес/объём)${d.handoffContact ? '' : '; коллеги для передачи нет, поэтому вместо handoff продолжай reply'}.
- stop — клиент отказался, уже нашёл исполнителя, раздражён или просит не писать.
- done — вопрос исчерпан и клиент попрощался.
Не придумывай цены, сроки и обещания. Не повторяй уже отправленные фразы.`,
    prompt: [
      `Исходная заявка из чата «${ctx.chatTitle}» (автор ${ctx.authorName}):`,
      '"""',
      ctx.leadText.slice(0, 1500),
      '"""',
      '',
      'Переписка (последнее сообщение — снизу):',
      historyText(history.slice(-30)),
    ].join('\n'),
  })
  if (out.action === 'handoff' && !d.handoffContact) return { ...out, action: 'reply', text: out.reply.trim() }
  if (out.action === 'reply') {
    if (!out.reply.trim()) throw new Error('Нейросеть не написала ответ клиенту')
    return { ...out, text: out.reply.trim().replace(/^["«]|["»]$/g, '').slice(0, 1500) }
  }
  if (out.action === 'handoff') return { ...out, text: d.handoffMessage ? fillHandoff(d.handoffMessage, d.handoffContact) : '' }
  if (out.action === 'stop') return { ...out, text: d.stopMessage.trim() }
  return { ...out, text: '' }
}

const MODE_AFTER: Record<DialogDecision['action'], ConversationMode> = { reply: 'auto', handoff: 'handoff', stop: 'stopped', done: 'done' }

const NOTE: Record<Exclude<DialogDecision['action'], 'reply'>, string> = {
  handoff: 'Клиент готов к сделке — переписка передана коллеге',
  stop: 'Клиент попросил не писать — AI остановлен',
  done: 'Диалог завершён — AI больше не отвечает',
}

/** Sends the next AI line of a private dialog (or the handoff / stop message) from the conversation's account. */
export async function sendDialogReply(
  row: { id: ID; body: string | null; conversation_message_id: ID | null },
  provider: ClientProvider,
): Promise<string> {
  const cm = row.conversation_message_id ? await q1<{ conversation_id: ID }>('select conversation_id from conversation_messages where id = $1', [row.conversation_message_id]) : null
  if (!cm) return 'Переписка удалена'
  const ctx = await loadDialog(cm.conversation_id)
  if (!ctx) return 'Переписка удалена'

  let decision: DialogDecision
  if (row.body) decision = JSON.parse(row.body) as DialogDecision
  else {
    if (ctx.mode !== 'auto') return 'Переписку уже ведёт человек или она остановлена — AI не отвечает'
    if (!ctx.dialog.enabled) return 'Многошаговая переписка в категории выключена'
    const history = await q<{ direction: 'in' | 'out'; text: string }>(
      'select direction, text from conversation_messages where conversation_id = $1 order by created_at, telegram_message_id',
      [ctx.conversationId],
    )
    decision = await decideDialog(ctx, history)
    await q('update outgoing_messages set body = $2 where id = $1', [row.id, JSON.stringify(decision)])
  }

  if (decision.text) {
    if (!ctx.peerTelegramId || !ctx.peerAccessHash) throw new Error('Нет доступа к ЛС клиента — переписку можно продолжить только вручную')
    const { client } = await provider(ctx.accountId)
    const peer = new Api.InputPeerUser({ userId: bigInt(ctx.peerTelegramId), accessHash: bigInt(ctx.peerAccessHash) })
    const sent = await client.sendMessage(peer, { message: decision.text })
    const msg = await q1<{ id: ID }>(
      `insert into conversation_messages (conversation_id, direction, telegram_message_id, text) values ($1, 'out', $2, $3)
       on conflict (conversation_id, telegram_message_id) do nothing returning id`,
      [ctx.conversationId, sent?.id ?? null, decision.text],
    )
    if (sent?.id) await q('update conversations set last_message_id = greatest(last_message_id, $2) where id = $1', [ctx.conversationId, sent.id])
    if (msg) await queueDialog(msg.id, ctx.applicationId)
  }

  const mode = MODE_AFTER[decision.action]
  await q(
    `update conversations set ai_turns = ai_turns + $2, intent = $3, mode = $4,
       mode_reason = case when $4 = 'auto' then mode_reason else $5 end,
       mode_changed_at = case when $4 = mode then mode_changed_at else now() end
     where id = $1`,
    [ctx.conversationId, decision.action === 'reply' ? 1 : 0, decision.intent as ConversationIntent, mode, decision.reason.slice(0, 300)],
  )
  if (decision.action !== 'reply' && row.conversation_message_id) {
    const note = [
      `${NOTE[decision.action]}${decision.action === 'handoff' && ctx.dialog.handoffContact ? `: ${ctx.dialog.handoffContact}` : ''}`,
      `Клиент: ${ctx.authorName}`,
      `Намерение: ${INTENT_LABEL[decision.intent]}`,
      `Причина: ${decision.reason}`,
    ].join('\n')
    await q(
      `insert into outgoing_messages (application_id, conversation_message_id, kind, body)
       select ap.id, $2, 'bot_dialog_event', $3 from applications ap join categories cat on cat.id = ap.category_id
       where ap.id = $1 and coalesce(nullif(cat.bot_replies_chat, ''), cat.bot_chat_id) <> ''
       on conflict (conversation_message_id) where kind = 'bot_dialog_event' do nothing`,
      [ctx.applicationId, row.conversation_message_id, note],
    )
  }
  const what = { reply: 'AI ответил клиенту', handoff: 'Клиент передан коллеге', stop: 'Клиент попросил не писать — переписка остановлена', done: 'Диалог завершён' }[decision.action]
  return `${what}${decision.text && decision.action !== 'reply' ? ' (с сообщением клиенту)' : ''}`
}

export const INTENT_LABEL: Record<ConversationIntent, string> = { none: 'не определено', interested: 'интересуется', buying: 'готов купить', refused: 'отказ' }
