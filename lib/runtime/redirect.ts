import bigInt from 'big-integer'
import { Api } from 'telegram'
import { z } from 'zod'
import { hitsStopWord, isStopRequest, normalizeReplyRules } from '../category-settings'
import { normalizeThread } from '../pipeline/thread'
import { q, q1 } from '../server/db'
import type { ID } from '../types'
import { generateJson, writeReply } from './ai-runner'
import { FinalDeliveryError, fillReply, type OutboxRow, passReplyCheck, queueDialog } from './delivery'
import { errorText } from './events'
import { type ClientProvider, inputPeerFor } from './tg-client'

const POLL_EVERY_SECONDS = 60

function describe(m: Api.Message) {
  if (m.message?.trim()) return m.message
  if (m.media) return '[Вложение]'
  return '[Сообщение без текста]'
}

/**
 * Watches the spammer's chat replies for an answer from the lead's author. An answer queues a `spam_redirect`:
 * the spammer posts a short handoff line in the chat and a sender opens the DM. Only categories with the redirect on
 * are polled, so chats of other categories cost nothing.
 */
export async function pollChatReplies(provider: ClientProvider, opts: { deadline: number; limit?: number }) {
  const due = await q<{
    id: ID
    application_id: ID
    account_id: ID
    chat_reply_to: string
    last_message_id: string
    author_telegram_id: string
    src_telegram_id: string
    reply_rules: unknown
  }>(
    `select cv.id, cv.application_id, cv.account_id, cv.chat_reply_to::text, cv.last_message_id::text,
            m.author_telegram_id, src.telegram_id as src_telegram_id, cat.reply_rules
     from conversations cv
     join applications ap on ap.id = cv.application_id
     join categories cat on cat.id = ap.category_id
     join incoming_messages m on m.id = ap.message_id
     join telegram_chats src on src.id = m.chat_id
     join telegram_accounts acc on acc.id = cv.account_id
     where cv.kind = 'chat' and cv.mode = 'auto' and cv.active_until > now() and cv.chat_reply_to is not null
       and m.author_telegram_id is not null
       and coalesce((cat.reply_rules->'redirect'->>'enabled')::boolean, false)
       and acc.session_encrypted is not null and acc.status = 'active'
       and (cv.last_polled_at is null or cv.last_polled_at < now() - make_interval(secs => $1))
     order by cv.last_polled_at nulls first
     limit $2`,
    [POLL_EVERY_SECONDS, opts.limit ?? 20],
  )
  let redirects = 0
  const errors: string[] = []
  for (const cv of due) {
    if (Date.now() > opts.deadline) break
    await q('update conversations set last_polled_at = now() where id = $1', [cv.id])
    try {
      const chat = await q1<{ telegram_id: string; access_hash: string | null }>(
        `select telegram_id, access_hash from telegram_chats where account_id = $1 and telegram_id = $2 order by (status = 'active') desc limit 1`,
        [cv.account_id, cv.src_telegram_id],
      )
      if (!chat) continue
      const { client } = await provider(cv.account_id)
      const replyTo = Number(cv.chat_reply_to)
      const messages = await client.getMessages(inputPeerFor(chat), { minId: Number(cv.last_message_id), limit: 100 })
      const fresh = messages.filter((m): m is Api.Message => m instanceof Api.Message).sort((a, b) => a.id - b.id)
      let maxId = Number(cv.last_message_id)
      for (const m of fresh) maxId = Math.max(maxId, m.id)
      const answer = fresh.find(
        (m) => !m.out && m.replyTo instanceof Api.MessageReplyHeader && m.replyTo.replyToMsgId === replyTo && m.senderId?.toString() === cv.author_telegram_id,
      )
      if (answer) {
        const text = describe(answer)
        const line = await q1<{ id: ID }>(
          `insert into conversation_messages (conversation_id, direction, telegram_message_id, text, created_at)
           values ($1, 'in', $2, $3, to_timestamp($4)) on conflict (conversation_id, telegram_message_id) do nothing returning id`,
          [cv.id, answer.id, text, answer.date],
        )
        if (line) {
          await queueDialog(line.id, cv.application_id)
          const rules = normalizeReplyRules(cv.reply_rules)
          const stop = isStopRequest(text) || hitsStopWord(text, rules.stopWords)
          if (stop) {
            await q(
              `update conversations set mode = 'stopped', intent = 'refused', mode_reason = $2, mode_changed_at = now() where id = $1`,
              [cv.id, 'Автор ответил в чате отказом — лид не передаётся'],
            )
          } else {
            const queued = await q(
              `insert into outgoing_messages (application_id, conversation_message_id, kind) values ($1, $2, 'spam_redirect')
               on conflict (conversation_message_id) where kind = 'spam_redirect' do nothing returning id`,
              [cv.application_id, line.id],
            )
            if (queued.length) redirects++
          }
        }
      }
      if (maxId > Number(cv.last_message_id)) {
        await q(`update conversations set last_message_id = $2 where id = $1`, [cv.id, maxId])
      }
    } catch (err) {
      errors.push(`Ответы в чате ${cv.id.slice(0, 8)}: ${errorText(err)}`)
    }
  }
  return { redirects, errors }
}

interface RedirectState {
  chatText?: string
  chatDone?: boolean
  dmText?: string
  senderId?: ID
}

const handoffSchema = z.object({ text: z.string().describe('Текст одного служебного сообщения клиенту') })

async function saveState(rowId: ID, state: RedirectState) {
  await q('update outgoing_messages set body = $2 where id = $1', [rowId, JSON.stringify(state)])
}

/**
 * Two steps, each recorded in the outbox body so a retry never repeats a finished one: the handoff line in the chat
 * from the spammer, then the first DM from a sender. The conversation then becomes a private one with the sender, so
 * the usual DM polling and AI dialog pick it up.
 */
export async function sendSpamRedirect(row: OutboxRow, provider: ClientProvider): Promise<string> {
  const rules = normalizeReplyRules(row.reply_rules)
  if (!rules.redirect.enabled) return 'Передача лида выключена в категории'
  if (!row.application_id || !row.category_id) return 'Заявка удалена'
  const conv = await q1<{ id: ID; account_id: ID; kind: string; mode: string }>(
    'select id, account_id, kind, mode from conversations where application_id = $1',
    [row.application_id],
  )
  if (!conv) return 'Переписка удалена'
  if (conv.kind !== 'chat') return 'Лид уже передан сендеру'
  if (conv.mode !== 'auto') return 'Переписку ведёт человек — лид не передаётся автоматически'
  const cat = await q1<{ reply_mode: string; reply_template: string; reply_prompt: string; reply_model: string; reply_test_mode: boolean }>(
    'select reply_mode, reply_template, reply_prompt, reply_model, reply_test_mode from categories where id = $1',
    [row.category_id],
  )
  if (!cat) return 'Категория удалена'
  if (cat.reply_test_mode) return 'Тестовый режим категории — лид не передавался'
  const trigger = row.conversation_message_id
    ? await q1<{ telegram_message_id: string; text: string }>('select telegram_message_id::text, text from conversation_messages where id = $1', [row.conversation_message_id])
    : null
  if (!trigger) return 'Ответ автора удалён'

  const state: RedirectState = row.body ? (JSON.parse(row.body) as RedirectState) : {}

  if (!state.chatDone) {
    if (state.chatText === undefined) {
      state.chatText =
        rules.redirect.mode === 'ai'
          ? (
              await generateJson(handoffSchema, {
                stage: 'reply',
                categoryId: row.category_id,
                model: row.reply_model ?? '',
                fallbackModels: rules.fallbackModels,
                instructions: `${rules.redirect.prompt.trim()}\n\nСообщение уйдёт ответом автору в общий чат «${row.src_title}». До 300 символов, без ссылок.`,
                prompt: [`Автор: ${row.author_name}`, `Его исходное сообщение: ${row.text.slice(0, 800)}`, `Его ответ в чате: ${trigger.text.slice(0, 500)}`].join('\n'),
              })
            ).text.trim()
          : fillReply(rules.redirect.template, row)
      await saveState(row.id, state)
    }
    if (state.chatText) {
      const chat = await q1<{ telegram_id: string; access_hash: string | null }>(
        `select telegram_id, access_hash from telegram_chats where account_id = $1 and telegram_id = $2 order by (status = 'active') desc limit 1`,
        [conv.account_id, row.src_telegram_id],
      )
      if (!chat) throw new Error('Чаттер больше не состоит в чате — служебное сообщение отправить некуда')
      const { client } = await provider(conv.account_id)
      const sent = await client.sendMessage(inputPeerFor(chat), { message: state.chatText, replyTo: Number(trigger.telegram_message_id) })
      const line = await q1<{ id: ID }>(
        `insert into conversation_messages (conversation_id, direction, telegram_message_id, text) values ($1, 'out', $2, $3)
         on conflict (conversation_id, telegram_message_id) do nothing returning id`,
        [conv.id, sent?.id ?? null, state.chatText],
      )
      if (line) await queueDialog(line.id, row.application_id)
    }
    state.chatDone = true
    await saveState(row.id, state)
  }

  const sender = await pickSender(row, state.senderId)
  if (state.senderId !== sender.accountId) {
    state.senderId = sender.accountId
    await saveState(row.id, state)
  }
  if (!state.dmText) {
    state.dmText = await senderText(row, cat, rules, trigger.text)
    await saveState(row.id, state)
  }

  const { client } = await provider(sender.accountId)
  let peer: Api.TypeInputPeer
  if (row.author_username) peer = await client.getInputEntity(row.author_username)
  else if (sender.chat && row.src_telegram_id.startsWith('-100') && row.author_telegram_id) {
    peer = new Api.InputPeerUserFromMessage({ peer: inputPeerFor(sender.chat), msgId: Number(trigger.telegram_message_id), userId: bigInt(row.author_telegram_id) })
  } else {
    throw new FinalDeliveryError('У автора нет @username, а сендеры не состоят в его чате — написать в ЛС некому')
  }
  const sent = await client.sendMessage(peer, { message: state.dmText })
  let accessHash: string | null = null
  if (peer instanceof Api.InputPeerUser) accessHash = peer.accessHash.toString()
  else {
    const user = await client.getEntity(peer).catch(() => null)
    if (user instanceof Api.User && user.accessHash) accessHash = user.accessHash.toString()
  }
  await q(
    `update conversations set kind = 'private', account_id = $2, peer_telegram_id = $3, peer_access_hash = $4, last_message_id = $5,
       chat_reply_to = null, ai_turns = 0, active_until = now() + interval '7 days', mode_reason = 'Лид передан от чаттера сендеру', mode_changed_at = now()
     where id = $1`,
    [conv.id, sender.accountId, row.author_telegram_id, accessHash, sent?.id ?? 0],
  )
  const line = await q1<{ id: ID }>(
    `insert into conversation_messages (conversation_id, direction, telegram_message_id, text) values ($1, 'out', $2, $3)
     on conflict (conversation_id, telegram_message_id) do nothing returning id`,
    [conv.id, sent?.id ?? null, state.dmText],
  )
  if (line) await queueDialog(line.id, row.application_id)
  await q(`update category_accounts set last_used_at = now() where category_id = $1 and account_id = $2 and role = 'sender'`, [row.category_id, sender.accountId])
  await q('update outgoing_messages set sender_account_id = $2 where id = $1', [row.id, sender.accountId])
  return `Чаттер передал лида: ${sender.accountName} написал в ЛС ${row.author_username ? `@${row.author_username}` : row.author_name}`
}

/** Least recently used active sender; a retry keeps the one already chosen so the DM text stays consistent. */
async function pickSender(row: OutboxRow, preferred?: ID) {
  const rows = await q<{ account_id: ID; display_name: string; chat_telegram_id: string | null; chat_access_hash: string | null }>(
    `select ca.account_id, acc.display_name, ch.telegram_id as chat_telegram_id, ch.access_hash as chat_access_hash
     from category_accounts ca
     join telegram_accounts acc on acc.id = ca.account_id
     left join telegram_chats ch on ch.account_id = ca.account_id and ch.telegram_id = $2 and ch.status in ('active', 'stopped')
     where ca.category_id = $1 and ca.role = 'sender' and acc.status = 'active' and acc.session_encrypted is not null
     order by (ca.account_id = $3) desc, ca.last_used_at nulls first, ca.created_at`,
    [row.category_id, row.src_telegram_id, preferred ?? null],
  )
  const usable = rows.filter((r) => row.author_username || r.chat_telegram_id)
  if (!rows.length) throw new FinalDeliveryError('В категории нет активных сендеров — передавать лида некому')
  if (!usable.length) throw new FinalDeliveryError('У автора нет @username, а сендеры не состоят в его чате — написать в ЛС некому')
  const r = usable[0]
  return {
    accountId: r.account_id,
    accountName: r.display_name,
    chat: r.chat_telegram_id ? { telegram_id: r.chat_telegram_id, access_hash: r.chat_access_hash } : null,
  }
}

async function senderText(
  row: OutboxRow,
  cat: { reply_mode: string; reply_template: string; reply_prompt: string; reply_model: string },
  rules: ReturnType<typeof normalizeReplyRules>,
  chatAnswer: string,
) {
  if (cat.reply_mode !== 'ai') {
    const text = fillReply(cat.reply_template, row)
    if (!text) throw new FinalDeliveryError('Шаблон ответа сендера пуст')
    return text
  }
  if (!cat.reply_prompt.trim()) throw new FinalDeliveryError('В категории не задан промпт ответа сендера')
  const prompt = `${cat.reply_prompt.trim()}

Контекст: автор уже ответил коллеге в общем чате «${row.src_title}»: «${chatAnswer.slice(0, 500)}». Коллега предупредил, что ты напишешь в личные сообщения. Продолжи разговор с учётом этого ответа.`
  const write = (feedback?: string) =>
    writeReply({
      prompt,
      model: cat.reply_model,
      fallbackModels: rules.fallbackModels,
      message: row.text,
      authorName: row.author_name,
      chatTitle: row.src_title,
      categoryName: row.category_name ?? '',
      destination: 'private',
      thread: normalizeThread(row.thread),
      feedback,
    })
  return passReplyCheck(rules, row.category_id, row.text, 'private', await write(), write)
}
