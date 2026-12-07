import type { ID } from './types'

/** Сортировка и анализ лидов: отдельные промпты на каждый признак и поиск пар продавец/покупатель. */
export interface LeadAnalysisSettings {
  enabled: boolean
  /** '' — модель по умолчанию. */
  model: string
  buyPrompt: string
  callPrompt: string
  irrelevantPrompt: string
  /** Проверка отношения сообщения к теме категории (0–100). */
  relevancePrompt: string
  /** Ниже этого порога заявка считается неактуальной; 0 — не учитывать. */
  minRelevance: number
  autoDismissIrrelevant: boolean
  sidesEnabled: boolean
  sidesPrompt: string
  matchPairs: boolean
  /** Минимальное сходство запросов продавца и покупателя, 0–100. */
  pairMinScore: number
}

/** Проверка автора заявки по базам: найден — пометить или сразу закрыть заявку. */
export interface BaseCheckSettings {
  enabled: boolean
  baseIds: ID[]
  action: 'mark' | 'dismiss'
}

export interface JoinActivitySettings {
  enabled: boolean
  /** Пауза после вступления перед активностью. */
  delayMinutes: number
  /** Сколько последних постов просмотреть. */
  viewPosts: number
  /** Вероятность реакции на каждый просмотренный пост, %. */
  reactProbability: number
  reactions: string[]
  commentEnabled: boolean
  /** Вероятность одного комментария после вступления, %. */
  commentProbability: number
  commentPrompt: string
  model: string
}

/** Инвайт лидов в канал или чат и активность аккаунтов сразу после массового вступления. */
export interface InviteSettings {
  enabled: boolean
  /** @username или ссылка t.me/... канала или чата, куда приглашать. */
  target: string
  /** add — добавить напрямую (нужны права); link — отправить приглашение в ЛС. */
  mode: 'add' | 'link'
  linkMessage: string
  /** Технические аккаунты-инвайтеры: им достаточно состоять в целевом чате. Пусто — аккаунты-сендеры категории. */
  accountIds: ID[]
  /**
   * Telegram находит человека без @username только для аккаунта, который видел его сообщение.
   * collector — такого автора добавляет сборщик (аккаунт из чата-источника); skip — в очередь попадают только авторы с @username.
   */
  noUsername: 'collector' | 'skip'
  onlyWantsToBuy: boolean
  dailyLimitPerAccount: number
  delayMinutes: number
  joinActivity: JoinActivitySettings
  chatAuthors: ChatAuthorsSettings
}

/** Тематические чаты, где каждый пишущий — клиент: авторы приглашаются без ключевых слов и заявок. */
export interface ChatAuthorsSettings {
  enabled: boolean
  /** @username или ссылки t.me на чаты-источники. */
  chats: string[]
  /** Сообщения со ссылками и упоминаниями обычно пишут продавцы и реклама — их авторов не приглашаем. */
  skipLinks: boolean
  /** Короче — «+», «спасибо», стикеры подписью: по ним не понять, живой ли это человек. */
  minLength: number
  /** Сколько часов назад смотреть сообщения. */
  lookbackHours: number
}

export const DEFAULT_CHAT_AUTHORS: ChatAuthorsSettings = { enabled: false, chats: [], skipLinks: true, minLength: 8, lookbackHours: 72 }

/** Парсинг ВКонтакте для категории: проверка лидов и ответ в ЛС или комментарием. */
export interface VkSettings {
  enabled: boolean
  pollMinutes: number
  /** '' — без AI-проверки, только ключевые слова категории. */
  checkPrompt: string
  model: string
  replyMode: 'none' | 'dm' | 'comment'
  replySource: 'template' | 'ai'
  template: string
  prompt: string
  dailyLimit: number
}

export const DEFAULT_LEAD_ANALYSIS: LeadAnalysisSettings = {
  enabled: false,
  model: '',
  buyPrompt: 'Автор явно хочет купить, заказать или получить товар или услугу прямо сейчас — а не спрашивает из любопытства.',
  callPrompt: 'Автор просит позвонить, оставляет номер телефона или предлагает созвониться.',
  irrelevantPrompt: 'Сообщение неактуально: вопрос уже решён, автор продаёт сам, это реклама, шутка, спам или запрос давно устарел.',
  relevancePrompt: 'Оцени от 0 до 100, насколько сообщение относится к теме категории и к вопросу, который мы решаем.',
  minRelevance: 0,
  autoDismissIrrelevant: false,
  sidesEnabled: false,
  sidesPrompt: 'Определи сторону автора: buyer — ищет, хочет купить или заказать; seller — предлагает, продаёт или оказывает услугу; unknown — непонятно.',
  matchPairs: false,
  pairMinScore: 35,
}

export const DEFAULT_BASE_CHECK: BaseCheckSettings = { enabled: false, baseIds: [], action: 'mark' }

export const DEFAULT_JOIN_ACTIVITY: JoinActivitySettings = {
  enabled: false,
  delayMinutes: 30,
  viewPosts: 10,
  reactProbability: 20,
  reactions: ['👍', '🔥', '❤'],
  commentEnabled: false,
  commentProbability: 10,
  commentPrompt: 'Напиши короткое дружелюбное сообщение новичка чата по теме последних сообщений: 1 предложение, без рекламы и ссылок.',
  model: '',
}

/** Telegram quickly restricts accounts that add strangers to groups: more than a handful a day gets them banned. */
export const MAX_ADD_PER_ACCOUNT_DAILY = 5

export const DEFAULT_INVITE: InviteSettings = {
  enabled: false,
  target: '',
  mode: 'link',
  linkMessage: 'Здравствуйте, {first_name}! Приглашаем вас в наш чат — там актуальные предложения: {link}',
  accountIds: [],
  noUsername: 'collector',
  onlyWantsToBuy: false,
  dailyLimitPerAccount: 3,
  delayMinutes: 180,
  joinActivity: DEFAULT_JOIN_ACTIVITY,
  chatAuthors: DEFAULT_CHAT_AUTHORS,
}

export const DEFAULT_VK: VkSettings = {
  enabled: false,
  pollMinutes: 10,
  checkPrompt: '',
  model: '',
  replyMode: 'none',
  replySource: 'template',
  template: 'Здравствуйте, {first_name}! Увидели ваш пост — можем помочь, напишите, если актуально.',
  prompt: 'Напиши короткий вежливый ответ автору поста ВКонтакте: предложи помощь по его запросу. 1–2 предложения, без смайликов и ссылок.',
  dailyLimit: 30,
}

const MODEL_ID_RE = /^[a-z0-9][a-z0-9._-]*\/[a-z0-9][a-z0-9._:-]*$/i
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

const obj = <T>(raw: unknown) => (raw && typeof raw === 'object' ? raw : {}) as Partial<T>
const str = (v: unknown, fallback: string, max: number) => (typeof v === 'string' ? v.slice(0, max) : fallback)
const model = (v: unknown) => {
  const m = str(v, '', 120).trim()
  return MODEL_ID_RE.test(m) ? m : ''
}
const int = (v: unknown, min: number, max: number, fallback: number) => {
  const n = Number(v)
  return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n))) : fallback
}
const ids = (v: unknown, max = 50) => (Array.isArray(v) ? [...new Set(v.filter((x): x is string => typeof x === 'string' && UUID_RE.test(x)))].slice(0, max) : [])

export const isModelId = (v: string) => MODEL_ID_RE.test(v)

export function normalizeLeadAnalysis(raw: unknown): LeadAnalysisSettings {
  const r = obj<LeadAnalysisSettings>(raw)
  const d = DEFAULT_LEAD_ANALYSIS
  return {
    enabled: !!r.enabled,
    model: model(r.model),
    buyPrompt: str(r.buyPrompt, d.buyPrompt, 2000),
    callPrompt: str(r.callPrompt, d.callPrompt, 2000),
    irrelevantPrompt: str(r.irrelevantPrompt, d.irrelevantPrompt, 2000),
    relevancePrompt: str(r.relevancePrompt, d.relevancePrompt, 2000),
    minRelevance: int(r.minRelevance, 0, 100, d.minRelevance),
    autoDismissIrrelevant: !!r.autoDismissIrrelevant,
    sidesEnabled: !!r.sidesEnabled,
    sidesPrompt: str(r.sidesPrompt, d.sidesPrompt, 2000),
    matchPairs: !!r.matchPairs,
    pairMinScore: int(r.pairMinScore, 5, 100, d.pairMinScore),
  }
}

export function normalizeBaseCheck(raw: unknown): BaseCheckSettings {
  const r = obj<BaseCheckSettings>(raw)
  return { enabled: !!r.enabled, baseIds: ids(r.baseIds), action: r.action === 'dismiss' ? 'dismiss' : 'mark' }
}

export function normalizeJoinActivity(raw: unknown): JoinActivitySettings {
  const r = obj<JoinActivitySettings>(raw)
  const d = DEFAULT_JOIN_ACTIVITY
  const reactions = Array.isArray(r.reactions) ? r.reactions.map((x) => String(x).trim()).filter((x) => x && x.length <= 8) : d.reactions
  return {
    enabled: !!r.enabled,
    delayMinutes: int(r.delayMinutes, 0, 1440, d.delayMinutes),
    viewPosts: int(r.viewPosts, 0, 50, d.viewPosts),
    reactProbability: int(r.reactProbability, 0, 100, d.reactProbability),
    reactions: [...new Set(reactions)].slice(0, 12),
    commentEnabled: !!r.commentEnabled,
    commentProbability: int(r.commentProbability, 0, 100, d.commentProbability),
    commentPrompt: str(r.commentPrompt, d.commentPrompt, 2000),
    model: model(r.model),
  }
}

export function normalizeInvite(raw: unknown): InviteSettings {
  const r = obj<InviteSettings>(raw)
  const d = DEFAULT_INVITE
  const mode = r.mode === 'add' ? 'add' : 'link'
  return {
    enabled: !!r.enabled,
    target: str(r.target, '', 200).trim(),
    mode,
    linkMessage: str(r.linkMessage, d.linkMessage, 1000),
    accountIds: ids(r.accountIds),
    noUsername: r.noUsername === 'skip' ? 'skip' : 'collector',
    onlyWantsToBuy: !!r.onlyWantsToBuy,
    dailyLimitPerAccount: int(r.dailyLimitPerAccount, 1, mode === 'add' ? MAX_ADD_PER_ACCOUNT_DAILY : 200, d.dailyLimitPerAccount),
    delayMinutes: int(r.delayMinutes, 0, 1440, d.delayMinutes),
    joinActivity: normalizeJoinActivity(r.joinActivity),
    chatAuthors: normalizeChatAuthors(r.chatAuthors),
  }
}

export function normalizeChatAuthors(raw: unknown): ChatAuthorsSettings {
  const r = obj<ChatAuthorsSettings>(raw)
  const d = DEFAULT_CHAT_AUTHORS
  const chats = Array.isArray(r.chats) ? r.chats.map((x) => String(x).trim()).filter((x) => parseTelegramTarget(x)) : []
  return {
    enabled: !!r.enabled,
    chats: [...new Set(chats)].slice(0, 200),
    skipLinks: r.skipLinks === undefined ? d.skipLinks : !!r.skipLinks,
    minLength: int(r.minLength, 0, 200, d.minLength),
    lookbackHours: int(r.lookbackHours, 1, 24 * 14, d.lookbackHours),
  }
}

/** Splits chat sources into public usernames and private invite hashes, for SQL matching. */
export function chatSourceKeys(chats: string[]) {
  const usernames: string[] = []
  const hashes: string[] = []
  for (const c of chats) {
    const t = parseTelegramTarget(c)
    if (t?.kind === 'username') usernames.push(t.value.toLowerCase())
    else if (t?.kind === 'invite') hashes.push(t.value)
  }
  return { usernames, hashes }
}

export function normalizeVk(raw: unknown): VkSettings {
  const r = obj<VkSettings>(raw)
  const d = DEFAULT_VK
  return {
    enabled: !!r.enabled,
    pollMinutes: int(r.pollMinutes, 2, 1440, d.pollMinutes),
    checkPrompt: str(r.checkPrompt, '', 4000),
    model: model(r.model),
    replyMode: r.replyMode === 'dm' || r.replyMode === 'comment' ? r.replyMode : 'none',
    replySource: r.replySource === 'ai' ? 'ai' : 'template',
    template: str(r.template, d.template, 1000),
    prompt: str(r.prompt, d.prompt, 4000),
    dailyLimit: int(r.dailyLimit, 0, 10_000, d.dailyLimit),
  }
}

/** Telegram target: @name, name or a t.me link. Returns what GramJS can resolve, or null. */
export function parseTelegramTarget(raw: string): { kind: 'username'; value: string } | { kind: 'invite'; value: string } | null {
  const v = raw.trim()
  const invite = v.match(/(?:t\.me|telegram\.me)\/(?:\+|joinchat\/)([\w-]+)/i)
  if (invite) return { kind: 'invite', value: invite[1] }
  const link = v.match(/(?:t\.me|telegram\.me)\/([a-z][\w]{3,31})/i)
  if (link) return { kind: 'username', value: link[1] }
  const name = v.replace(/^@/, '')
  return /^[a-z][\w]{3,31}$/i.test(name) ? { kind: 'username', value: name } : null
}

/** Public link for a target, used in the invitation text. */
export function targetLink(raw: string) {
  const t = parseTelegramTarget(raw)
  if (!t) return raw.trim()
  return t.kind === 'invite' ? `https://t.me/+${t.value}` : `https://t.me/${t.value}`
}

export type BaseEntryKind = 'username' | 'phone' | 'user_id'

/** One line of a pasted base: @username, t.me link, phone in any format or a numeric Telegram ID (id:123). */
export function parseBaseEntry(line: string): { kind: BaseEntryKind; value: string; note: string } | null {
  const [head, ...rest] = line.split(/[;,\t]/)
  const raw = (head ?? '').trim()
  const note = rest.join(' ').trim().slice(0, 200)
  if (!raw) return null
  const idMatch = raw.match(/^id[:\s]?(\d{5,15})$/i)
  if (idMatch) return { kind: 'user_id', value: idMatch[1], note }
  const link = raw.match(/(?:t\.me|telegram\.me)\/([a-z][\w]{3,31})/i)
  if (link) return { kind: 'username', value: link[1].toLowerCase(), note }
  if (/^@?[a-z][\w]{3,31}$/i.test(raw)) return { kind: 'username', value: raw.replace(/^@/, '').toLowerCase(), note }
  const phone = normalizePhone(raw)
  return phone ? { kind: 'phone', value: phone, note } : null
}

/** Digits only, Russian 8XXXXXXXXXX → 7XXXXXXXXXX. */
export function normalizePhone(raw: string) {
  if (!/^[+\d\s()-]{7,25}$/.test(raw.trim())) return null
  let d = raw.replace(/\D/g, '')
  if (d.length === 11 && d.startsWith('8')) d = `7${d.slice(1)}`
  if (d.length === 10 && d.startsWith('9')) d = `7${d}`
  return d.length >= 10 && d.length <= 15 ? d : null
}

/** Phone numbers written in a message, normalised — used to check a lead against bases. */
export function phonesInText(text: string) {
  const found = text.match(/(?:\+?\d[\d\s()-]{8,18}\d)/g) ?? []
  return [...new Set(found.map(normalizePhone).filter((p): p is string => !!p))]
}

/** Placeholders {first_name}, {name}, {username}, {link}. */
export function fillPlaceholders(text: string, v: { firstName?: string; name?: string; username?: string | null; link?: string }) {
  return text
    .replace(/\{first_name\}/g, v.firstName || v.name || '')
    .replace(/\{name\}/g, v.name || v.firstName || '')
    .replace(/\{username\}/g, v.username ? `@${v.username}` : '')
    .replace(/\{link\}/g, v.link ?? '')
    .replace(/\s+([,.!?])/g, '$1')
    .replace(/^[,\s]+/, '')
    .trim()
}

/** Token overlap of two requests (0–100): a cheap first step of buyer/seller matching. */
export function similarity(a: string, b: string) {
  const words = (t: string) =>
    new Set(
      t
        .toLowerCase()
        .replace(/ё/g, 'е')
        .split(/[^\p{L}\p{N}]+/u)
        .filter((w) => w.length > 3)
        .map((w) => w.slice(0, 6)),
    )
  const A = words(a)
  const B = words(b)
  if (!A.size || !B.size) return 0
  let common = 0
  for (const w of A) if (B.has(w)) common++
  return Math.round((common / Math.min(A.size, B.size)) * 100)
}
