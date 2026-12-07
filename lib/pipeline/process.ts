import { describeSchedule, isWithinSchedule } from '../category-settings'
import { evaluateFilters } from '../filter-engine'
import { explainError, stageLabel } from '../error-explain'
import type {
  Ai1Result,
  Ai2Result,
  Category,
  Destination,
  FilterMatch,
  FilterRule,
  ID,
  MessageOutcome,
  MessageThread,
  PipelineStage,
  PromptConfiguration,
} from '../types'
import type { OperatorExample, QualificationOutput, RoutingOutput, StageCall, StageResult } from './ai'
import { contextDependent } from './thread'

/** Rejection reason of a copy held back while an identical earlier message is still in flight; used to find it later. */
export const PENDING_COPY_REASON = 'Повтор: такое же объявление из другого чата уже в обработке'

/** Non-retryable problem (missing prompt, AI not configured). The message is failed immediately. */
export class PipelineConfigError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'PipelineConfigError'
  }
}

export interface StoredProgress {
  status: 'pending' | 'processing' | 'done' | 'failed'
  attempts: number
  filterPassed: boolean | null
  ai1: Ai1Result | null
  ai2: Ai2Result | null
}

export interface MessageContext {
  message: { id: ID; chatId: ID; accountId: ID; text: string; textHash: string; sentAt?: string; thread?: MessageThread | null }
  chat: { id: ID; title: string }
  /** Workspace time zone for the category schedule. */
  timezone?: string
  category: Category | null
  rules: FilterRule[]
  prompts: PromptConfiguration[]
  aiTimeoutSeconds: number
  progress: StoredProgress
  /** Recent operator 👍/👎 in the category, fed to AI № 1 as examples. */
  examples?: OperatorExample[]
  /** Text the author replied to, for keyword combinations; when absent the filter reads it from `message.thread`. */
  replyToText?: string | null
  /** Thread and examples are only needed by AI, which ~0.1 % of messages reach; loading them up front cost 4 round trips each. */
  loadAiContext?: () => Promise<{ thread: MessageThread | null; examples: OperatorExample[] }>
}

export interface PipelineStore {
  loadContext(messageId: ID): Promise<MessageContext | null>
  saveFilter(messageId: ID, passed: boolean, matches: FilterMatch[], reason: string | null): Promise<void>
  saveAi1(messageId: ID, result: Ai1Result): Promise<void>
  saveAi2(messageId: ID, result: Ai2Result): Promise<void>
  /** Number of applications in the same category with the same text hash inside the window. */
  countRecentDuplicates(categoryId: ID, textHash: string, windowHours: number, excludeMessageId: ID): Promise<number>
  countChatApplicationsToday(chatId: ID): Promise<number>
  /**
   * Blacklist and per-author limit in one lookup. `blocked` is the rejection reason when the author is blacklisted
   * for this category or everywhere; `exempt` lifts the per-author limit.
   */
  checkAuthor?(messageId: ID, categoryId: ID): Promise<{ blocked: string | null; exempt: boolean; applicationsToday: number }>
  /**
   * AI № 1 verdict already paid for on an identical text in the same category, newer than the current qualification prompt.
   * Lets repeated spam skip the AI call entirely.
   */
  findCachedAi1?(categoryId: ID, textHash: string, excludeMessageId: ID): Promise<Ai1Result | null>
  /** Application in the category from the same author with the same text inside the window (cross-posting). */
  findAuthorRepeat?(messageId: ID, categoryId: ID, windowHours: number): Promise<{ applicationId: ID } | null>
  /**
   * Earlier copy of the same text in the same category that is still a lead candidate (in flight or turned into an application).
   * Catches cross-posting to many chats at once, before the first copy has become an application.
   */
  findEarlierCopy?(messageId: ID, windowHours: number, sameAuthor: boolean): Promise<{ leaderId: ID; applicationId: ID | null } | null>
  /** Attaches copies that were held back while the leader was in flight to the leader's new application. */
  attachPendingCopies?(applicationId: ID, messageId: ID, windowHours: number): Promise<void>
  /** Attaches the message's chat to the existing application's card instead of creating a new application. */
  attachRepeat?(applicationId: ID, messageId: ID): Promise<void>
  recordAiCall?(call: { stage: 'qualification' | 'routing'; model: string; categoryId: ID; cached: boolean; usage?: StageResult<unknown>['usage'] }): Promise<void>
  /** Idempotent: returns the existing application if one was already created for the message. */
  createApplication(messageId: ID, destination: Destination): Promise<{ id: ID; created: boolean }>
  finish(messageId: ID, outcome: Exclude<MessageOutcome, 'pending'>, failedStage: PipelineStage | null, reason: string | null): Promise<void>
  /** Records a failed attempt; schedules a retry when `retryInMs` is set, otherwise marks the message as failed. */
  fail(messageId: ID, stage: PipelineStage, error: string, retryInMs: number | null): Promise<void>
  logEvent(event: {
    level: 'info' | 'warning' | 'error'
    type: 'application_created' | 'ai_provider_error' | 'processing_error'
    messageId: ID
    chatId: ID
    accountId: ID
    categoryId: ID | null
    summary: string
    details?: Record<string, unknown>
  }): Promise<void>
}

export interface AiRunner {
  qualify(call: StageCall): Promise<StageResult<QualificationOutput>>
  route(call: StageCall): Promise<StageResult<RoutingOutput>>
}

export interface ProcessOptions {
  maxAttempts?: number
  retryBaseMs?: number
}

export type ProcessOutcome =
  | { kind: 'done'; outcome: Exclude<MessageOutcome, 'pending'>; applicationId?: ID }
  | { kind: 'retry'; stage: PipelineStage; error: string }
  | { kind: 'failed'; stage: PipelineStage; error: string }
  | { kind: 'skipped' }

/**
 * Stages run strictly in order: filter → limits/duplicates → AI № 1 (qualification) → AI № 2 (routing) → application.
 * Each completed stage is persisted, so a retry resumes from the first unfinished stage and never repeats a paid AI call.
 */
export async function processMessage(
  messageId: ID,
  store: PipelineStore,
  ai: AiRunner,
  options: ProcessOptions = {},
): Promise<ProcessOutcome> {
  const maxAttempts = options.maxAttempts ?? 3
  const retryBaseMs = options.retryBaseMs ?? 15_000
  const ctx = await store.loadContext(messageId)
  if (!ctx || ctx.progress.status === 'done') return { kind: 'skipped' }

  const { message, category, progress } = ctx
  let stage: PipelineStage = 'filter'

  try {
    if (!category) {
      await store.finish(messageId, 'filtered_out', 'filter', 'Чату не назначена категория')
      return { kind: 'done', outcome: 'filtered_out' }
    }
    if (category.status !== 'active') {
      await store.finish(messageId, 'filtered_out', 'filter', `Категория «${category.name}» приостановлена`)
      return { kind: 'done', outcome: 'filtered_out' }
    }

    if (progress.filterPassed === null && category.schedule?.enabled && category.schedule.outside === 'skip') {
      const at = message.sentAt ? new Date(message.sentAt) : new Date()
      if (!isWithinSchedule(category.schedule, ctx.timezone ?? 'Europe/Moscow', at)) {
        const why = `Вне расписания категории (${describeSchedule(category.schedule)})`
        await store.saveFilter(messageId, false, [], why)
        await store.finish(messageId, 'filtered_out', 'filter', why)
        return { kind: 'done', outcome: 'filtered_out' }
      }
    }

    if (progress.filterPassed === null) {
      const author = store.checkAuthor ? await store.checkAuthor(messageId, category.id) : null
      if (author?.blocked) {
        await store.saveFilter(messageId, false, [], author.blocked)
        await store.finish(messageId, 'filtered_out', 'filter', author.blocked)
        return { kind: 'done', outcome: 'filtered_out' }
      }
      const evaluation = evaluateFilters(message.text, ctx.rules, {
        categoryId: category.id,
        chatId: message.chatId,
        replyToText: ctx.replyToText !== undefined ? ctx.replyToText : message.thread?.replyTo?.text,
      })
      let reason = evaluation.reason
      let passed = evaluation.passed
      if (passed && store.findAuthorRepeat && store.attachRepeat) {
        const repeat = await store.findAuthorRepeat(messageId, category.id, Math.max(category.applicationSettings.dedupeWindowHours, 24))
        if (repeat) {
          await store.attachRepeat(repeat.applicationId, messageId)
          const why = 'Повтор автора: это объявление уже есть в заявке — чат добавлен в её карточку'
          await store.saveFilter(messageId, false, evaluation.matches, why)
          await store.finish(messageId, 'filtered_out', 'filter', why)
          return { kind: 'done', outcome: 'filtered_out' }
        }
      }
      if (passed && category.applicationSettings.dedupeWindowHours > 0) {
        const dupes = await store.countRecentDuplicates(category.id, message.textHash, category.applicationSettings.dedupeWindowHours, messageId)
        if (dupes > 0) {
          passed = false
          reason = `Повтор: такая заявка уже создана за последние ${category.applicationSettings.dedupeWindowHours} ч`
        }
      }
      if (passed && store.findEarlierCopy) {
        const dedupeHours = category.applicationSettings.dedupeWindowHours
        const copy =
          (await store.findEarlierCopy(messageId, Math.max(dedupeHours, 24), true)) ??
          (dedupeHours > 0 ? await store.findEarlierCopy(messageId, dedupeHours, false) : null)
        if (copy) {
          if (copy.applicationId && store.attachRepeat) await store.attachRepeat(copy.applicationId, messageId)
          const why = copy.applicationId
            ? 'Повтор автора: это объявление уже есть в заявке — чат добавлен в её карточку'
            : `${PENDING_COPY_REASON} — чат добавится в её заявку`
          await store.saveFilter(messageId, false, evaluation.matches, why)
          await store.finish(messageId, 'filtered_out', 'filter', why)
          return { kind: 'done', outcome: 'filtered_out' }
        }
      }
      if (passed && category.applicationSettings.maxPerChatPerDay > 0) {
        const today = await store.countChatApplicationsToday(message.chatId)
        if (today >= category.applicationSettings.maxPerChatPerDay) {
          passed = false
          reason = `Достигнут лимит ${category.applicationSettings.maxPerChatPerDay} заявок из чата за сутки`
        }
      }
      const perAuthor = category.applicationSettings.maxPerAuthorPerDay ?? 0
      if (passed && author && !author.exempt && perAuthor > 0 && author.applicationsToday >= perAuthor) {
        passed = false
        reason = `Достигнут лимит ${perAuthor} заявок от одного автора за сутки`
      }
      await store.saveFilter(messageId, passed, evaluation.matches, reason)
      if (!passed) {
        await store.finish(messageId, 'filtered_out', 'filter', reason)
        return { kind: 'done', outcome: 'filtered_out' }
      }
    } else if (!progress.filterPassed) {
      await store.finish(messageId, 'filtered_out', 'filter', 'Отклонено фильтром')
      return { kind: 'done', outcome: 'filtered_out' }
    }

    const qualification = ctx.prompts.find((p) => p.stage === 'qualification')
    const routing = ctx.prompts.find((p) => p.stage === 'routing')
    const context = { categoryName: category.name, categoryDescription: category.description, chatTitle: ctx.chat.title }
    const timeoutMs = ctx.aiTimeoutSeconds * 1000

    stage = 'ai1'
    if (ctx.loadAiContext) {
      const extra = await ctx.loadAiContext()
      message.thread = extra.thread
      ctx.examples = extra.examples
    }
    let ai1 = progress.ai1
    if (!ai1 && store.findCachedAi1 && !contextDependent(message.text, message.thread)) {
      const cached = await store.findCachedAi1(category.id, message.textHash, messageId)
      if (cached) {
        ai1 = { ...cached, latencyMs: 0 }
        await store.saveAi1(messageId, ai1)
        await store.recordAiCall?.({ stage: 'qualification', model: qualification?.model ?? '', categoryId: category.id, cached: true })
      }
    }
    if (!ai1) {
      if (!qualification) throw new PipelineConfigError(`Для категории «${category.name}» не настроен промпт квалификации`)
      const r = await ai.qualify({
        systemPrompt: qualification.systemPrompt,
        model: qualification.model,
        temperature: qualification.temperature,
        message: message.text,
        context,
        timeoutMs,
        examples: ctx.examples,
        thread: message.thread,
      })
      ai1 = { ...r.output, latencyMs: r.latencyMs }
      await store.saveAi1(messageId, ai1)
      await store.recordAiCall?.({ stage: 'qualification', model: qualification.model, categoryId: category.id, cached: false, usage: r.usage })
    }
    const minConfidence = qualification?.minConfidence ?? 0
    if (!ai1.relevant || ai1.confidence < minConfidence) {
      const reason = !ai1.relevant
        ? `AI № 1: не соответствует критериям — ${ai1.reason}`
        : `AI № 1: уверенность ${ai1.confidence.toFixed(2)} ниже порога ${minConfidence.toFixed(2)}`
      await store.finish(messageId, 'ai1_rejected', 'ai1', reason)
      return { kind: 'done', outcome: 'ai1_rejected' }
    }

    stage = 'ai2'
    const fixedRoute = category.delivery.replyRoute === 'auto' ? null : category.delivery.replyRoute
    let ai2 = fixedRoute ? { destination: fixedRoute, reason: 'Маршрут задан в настройках категории', latencyMs: 0 } : progress.ai2
    if (!ai2) {
      if (!routing) throw new PipelineConfigError(`Для категории «${category.name}» не настроен промпт маршрута`)
      const r = await ai.route({
        systemPrompt: routing.systemPrompt,
        model: routing.model,
        temperature: routing.temperature,
        message: message.text,
        context,
        timeoutMs,
        thread: message.thread,
      })
      ai2 = { ...r.output, latencyMs: r.latencyMs }
      await store.saveAi2(messageId, ai2)
      await store.recordAiCall?.({ stage: 'routing', model: routing.model, categoryId: category.id, cached: false, usage: r.usage })
    }
    if (ai2.destination !== 'private' && ai2.destination !== 'chat') {
      throw new PipelineConfigError(`AI № 2 вернул недопустимый маршрут «${String(ai2.destination)}»`)
    }

    stage = 'application'
    const app = await store.createApplication(messageId, ai2.destination)
    await store.finish(messageId, 'application', null, null)
    await store.attachPendingCopies?.(app.id, messageId, Math.max(category.applicationSettings.dedupeWindowHours, 24))
    if (app.created) {
      await store.logEvent({
        level: 'info',
        type: 'application_created',
        messageId,
        chatId: message.chatId,
        accountId: message.accountId,
        categoryId: category.id,
        summary: `Создана заявка в категории «${category.name}» · маршрут: ${ai2.destination === 'private' ? 'ЛС' : 'чат'}`,
        details: { applicationId: app.id, confidence: ai1.confidence },
      })
    }
    return { kind: 'done', outcome: 'application', applicationId: app.id }
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err)
    const attempt = progress.attempts + 1
    const retryable = !(err instanceof PipelineConfigError) && attempt < maxAttempts
    const retryInMs = retryable ? retryBaseMs * 2 ** (attempt - 1) : null
    await store.fail(messageId, stage, error, retryInMs)
    const ex = explainError(`«${stage}» ${error}`)
    const where = [
      category ? `категория «${category.name}»` : null,
      ctx.chat?.title ? `сообщение из «${ctx.chat.title}»` : null,
    ].filter(Boolean).join(', ')
    const outcome = retryable
      ? `Попытка ${attempt} из ${maxAttempts}, повторим через ${Math.max(1, Math.round((retryInMs ?? 0) / 60_000))} мин.`
      : err instanceof PipelineConfigError
        ? 'Сообщение не обработано: сначала нужно исправить настройку.'
        : `Сообщение не обработано после ${attempt} попыток — заявка из него могла потеряться.`
    await store.logEvent({
      level: retryable ? 'warning' : 'error',
      type: stage === 'ai1' || stage === 'ai2' ? 'ai_provider_error' : 'processing_error',
      messageId,
      chatId: message.chatId,
      accountId: message.accountId,
      categoryId: category?.id ?? null,
      summary: [
        `${ex?.title ?? 'Ошибка обработки'} на этапе «${stageLabel(stage)}»${where ? ` (${where})` : ''}.`,
        ex?.why ?? error,
        outcome,
        ex?.action ?? '',
      ].filter(Boolean).join(' '),
      details: { attempt, stage, raw: error },
    })
    return retryable ? { kind: 'retry', stage, error } : { kind: 'failed', stage, error }
  }
}
