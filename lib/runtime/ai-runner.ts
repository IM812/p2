import { createOpenAICompatible } from '@ai-sdk/openai-compatible'
import { createGateway, generateText, type LanguageModel, Output } from 'ai'
import { z } from 'zod'
import { taskForStage } from '../ai-tasks'
import { runQualification, runRouting, type StageCall } from '../pipeline/ai'
import { type AiRunner, PipelineConfigError } from '../pipeline/process'
import { q1 } from '../server/db'
import { hasThread, threadCardLines } from '../pipeline/thread'
import type { AppSettings, MessageThread } from '../types'
import { type AiCallStage, recordAiCall } from './ai-usage'
import { getSecret } from './secrets'

export interface AiConfig {
  provider: AppSettings['aiProvider']
  baseUrl: string
  apiKey: string | null
  keySource: 'panel' | 'env' | 'platform' | null
}

export async function loadAiConfig(): Promise<AiConfig> {
  const row = await q1<{ data: AppSettings }>('select data from app_settings where id = 1')
  const provider = row?.data.aiProvider ?? 'vercel-ai-gateway'
  const secret = await getSecret('ai_api_key')
  const gatewayEnv = process.env.AI_GATEWAY_API_KEY?.trim()
  let apiKey = secret?.value ?? null
  let keySource: AiConfig['keySource'] = secret?.source ?? null
  if (!apiKey && provider === 'vercel-ai-gateway') {
    if (gatewayEnv) {
      apiKey = gatewayEnv
      keySource = 'env'
    } else if (process.env.VERCEL_OIDC_TOKEN) {
      keySource = 'platform'
    }
  }
  return { provider, baseUrl: row?.data.aiBaseUrl?.trim() ?? '', apiKey, keySource }
}

export function aiReady(c: AiConfig) {
  if (c.provider === 'openai-compatible') return !!c.apiKey && !!c.baseUrl
  return !!c.apiKey || c.keySource === 'platform'
}

export function aiProblem(c: AiConfig) {
  if (c.provider === 'openai-compatible') {
    if (!c.baseUrl) return 'AI: укажите Base URL OpenAI-совместимого API в настройках'
    if (!c.apiKey) return 'AI: укажите API-ключ в настройках'
    return null
  }
  return aiReady(c) ? null : 'AI: укажите API-ключ Vercel AI Gateway в настройках'
}

/** Shown in the provider's usage stats (VseGPT, OpenRouter): which feature spent the money. ASCII only — VseGPT rejects other characters. */
export function aiTitle(stage?: string) {
  return stage ? `TG Parser ${stage.replace(/[^A-Za-z0-9 _-]/g, '')}` : 'TG Parser'
}

export function resolveModel(c: AiConfig, modelId: string, stage?: string): LanguageModel {
  if (c.provider === 'openai-compatible') {
    const title = aiTitle(stage)
    // Without structured outputs the JSON schema is dropped and small models answer loosely (flaky verdicts).
    return createOpenAICompatible({
      name: 'custom',
      baseURL: c.baseUrl.replace(/\/+$/, ''),
      apiKey: c.apiKey ?? undefined,
      supportsStructuredOutputs: true,
      headers: { 'X-Title': title },
    })(modelId)
  }
  // Without a key the platform (OIDC on Vercel) authenticates the plain model string.
  return c.apiKey ? createGateway({ apiKey: c.apiKey })(modelId) : modelId
}

async function withModel(call: StageCall, stage: AiCallStage) {
  const config = await loadAiConfig()
  const problem = aiProblem(config)
  if (problem) throw new PipelineConfigError(problem)
  return { ...call, languageModel: resolveModel(config, call.model, stage) }
}

export const configuredAi: AiRunner = {
  async qualify(call) {
    return runQualification(await withModel(call, 'qualification'))
  },
  async route(call) {
    return runRouting(await withModel(call, 'routing'))
  },
}

export interface ReplyRequest {
  prompt: string
  /** '' — workspace default model. */
  model?: string
  message: string
  authorName: string
  chatTitle: string
  categoryName: string
  destination: 'private' | 'chat'
  timeoutMs?: number
  thread?: MessageThread | null
  /** Tried in order when the main model fails (outage, quota, removed model). */
  fallbackModels?: string[]
  /** Reviewer's remark on the previous draft; the model rewrites with it in mind. */
  feedback?: string
}

/**
 * Runs `call` with the main model, then each fallback in priority order. A config problem is not retried —
 * another model would fail the same way.
 */
export async function withFallback<T>(models: string[], call: (model: string) => Promise<T>): Promise<T> {
  const queue = [...new Set(models.map((m) => m.trim()).filter(Boolean))]
  let last: unknown
  for (const model of queue) {
    try {
      return await call(model)
    } catch (err) {
      if (err instanceof PipelineConfigError) throw err
      last = err
    }
  }
  throw last ?? new Error('Не задана модель')
}

/** Writes the first message to an application's author with the category's model, else the workspace default. */
export async function writeReply(r: ReplyRequest) {
  const config = await loadAiConfig()
  const problem = aiProblem(config)
  if (problem) throw new PipelineConfigError(problem)
  const main = r.model?.trim() || (await defaultModelFor('reply'))
  return withFallback([main, ...(r.fallbackModels ?? [])], (model) => writeReplyWith(config, model, r))
}

/** A first DM from a sender: the author is a lead, so the reply is an offer of the category's service. */
const privateReplyRules = (categoryName: string) => `Кто ты: исполнитель услуг из категории «${categoryName}». Автор — потенциальный клиент; ты предлагаешь ему свою помощь, а не консультируешь и не откликаешься как соискатель.

Обязательные правила (важнее любых других указаний):
- Обращайся на «вы», даже если автор пишет на «ты».
- Обращайся только по имени, без фамилии, и только если это похоже на настоящее имя человека; латиницу пиши как есть, без транслитерации.
- Пиши от первого лица без гендерных форм с отметками: не «увидел(а)», а «вижу», «заметил ваше сообщение» и т. п.
- Сошлись на конкретную задачу из сообщения своими словами, не пересказывай его целиком.
- Закончи одним простым вопросом или предложением обсудить детали.
- Без ссылок, смайликов, цен, сроков и обещаний, которых нет в сообщении.`

/**
 * A spammer's public reply in the chat: who the account is, its tone, length and limits come from the category prompt
 * alone, so a commenter-style persona is not turned back into a sales pitch.
 */
const CHAT_REPLY_RULES = `Ты отвечаешь на сообщение автора в общем чате, ответ увидят все участники. Роль, тон, длину, обращение и ограничения задаёт промпт выше — следуй ему точнее всего.

Обязательные правила:
- Не обращайся к автору по имени, если промпт прямо этого не просит.
- Без ссылок, цен, сроков и обещаний, которых нет в сообщении.
- Не выдумывай факты, цифры и личный опыт.`

async function writeReplyWith(config: AiConfig, model: string, r: ReplyRequest) {
  const result = await generateText({
    model: resolveModel(config, model, 'reply'),
    instructions: `${r.prompt.trim()}

${r.destination === 'chat' ? CHAT_REPLY_RULES : privateReplyRules(r.categoryName)}

Правила вывода: верни только текст одного сообщения — без кавычек, пояснений, подписи и вариантов. Не более 700 символов.`,
    prompt: [
      `Категория: ${r.categoryName}`,
      `Чат: «${r.chatTitle}»`,
      `Автор: ${r.authorName}`,
      `Куда отправится ответ: ${r.destination === 'private' ? 'в личные сообщения автору' : 'ответом на его сообщение в общем чате'}`,
      ...(hasThread(r.thread) ? ['', 'Контекст переписки (чтобы понять, о чём речь; не цитируй его):', ...threadCardLines(r.thread, 400)] : []),
      '',
      'Сообщение автора:',
      '"""',
      r.message,
      '"""',
      ...(r.feedback ? ['', `Предыдущий вариант ответа не прошёл проверку: ${r.feedback}`, 'Напиши новый вариант с учётом замечания.'] : []),
    ].join('\n'),
    temperature: 0.7,
    maxRetries: 2,
    abortSignal: AbortSignal.timeout(r.timeoutMs ?? 45_000),
  })
  await recordAiCall({ stage: 'reply', model, usage: { inputTokens: result.usage.inputTokens ?? null, outputTokens: result.usage.outputTokens ?? null } })
  const text = result.text.trim().replace(/^["«]|["»]$/g, '').trim()
  if (!text) throw new Error('Нейросеть вернула пустой ответ')
  return text.slice(0, 4000)
}

/** The model for a stage with no model of its own: the task's model, else the workspace default. */
export async function defaultModelFor(stage: AiCallStage) {
  const settings = await q1<{ data: AppSettings }>('select data from app_settings where id = 1')
  const task = taskForStage(stage)
  return (task && settings?.data.taskModels?.[task]?.trim()) || settings?.data.defaultModel || 'openai/gpt-5-mini'
}

const replyCheckSchema = z.object({
  pass: z.boolean().describe('true — сообщение можно отправлять; false — нельзя'),
  reason: z.string().describe('Коротко: что не так (пусто, если pass = true)'),
})

/**
 * Category's own acceptance check for a generated reply. The operator writes the criteria in plain words; legacy
 * prompts that ask for a bare "True"/"False" work too because the verdict is a structured boolean.
 */
export async function checkReply(r: {
  prompt: string
  model?: string
  fallbackModels?: string[]
  categoryId: string | null
  message: string
  reply: string
  destination: 'private' | 'chat'
}) {
  return generateJson(replyCheckSchema, {
    stage: 'reply_check',
    categoryId: r.categoryId,
    model: r.model,
    fallbackModels: r.fallbackModels,
    temperature: 0,
    timeoutMs: 30_000,
    instructions: `${r.prompt.trim()}

Ты проверяешь сообщение, которое ${r.destination === 'chat' ? 'будет отправлено ответом в общий чат' : 'будет отправлено автору в личные сообщения'}, перед отправкой. Оцени его по критериям выше. Если критерии требуют ответа True/False — True значит pass = true.`,
    prompt: ['Исходное сообщение автора:', '"""', r.message.slice(0, 2000), '"""', '', 'Сообщение на проверку:', '"""', r.reply, '"""'].join('\n'),
  })
}

/**
 * Structured call for the dialog, provocation and chat-tagging features: same provider resolution as the pipeline,
 * usage recorded under `stage`, output re-validated against the schema.
 */
export async function generateJson<S extends z.ZodTypeAny>(
  schema: S,
  r: {
    stage: AiCallStage
    instructions: string
    prompt: string
    model?: string
    fallbackModels?: string[]
    categoryId?: string | null
    temperature?: number
    timeoutMs?: number
  },
): Promise<z.infer<S>> {
  const config = await loadAiConfig()
  const problem = aiProblem(config)
  if (problem) throw new PipelineConfigError(problem)
  const main = r.model?.trim() || (await defaultModelFor(r.stage))
  return withFallback([main, ...(r.fallbackModels ?? [])], (model) => generateJsonWith(config, model, schema, r))
}

async function generateJsonWith<S extends z.ZodTypeAny>(
  config: AiConfig,
  model: string,
  schema: S,
  r: { stage: AiCallStage; instructions: string; prompt: string; categoryId?: string | null; temperature?: number; timeoutMs?: number },
): Promise<z.infer<S>> {
  const result = await generateText({
    model: resolveModel(config, model, r.stage),
    instructions: `${r.instructions}\n\nОтвет верни строго в формате JSON.`,
    prompt: r.prompt,
    temperature: r.temperature ?? 0.6,
    maxRetries: 2,
    abortSignal: AbortSignal.timeout(r.timeoutMs ?? 60_000),
    output: Output.object({ schema }),
  })
  await recordAiCall({ stage: r.stage, model, categoryId: r.categoryId ?? null, usage: { inputTokens: result.usage.inputTokens ?? null, outputTokens: result.usage.outputTokens ?? null } })
  return schema.parse(result.output) as z.infer<S>
}

/** For the prompt tester: same provider resolution, but errors are thrown as plain messages. */
export async function resolveStageCall(call: StageCall) {
  return withModel(call, 'test')
}
