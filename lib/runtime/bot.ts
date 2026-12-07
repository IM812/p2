/** Telegram Bot API error with the fields needed for retries. */
export class BotApiError extends Error {
  constructor(
    message: string,
    public code: number,
    public retryAfter: number | null,
    /** Set when a basic group became a supergroup: Telegram returns the new -100… ID. */
    public migrateTo: number | null = null,
    /** The chat the failed request was addressed to. */
    public chatId: string | null = null,
  ) {
    super(message)
    this.name = 'BotApiError'
  }
}

export const BOT_TOKEN_RE = /^\d{5,15}:[\w-]{30,}$/

const ERROR_HINTS: [RegExp, string][] = [
  [/chat not found/i, 'Группа не найдена — проверьте ID и что бот добавлен в группу'],
  [/bot was kicked/i, 'Бота исключили из группы'],
  [/not enough rights/i, 'У бота нет прав писать в группу'],
  [/message thread not found/i, 'Топик не найден — проверьте ID топика'],
  [/TOPIC_CLOSED/i, 'Топик закрыт'],
  [/Unauthorized/i, 'Токен бота недействителен'],
  [/REACTION_INVALID/i, 'Реакция запрещена в группе — разрешите 👍 и 👎 в настройках реакций группы'],
  [/message to react not found|MESSAGE_ID_INVALID/i, 'Сообщение бота в группе удалено — реакцию поставить некуда'],
  [/group chat was upgraded to a supergroup/i, 'Группа стала супергруппой — укажите новый ID (начинается с -100)'],
]

function explain(description: string) {
  return ERROR_HINTS.find(([re]) => re.test(description))?.[1] ?? description
}

const CONNECT_FAILURES = new Set(['ETIMEDOUT', 'ECONNREFUSED', 'ENETUNREACH', 'EHOSTUNREACH', 'EAI_AGAIN', 'UND_ERR_CONNECT_TIMEOUT'])
const CONNECT_ATTEMPTS = 3

/** True only when the TCP connection was never established, so repeating the request cannot duplicate a message. */
function failedToConnect(err: unknown) {
  const cause = err instanceof Error ? (err.cause as { code?: string; errors?: { code?: string }[] } | undefined) : undefined
  if (!cause) return false
  if (cause.code && CONNECT_FAILURES.has(cause.code)) return true
  return !!cause.errors?.length && cause.errors.every((e) => !!e.code && CONNECT_FAILURES.has(e.code))
}

export async function botCall<T>(token: string, method: string, params: Record<string, unknown>, timeoutMs = 15_000): Promise<T> {
  let res: Response | undefined
  for (let attempt = 1; !res; attempt++) {
    try {
      res = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(params),
        signal: AbortSignal.timeout(timeoutMs),
      })
    } catch (err) {
      // Some VPS routes drop a share of connections to api.telegram.org; a fresh attempt usually gets through.
      if (attempt < CONNECT_ATTEMPTS && failedToConnect(err)) continue
      throw new BotApiError(`Нет связи с api.telegram.org: ${err instanceof Error ? err.message : String(err)}`, 0, null)
    }
  }
  const json = (await res.json().catch(() => null)) as { ok: boolean; result?: T; description?: string; error_code?: number; parameters?: { retry_after?: number; migrate_to_chat_id?: number } } | null
  if (json?.ok) return json.result as T
  const description = json?.description ?? `HTTP ${res.status}`
  throw new BotApiError(
    explain(description),
    json?.error_code ?? res.status,
    json?.parameters?.retry_after ?? null,
    json?.parameters?.migrate_to_chat_id ?? null,
    params.chat_id == null ? null : String(params.chat_id),
  )
}

/** Uploads a file (Telegram allows up to 50 MB for bots). Multipart, so it cannot go through botCall's JSON body. */
export async function botSendDocument(token: string, chatId: string | number, file: { name: string; data: Uint8Array; mime?: string }, caption?: string) {
  const form = new FormData()
  form.set('chat_id', String(chatId))
  if (caption) form.set('caption', caption.slice(0, 1000))
  form.set('document', new Blob([file.data as BlobPart], { type: file.mime ?? 'application/octet-stream' }), file.name)
  let res: Response | undefined
  for (let attempt = 1; !res; attempt++) {
    try {
      res = await fetch(`https://api.telegram.org/bot${token}/sendDocument`, { method: 'POST', body: form, signal: AbortSignal.timeout(120_000) })
    } catch (err) {
      if (attempt < CONNECT_ATTEMPTS && failedToConnect(err)) continue
      throw new BotApiError(`Нет связи с api.telegram.org: ${err instanceof Error ? err.message : String(err)}`, 0, null)
    }
  }
  const json = (await res.json().catch(() => null)) as { ok: boolean; description?: string; error_code?: number } | null
  if (json?.ok) return
  throw new BotApiError(explain(json?.description ?? `HTTP ${res.status}`), json?.error_code ?? res.status, null, null, String(chatId))
}

export interface BotTarget {
  chatId: string
  topicId: number | null
}

export interface BotButton {
  text: string
  url: string
}

export const escapeHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

/** Plain-text version of a message written with the <b>/<i>/<code> tags botSend accepts in html mode. */
export const stripHtml = (s: string) => s.replace(/<[^>]+>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')

/** In html mode a long text is cut at a line break, so a tag is never left open. */
function clip(text: string, html: boolean) {
  if (text.length <= 4000) return text
  if (!html) return `${text.slice(0, 4000)}…`
  const cut = text.slice(0, 3900)
  return `${cut.slice(0, cut.lastIndexOf('\n'))}\n…`
}

export async function botSend(token: string, target: BotTarget, text: string, buttons: BotButton[] = [], opts: { replyTo?: number; html?: boolean } = {}) {
  return botCall<{ message_id: number }>(token, 'sendMessage', {
  ...(opts.html ? { parse_mode: 'HTML' } : {}),
  chat_id: target.chatId,
  ...(target.topicId ? { message_thread_id: target.topicId } : {}),
  // If the quoted card was deleted, the message is still delivered — just without the quote.
  ...(opts.replyTo ? { reply_parameters: { message_id: opts.replyTo, allow_sending_without_reply: true } } : {}),
    text: clip(text, !!opts.html),
    link_preview_options: { is_disabled: true },
    ...(buttons.length ? { reply_markup: { inline_keyboard: [buttons.map((b) => ({ text: b.text, url: b.url }))] } } : {}),
  })
}

/** Pins a message silently; needs the "pin messages" right in the group. */
export async function botPin(token: string, target: BotTarget, messageId: number) {
  return botCall<true>(token, 'pinChatMessage', { chat_id: target.chatId, message_id: messageId, disable_notification: true })
}

export async function botUnpin(token: string, target: BotTarget, messageId: number) {
  return botCall<true>(token, 'unpinChatMessage', { chat_id: target.chatId, message_id: messageId })
}

export async function botReact(token: string, chatId: string, messageId: number, emoji: string) {
  return botCall<true>(token, 'setMessageReaction', { chat_id: chatId, message_id: messageId, reaction: [{ type: 'emoji', emoji }] })
}

export async function botIdentity(token: string) {
  return botCall<{ id: number; username: string; first_name: string }>(token, 'getMe', {}, 8_000)
}

/** Group ID as Telegram shows it: -100… for supergroups, -… for basic groups. */
export const CHAT_ID_RE = /^-?\d{5,20}$/
