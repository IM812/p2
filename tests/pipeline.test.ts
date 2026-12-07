import { beforeEach, describe, expect, it, vi } from 'vitest'
import { routingSchema, qualificationSchema } from '../lib/pipeline/ai'
import { type AiRunner, type MessageContext, type PipelineStore, processMessage } from '../lib/pipeline/process'
import { textHash } from '../lib/pipeline/text'
import { normalizeChatActivity, normalizeReplyRules } from '../lib/category-settings'
import type { Ai1Result, Category, FilterRule, PromptConfiguration, ReplyRoute } from '../lib/types'

/** In-memory PipelineStore used only by tests; mirrors the SQL store's semantics (unique application per message). */
function createTestStore(
  overrides: {
    category?: Partial<Category> | null
    rules?: FilterRule[]
    prompts?: PromptConfiguration[]
    duplicates?: number
    todayCount?: number
    cachedAi1?: Ai1Result
    replyRoute?: ReplyRoute
    author?: { blocked: string | null; exempt: boolean; applicationsToday: number }
    sentAt?: string
  } = {},
) {
  const category: Category | null =
    overrides.category === null
      ? null
      : {
          id: 'cat',
          slug: 'repair',
          name: 'Ремонт',
          description: 'Заказы на ремонт',
          status: 'active',
          createdAt: '',
          updatedAt: '',
          applicationSettings: { dedupeWindowHours: 24, maxPerChatPerDay: 20, maxPerAuthorPerDay: 0, useGlobalStopWords: true, useMessageContext: true, contextSize: 4 },
          schedule: { enabled: false, days: [1, 2, 3, 4, 5, 6, 7], from: '09:00', to: '21:00', outside: 'defer' },
          dialog: { enabled: false, prompt: '', model: '', maxTurns: 5, replyDelaySeconds: 60, handoffContact: '', handoffMessage: '', stopMessage: '' },
          chatActivity: normalizeChatActivity({}),
          replyRules: normalizeReplyRules({}),
          modules: [],
          chatScope: 'selected',
          delivery: {
            notifyChatId: null,
            replyEnabled: false,
            replyMode: 'template',
            replyRoute: overrides.replyRoute ?? 'auto',
            replyTemplate: '',
            replyPrompt: '',
            replyModel: '',
            replyDelaySeconds: 0,
            replyChatIds: [],
            spammerReplyMode: 'template',
            spammerReplyTemplate: '',
            spammerReplyPrompt: '',
            spammerReplyModel: '',
            spammerReplyDelaySeconds: 0,
            spammerReplyChatIds: [],
    replyTestMode: false,
    replyTestChatId: '',
            senderAccountIds: [],
            spammerAccountIds: [],
            bot: { botId: null, chatId: '', useTopics: false, keywordsTopicId: null, applicationsTopicId: null, repliesTopicId: null, keywordsChatId: '', applicationsChatId: '', repliesChatId: '', sendKeywords: false, sendApplications: true, sendReplies: true },
          },
          ...overrides.category,
        }
  const prompt = (stage: 'qualification' | 'routing'): PromptConfiguration => ({
    id: stage,
    categoryId: 'cat',
    stage,
    name: stage,
    model: 'google/gemini-3.5-flash',
    temperature: 0,
    systemPrompt: `prompt ${stage} {category}`,
    minConfidence: stage === 'qualification' ? 0.7 : 0,
    currentVersion: 1,
    versions: [],
  })
  const state = {
    progress: { status: 'processing' as const, attempts: 0, filterPassed: null as boolean | null, ai1: null as any, ai2: null as any },
    outcome: null as string | null,
    failedStage: null as string | null,
    reason: null as string | null,
    applications: new Map<string, { id: string; destination: string }>(),
    events: [] as any[],
    retryInMs: undefined as number | null | undefined,
    error: null as string | null,
  }
  const ctx = (): MessageContext => ({
    message: { id: 'm1', chatId: 'chat1', accountId: 'acc1', text: 'Нужен мастер по ремонту ванной, пишите в личку', textHash: 'h', sentAt: overrides.sentAt },
    chat: { id: 'chat1', title: 'Ремонт Москва' },
    timezone: 'Europe/Moscow',
    category,
    rules: overrides.rules ?? [
      { id: 'r1', name: 'Ключевые', categoryId: 'cat', chatId: null, type: 'include_any', matchMode: 'word', values: ['мастер', 'ремонту'], priority: 1, active: true, createdAt: '' },
    ],
    prompts: overrides.prompts ?? [prompt('qualification'), prompt('routing')],
    aiTimeoutSeconds: 30,
    progress: { ...state.progress },
  })
  const store: PipelineStore = {
    loadContext: async () => ctx(),
    saveFilter: async (_id, passed, _m, reason) => {
      state.progress.filterPassed = passed
      state.reason = reason
    },
    saveAi1: async (_id, r) => void (state.progress.ai1 = r),
    saveAi2: async (_id, r) => void (state.progress.ai2 = r),
    countRecentDuplicates: async () => overrides.duplicates ?? 0,
    countChatApplicationsToday: async () => overrides.todayCount ?? 0,
    checkAuthor: async () => overrides.author ?? { blocked: null, exempt: false, applicationsToday: 0 },
    findCachedAi1: async () => overrides.cachedAi1 ?? null,
    createApplication: async (messageId, destination) => {
      const existing = state.applications.get(messageId)
      if (existing) return { id: existing.id, created: false }
      const app = { id: `app-${state.applications.size + 1}`, destination }
      state.applications.set(messageId, app)
      return { id: app.id, created: true }
    },
    finish: async (_id, outcome, failedStage, reason) => {
      state.progress.status = 'done' as any
      state.outcome = outcome
      state.failedStage = failedStage
      if (reason) state.reason = reason
    },
    fail: async (_id, stage, error, retryInMs) => {
      state.progress.attempts++
      state.failedStage = stage
      state.error = error
      state.retryInMs = retryInMs
      state.progress.status = (retryInMs === null ? 'failed' : 'pending') as any
    },
    logEvent: async (e) => void state.events.push(e),
  }
  return { store, state }
}

function scriptedAi(opts: { relevant?: boolean; confidence?: number; destination?: string; qualifyError?: Error; routeError?: Error } = {}) {
  const ai = {
    qualify: vi.fn(async () => {
      if (opts.qualifyError) throw opts.qualifyError
      return { output: { relevant: opts.relevant ?? true, confidence: opts.confidence ?? 0.9, reason: 'ищет мастера' }, latencyMs: 5, usage: { inputTokens: 1, outputTokens: 1 } }
    }),
    route: vi.fn(async () => {
      if (opts.routeError) throw opts.routeError
      return { output: { destination: (opts.destination ?? 'private') as 'private', reason: 'просит в ЛС' }, latencyMs: 5, usage: { inputTokens: 1, outputTokens: 1 } }
    }),
  }
  return ai satisfies AiRunner
}

describe('processMessage', () => {
  let t: ReturnType<typeof createTestStore>
  beforeEach(() => {
    t = createTestStore()
  })

  it('runs filter → AI 1 → AI 2 → application with the AI-chosen route', async () => {
    const ai = scriptedAi({ destination: 'chat' })
    const res = await processMessage('m1', t.store, ai)
    expect(res).toEqual({ kind: 'done', outcome: 'application', applicationId: 'app-1' })
    expect(ai.qualify).toHaveBeenCalledTimes(1)
    expect(ai.route).toHaveBeenCalledTimes(1)
    expect((ai.qualify.mock.calls[0] as unknown[])[0]).toMatchObject({ model: 'google/gemini-3.5-flash', timeoutMs: 30_000 })
    expect(t.state.applications.get('m1')?.destination).toBe('chat')
    expect(t.state.events.find((e) => e.type === 'application_created')).toBeTruthy()
  })

  it('skips AI 2 and always DMs when the category route is fixed to senders', async () => {
    t = createTestStore({ replyRoute: 'private' })
    const ai = scriptedAi({ destination: 'chat' })
    const res = await processMessage('m1', t.store, ai)
    expect(res).toMatchObject({ kind: 'done', outcome: 'application' })
    expect(ai.route).not.toHaveBeenCalled()
    expect(t.state.applications.get('m1')?.destination).toBe('private')
  })

  it('rejects a blacklisted author before filters and AI', async () => {
    t = createTestStore({ author: { blocked: 'Автор в чёрном списке (общий чёрный список): перекупщик', exempt: false, applicationsToday: 0 } })
    const ai = scriptedAi()
    const res = await processMessage('m1', t.store, ai)
    expect(res).toMatchObject({ outcome: 'filtered_out' })
    expect(t.state.reason).toContain('чёрном списке')
    expect(ai.qualify).not.toHaveBeenCalled()
  })

  it('enforces the per-author daily limit unless the author is exempt', async () => {
    const category = { applicationSettings: { dedupeWindowHours: 24, maxPerChatPerDay: 20, maxPerAuthorPerDay: 2, useGlobalStopWords: true, useMessageContext: true, contextSize: 4 } }
    t = createTestStore({ category, author: { blocked: null, exempt: false, applicationsToday: 2 } })
    const limited = await processMessage('m1', t.store, scriptedAi())
    expect(limited).toMatchObject({ outcome: 'filtered_out' })
    expect(t.state.reason).toContain('от одного автора')

    t = createTestStore({ category, author: { blocked: null, exempt: true, applicationsToday: 2 } })
    const exempt = await processMessage('m1', t.store, scriptedAi())
    expect(exempt).toMatchObject({ outcome: 'application' })
  })

  it('applies global stop words but does not treat them as the category own rules', async () => {
    const global: FilterRule = { id: 'global:substring', name: 'Общие стоп-слова', categoryId: 'cat', chatId: null, type: 'exclude_any', matchMode: 'substring', values: ['+7'], priority: -1, active: true, createdAt: '' }
    t = createTestStore({ rules: [global] })
    const onlyGlobal = await processMessage('m1', t.store, scriptedAi())
    expect(onlyGlobal).toMatchObject({ outcome: 'filtered_out' })
    expect(t.state.reason).toBe('Для категории нет активных правил фильтрации')
  })

  it('skips messages outside the schedule in skip mode', async () => {
    // Sunday 03:00 Moscow; the category works on weekdays 09:00–18:00.
    t = createTestStore({
      sentAt: '2026-11-08T00:00:00.000Z',
      category: { schedule: { enabled: true, days: [1, 2, 3, 4, 5], from: '09:00', to: '18:00', outside: 'skip' } },
    })
    const ai = scriptedAi()
    const res = await processMessage('m1', t.store, ai)
    expect(res).toMatchObject({ outcome: 'filtered_out' })
    expect(t.state.reason).toContain('Вне расписания')
    expect(ai.qualify).not.toHaveBeenCalled()
  })

  it('does not call AI when the filter rejects the message', async () => {
    t = createTestStore({ rules: [{ id: 'r', name: 'stop', categoryId: 'cat', chatId: null, type: 'exclude_any', matchMode: 'word', values: ['ремонту'], priority: 1, active: true, createdAt: '' }] })
    const ai = scriptedAi()
    const res = await processMessage('m1', t.store, ai)
    expect(res).toMatchObject({ outcome: 'filtered_out' })
    expect(t.state.failedStage).toBe('filter')
    expect(ai.qualify).not.toHaveBeenCalled()
  })

  it('reuses a cached AI 1 rejection for identical text without calling the model', async () => {
    t = createTestStore({ cachedAi1: { relevant: false, confidence: 0.95, reason: 'реклама', latencyMs: 800 } })
    const ai = scriptedAi()
    const res = await processMessage('m1', t.store, ai)
    expect(res).toMatchObject({ outcome: 'ai1_rejected' })
    expect(ai.qualify).not.toHaveBeenCalled()
    expect(t.state.progress.ai1).toMatchObject({ relevant: false, latencyMs: 0 })
  })

  it('attaches a cross-posted lead from the same author to the first application without calling AI', async () => {
    const attached: [string, string][] = []
    t.store.findAuthorRepeat = async () => ({ applicationId: 'app-first' })
    t.store.attachRepeat = async (appId, msgId) => void attached.push([appId, msgId])
    const ai = scriptedAi()
    const res = await processMessage('m1', t.store, ai)
    expect(res).toMatchObject({ outcome: 'filtered_out' })
    expect(attached).toEqual([['app-first', 'm1']])
    expect(t.state.applications.size).toBe(0)
    expect(ai.qualify).not.toHaveBeenCalled()
    expect(t.state.reason).toMatch(/Повтор автора/)
  })

  it('holds back a copy whose earlier twin from another chat is still in flight, without calling AI', async () => {
    t.store.findEarlierCopy = async () => ({ leaderId: 'm0', applicationId: null })
    const ai = scriptedAi()
    const res = await processMessage('m1', t.store, ai)
    expect(res).toMatchObject({ outcome: 'filtered_out' })
    expect(t.state.applications.size).toBe(0)
    expect(ai.qualify).not.toHaveBeenCalled()
    expect(t.state.reason).toMatch(/уже в обработке/)
  })

  it('pulls held-back copies into the leader application once it is created', async () => {
    const pulled: [string, string][] = []
    t.store.findEarlierCopy = async () => null
    t.store.attachPendingCopies = async (appId, msgId) => void pulled.push([appId, msgId])
    const res = await processMessage('m1', t.store, scriptedAi())
    expect(res).toMatchObject({ outcome: 'application', applicationId: 'app-1' })
    expect(pulled).toEqual([['app-1', 'm1']])
  })

  it('reuses a cached AI 1 approval but still runs routing', async () => {
    t = createTestStore({ cachedAi1: { relevant: true, confidence: 0.9, reason: 'ищет мастера', latencyMs: 700 } })
    const ai = scriptedAi()
    const res = await processMessage('m1', t.store, ai)
    expect(res).toMatchObject({ outcome: 'application' })
    expect(ai.qualify).not.toHaveBeenCalled()
    expect(ai.route).toHaveBeenCalledTimes(1)
  })

  it('stops after AI 1 when the message is not relevant — AI 2 never runs', async () => {
    const ai = scriptedAi({ relevant: false })
    const res = await processMessage('m1', t.store, ai)
    expect(res).toMatchObject({ outcome: 'ai1_rejected' })
    expect(ai.route).not.toHaveBeenCalled()
    expect(t.state.applications.size).toBe(0)
  })

  it('rejects at AI 1 when confidence is below the category threshold', async () => {
    const res = await processMessage('m1', t.store, scriptedAi({ confidence: 0.5 }))
    expect(res).toMatchObject({ outcome: 'ai1_rejected' })
    expect(t.state.reason).toMatch(/ниже порога 0\.70/)
  })

  it('never creates an application with an invalid route from AI 2', async () => {
    const res = await processMessage('m1', t.store, scriptedAi({ destination: 'email' }))
    expect(res).toMatchObject({ kind: 'failed', stage: 'ai2' })
    expect(t.state.applications.size).toBe(0)
  })

  it('schedules a bounded retry on AI provider errors and resumes without repeating AI 1', async () => {
    const failing = scriptedAi({ routeError: new Error('Gateway timeout') })
    const first = await processMessage('m1', t.store, failing, { retryBaseMs: 1000 })
    expect(first).toMatchObject({ kind: 'retry', stage: 'ai2' })
    expect(t.state.retryInMs).toBe(1000)
    expect(t.state.events.at(-1)).toMatchObject({ type: 'ai_provider_error', level: 'warning' })

    const ok = scriptedAi()
    const second = await processMessage('m1', t.store, ok)
    expect(second).toMatchObject({ outcome: 'application' })
    expect(ok.qualify).not.toHaveBeenCalled()
    expect(ok.route).toHaveBeenCalledTimes(1)
  })

  it('marks the message failed after the last attempt', async () => {
    const ai = scriptedAi({ qualifyError: new Error('boom') })
    for (let i = 0; i < 3; i++) await processMessage('m1', t.store, ai, { maxAttempts: 3 })
    expect(t.state.progress.status).toBe('failed')
    expect(t.state.retryInMs).toBeNull()
    expect(ai.qualify).toHaveBeenCalledTimes(3)
  })

  it('fails immediately without retry when the prompt is not configured', async () => {
    t = createTestStore({ prompts: [] })
    const res = await processMessage('m1', t.store, scriptedAi())
    expect(res).toMatchObject({ kind: 'failed', stage: 'ai1' })
    expect(t.state.error).toMatch(/не настроен промпт квалификации/)
  })

  it('is idempotent: re-processing an already applied message does not duplicate the application', async () => {
    await processMessage('m1', t.store, scriptedAi())
    t.state.progress.status = 'processing' as any
    const again = await processMessage('m1', t.store, scriptedAi())
    expect(again).toMatchObject({ outcome: 'application', applicationId: 'app-1' })
    expect(t.state.applications.size).toBe(1)
    expect(t.state.events.filter((e) => e.type === 'application_created')).toHaveLength(1)
  })

  it('skips messages that are already done', async () => {
    await processMessage('m1', t.store, scriptedAi())
    const ai = scriptedAi()
    expect(await processMessage('m1', t.store, ai)).toEqual({ kind: 'skipped' })
    expect(ai.qualify).not.toHaveBeenCalled()
  })

  it('rejects duplicates inside the dedupe window and respects the per-chat daily limit', async () => {
    t = createTestStore({ duplicates: 1 })
    expect(await processMessage('m1', t.store, scriptedAi())).toMatchObject({ outcome: 'filtered_out' })
    expect(t.state.reason).toMatch(/Повтор/)

    t = createTestStore({ todayCount: 20 })
    expect(await processMessage('m1', t.store, scriptedAi())).toMatchObject({ outcome: 'filtered_out' })
    expect(t.state.reason).toMatch(/лимит 20/)
  })

  it('does not process messages for paused or missing categories', async () => {
    t = createTestStore({ category: { status: 'paused' } })
    const ai = scriptedAi()
    expect(await processMessage('m1', t.store, ai)).toMatchObject({ outcome: 'filtered_out' })
    t = createTestStore({ category: null })
    expect(await processMessage('m1', t.store, ai)).toMatchObject({ outcome: 'filtered_out' })
    expect(ai.qualify).not.toHaveBeenCalled()
  })
})

describe('AI response schemas', () => {
  it('accept only private/chat routes', () => {
    expect(routingSchema.safeParse({ destination: 'private', reason: 'x' }).success).toBe(true)
    expect(routingSchema.safeParse({ destination: 'dm', reason: 'x' }).success).toBe(false)
  })
  it('require confidence within 0..1', () => {
    expect(qualificationSchema.safeParse({ relevant: true, confidence: 1.2, reason: '' }).success).toBe(false)
  })
})

describe('textHash', () => {
  it('ignores case, ё/е and whitespace', () => {
    expect(textHash('Нужна  ЁЛКА\n')).toBe(textHash('нужна елка'))
    expect(textHash('a')).not.toBe(textHash('b'))
  })
})
