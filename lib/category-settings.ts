import type { CategoryChatActivity, CategoryDialog, CategoryReplyRules, CategorySchedule } from './types'

export const DEFAULT_SCHEDULE: CategorySchedule = { enabled: false, days: [1, 2, 3, 4, 5, 6, 7], from: '09:00', to: '21:00', outside: 'defer' }

export const DEFAULT_DIALOG: CategoryDialog = {
  enabled: false,
  prompt: '',
  model: '',
  maxTurns: 5,
  replyDelaySeconds: 60,
  handoffContact: '',
  handoffMessage: 'Передаю вас коллеге — {contact}, он ответит по деталям.',
  stopMessage: 'Понял вас, больше не беспокою. Хорошего дня!',
}

const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/

export const isTime = (v: unknown): v is string => typeof v === 'string' && TIME_RE.test(v)

const minutesOf = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5))

export function normalizeSchedule(raw: unknown): CategorySchedule {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Partial<CategorySchedule>
  const days = Array.isArray(r.days) ? [...new Set(r.days.map(Number).filter((d) => Number.isInteger(d) && d >= 1 && d <= 7))].sort() : DEFAULT_SCHEDULE.days
  return {
    enabled: !!r.enabled,
    days: days.length ? days : DEFAULT_SCHEDULE.days,
    from: isTime(r.from) ? r.from : DEFAULT_SCHEDULE.from,
    to: isTime(r.to) ? r.to : DEFAULT_SCHEDULE.to,
    outside: r.outside === 'skip' ? 'skip' : 'defer',
  }
}

const clampInt = (v: unknown, min: number, max: number, fallback: number) => {
  const n = Number(v)
  return Number.isInteger(n) ? Math.min(max, Math.max(min, n)) : fallback
}

export function normalizeDialog(raw: unknown): CategoryDialog {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Partial<CategoryDialog>
  const str = (v: unknown, fallback: string, max: number) => (typeof v === 'string' ? v.slice(0, max) : fallback)
  return {
    enabled: !!r.enabled,
    prompt: str(r.prompt, DEFAULT_DIALOG.prompt, 8000),
    model: str(r.model, '', 120).trim(),
    maxTurns: clampInt(r.maxTurns, 1, 30, DEFAULT_DIALOG.maxTurns),
    replyDelaySeconds: clampInt(r.replyDelaySeconds, 0, 3600, DEFAULT_DIALOG.replyDelaySeconds),
    handoffContact: str(r.handoffContact, '', 100).trim(),
    handoffMessage: str(r.handoffMessage, DEFAULT_DIALOG.handoffMessage, 1000),
    stopMessage: str(r.stopMessage, DEFAULT_DIALOG.stopMessage, 1000),
  }
}

export const DEFAULT_CHAT_ACTIVITY: CategoryChatActivity = {
  enabled: false,
  prompt: '',
  model: '',
  chatIds: [],
  perAccountPerDay: 10,
  perChatPerDay: 2,
  accountGapMinutes: 45,
  chatGapMinutes: 180,
  freshMinutes: 120,
  reportChatId: '',
}

export function normalizeChatActivity(raw: unknown): CategoryChatActivity {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Partial<CategoryChatActivity>
  const d = DEFAULT_CHAT_ACTIVITY
  const chatIds = Array.isArray(r.chatIds) ? [...new Set(r.chatIds.map((v) => String(v).trim()).filter((v) => /^-?\d{5,20}$/.test(v)))].slice(0, 1000) : []
  return {
    enabled: !!r.enabled,
    prompt: typeof r.prompt === 'string' ? r.prompt.slice(0, 8000) : '',
    model: typeof r.model === 'string' ? r.model.slice(0, 120).trim() : '',
    chatIds,
    perAccountPerDay: clampInt(r.perAccountPerDay, 1, 100, d.perAccountPerDay),
    perChatPerDay: clampInt(r.perChatPerDay, 1, 50, d.perChatPerDay),
    accountGapMinutes: clampInt(r.accountGapMinutes, 5, 1440, d.accountGapMinutes),
    chatGapMinutes: clampInt(r.chatGapMinutes, 10, 2880, d.chatGapMinutes),
    freshMinutes: clampInt(r.freshMinutes, 10, 1440, d.freshMinutes),
    reportChatId: typeof r.reportChatId === 'string' && /^-?\d{5,20}$/.test(r.reportChatId.trim()) ? r.reportChatId.trim() : '',
  }
}

export const DEFAULT_REPLY_RULES: CategoryReplyRules = {
  senderCheckPrompt: '',
  spammerCheckPrompt: '',
  checkModel: '',
  onCheckFail: 'regenerate',
  fallbackModels: [],
  dailyReplyLimit: 0,
  stopWords: [],
  redirect: {
    enabled: false,
    mode: 'template',
    template: '{first_name}, спасибо за ответ! Сейчас напишет коллега в личные сообщения — он расскажет подробнее.',
    prompt: 'Сгенерируй вежливое короткое служебное сообщение для клиента: с ним сейчас свяжется коллега в личных сообщениях. Деловой стиль, без смайликов.',
  },
}

const MODEL_ID_RE = /^[a-z0-9][a-z0-9._-]*\/[a-z0-9][a-z0-9._:-]*$/i

export function normalizeReplyRules(raw: unknown): CategoryReplyRules {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Partial<CategoryReplyRules>
  const str = (v: unknown, fallback: string, max: number) => (typeof v === 'string' ? v.slice(0, max) : fallback)
  const rd = (r.redirect && typeof r.redirect === 'object' ? r.redirect : {}) as Partial<CategoryReplyRules['redirect']>
  const words = Array.isArray(r.stopWords) ? r.stopWords : []
  const models = Array.isArray(r.fallbackModels) ? r.fallbackModels : []
  return {
    senderCheckPrompt: str(r.senderCheckPrompt, '', 4000),
    spammerCheckPrompt: str(r.spammerCheckPrompt, '', 4000),
    checkModel: str(r.checkModel, '', 120).trim(),
    onCheckFail: r.onCheckFail === 'skip' ? 'skip' : 'regenerate',
    fallbackModels: [...new Set(models.map((m) => String(m).trim()).filter((m) => MODEL_ID_RE.test(m)))].slice(0, 5),
    dailyReplyLimit: clampInt(r.dailyReplyLimit, 0, 100_000, 0),
    stopWords: [...new Set(words.map((w) => String(w).trim().toLowerCase().replace(/ё/g, 'е')).filter(Boolean))].slice(0, 200),
    redirect: {
      enabled: !!rd.enabled,
      mode: rd.mode === 'ai' ? 'ai' : 'template',
      template: str(rd.template, DEFAULT_REPLY_RULES.redirect.template, 1000),
      prompt: str(rd.prompt, DEFAULT_REPLY_RULES.redirect.prompt, 4000),
    },
  }
}

/** Category stop words match as whole words or phrases, case- and ё-insensitive. */
export function hitsStopWord(text: string, words: string[]) {
  if (!words.length) return null
  const t = ` ${text.toLowerCase().replace(/ё/g, 'е').replace(/[^\p{L}\p{N}]+/gu, ' ')} `
  return words.find((w) => t.includes(` ${w.replace(/[^\p{L}\p{N}]+/gu, ' ').trim()} `)) ?? null
}

/** Local weekday (1 = Monday) and minutes since midnight in the given IANA time zone. */
export function localClock(at: Date, timeZone: string) {
  let parts: Intl.DateTimeFormatPart[]
  try {
    parts = new Intl.DateTimeFormat('en-GB', { timeZone, weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(at)
  } catch {
    parts = new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(at)
  }
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? ''
  const day = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].indexOf(get('weekday')) + 1
  return { day, minutes: Number(get('hour')) * 60 + Number(get('minute')) }
}

/**
 * True when the category works at `at`. An overnight window (22:00–06:00) belongs to the day it starts on,
 * so Friday 22:00–Saturday 06:00 is open when Friday is a working day.
 */
export function isWithinSchedule(s: CategorySchedule, timeZone: string, at: Date = new Date()) {
  if (!s.enabled) return true
  const { day, minutes } = localClock(at, timeZone)
  const from = minutesOf(s.from)
  const to = minutesOf(s.to)
  if (from === to) return s.days.includes(day)
  if (from < to) return s.days.includes(day) && minutes >= from && minutes < to
  const yesterday = day === 1 ? 7 : day - 1
  return (s.days.includes(day) && minutes >= from) || (s.days.includes(yesterday) && minutes < to)
}

/** Next moment the window opens (5-minute precision), or null when the schedule never opens. */
export function nextScheduleOpening(s: CategorySchedule, timeZone: string, from: Date = new Date()) {
  if (isWithinSchedule(s, timeZone, from)) return from
  const step = 5 * 60_000
  const start = Math.ceil(from.getTime() / step) * step
  for (let t = start; t < from.getTime() + 8 * 86_400_000; t += step) {
    if (isWithinSchedule(s, timeZone, new Date(t))) return new Date(t)
  }
  return null
}

export const WEEKDAYS = [
  { value: 1, short: 'Пн' },
  { value: 2, short: 'Вт' },
  { value: 3, short: 'Ср' },
  { value: 4, short: 'Чт' },
  { value: 5, short: 'Пт' },
  { value: 6, short: 'Сб' },
  { value: 7, short: 'Вс' },
]

export function describeSchedule(s: CategorySchedule) {
  if (!s.enabled) return 'Круглосуточно'
  const days = s.days.length === 7 ? 'ежедневно' : s.days.map((d) => WEEKDAYS[d - 1].short).join(', ')
  return `${days}, ${s.from}–${s.to}`
}

/** Phrases that mean "stop writing to me"; checked before the AI so a refusal is never argued with. */
const STOP_RE = /(^|[^\p{L}])(стоп|отстаньте|отстань|не пиши(те)?|не беспокойте|отпишитесь|хватит писать|спам|заблокирую|в бан|unsubscribe)([^\p{L}]|$)/iu

export function isStopRequest(text: string) {
  return STOP_RE.test(text.toLowerCase().replace(/ё/g, 'е'))
}
