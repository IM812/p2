import type { MessageThread, ThreadMessage } from '../types'

/** Neighbouring messages fed to the AI and the lead card. */
export const THREAD_SIZE = 4
/** Older messages are a different conversation. */
export const THREAD_WINDOW_MINUTES = 60
/** Below this length a message usually only makes sense together with what came before it. */
export const SHORT_MESSAGE_CHARS = 120

const oneLine = (text: string, max: number) => {
  const flat = text.replace(/\s+/g, ' ').trim()
  return flat.length > max ? `${flat.slice(0, max)}…` : flat
}

export function hasThread(t: MessageThread | null | undefined): t is MessageThread {
  return !!t && (!!t.replyTo || t.before.length > 0)
}

/** Context makes the verdict, so a cached verdict for the same short text from another conversation can't be reused. */
export function contextDependent(text: string, t: MessageThread | null | undefined) {
  return hasThread(t) && (!!t.replyTo || text.trim().length < SHORT_MESSAGE_CHARS)
}

function line(m: ThreadMessage, max: number) {
  return `${m.author || 'Без имени'}${m.sameAuthor ? ' (автор сообщения)' : ''}: ${oneLine(m.text, max)}`
}

/** Prompt section placed before the evaluated message. Empty when there is no context. */
export function threadPrompt(t: MessageThread | null | undefined) {
  if (!hasThread(t)) return ''
  const parts = ['Контекст переписки — только чтобы понять смысл. Оценивай последнее сообщение, а не контекст.']
  if (t.before.length) parts.push('Предыдущие сообщения в чате (старые сверху):', ...t.before.map((m) => `- ${line(m, 400)}`))
  if (t.replyTo) parts.push('Оцениваемое сообщение — ответ на:', `> ${line(t.replyTo, 600)}`)
  return `${parts.join('\n')}\n\n`
}

/** Compact lines for the manager's Telegram card. */
export function threadCardLines(t: MessageThread | null | undefined, max = 200) {
  if (!hasThread(t)) return []
  const out: string[] = []
  if (t.replyTo) out.push('В ответ на:', `> ${line(t.replyTo, max)}`)
  if (t.before.length) out.push(...(out.length ? [''] : []), 'До этого в чате:', ...t.before.map((m) => `• ${line(m, max)}`))
  return out
}

export function normalizeThread(raw: unknown): MessageThread | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const msg = (v: unknown): ThreadMessage | null => {
    if (!v || typeof v !== 'object') return null
    const m = v as Record<string, unknown>
    const text = typeof m.text === 'string' ? m.text : ''
    if (!text.trim()) return null
    return { author: typeof m.author === 'string' ? m.author : '', text, sameAuthor: m.sameAuthor === true }
  }
  const before = Array.isArray(r.before) ? r.before.map(msg).filter((m): m is ThreadMessage => !!m) : []
  return { replyTo: msg(r.replyTo), before }
}
