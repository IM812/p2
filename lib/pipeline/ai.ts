import { generateText, type LanguageModel, Output } from 'ai'
import { z } from 'zod'
import type { MessageThread } from '../types'
import { threadPrompt } from './thread'

export const qualificationSchema = z.object({
  relevant: z.boolean().describe('Соответствует ли сообщение критериям категории'),
  confidence: z.number().min(0).max(1).describe('Уверенность от 0 до 1'),
  reason: z.string().describe('Краткое обоснование решения'),
})

export const routingSchema = z.object({
  destination: z.enum(['private', 'chat']).describe('private — личные сообщения, chat — исходный чат'),
  reason: z.string().describe('Краткое обоснование выбора маршрута'),
})

export type QualificationOutput = z.infer<typeof qualificationSchema>
export type RoutingOutput = z.infer<typeof routingSchema>

export interface PromptContext {
  categoryName: string
  categoryDescription: string
  chatTitle?: string
}

export interface StageCall {
  systemPrompt: string
  model: string
  /** Resolved provider model (own API key / OpenAI-compatible endpoint). Falls back to `model` via AI Gateway. */
  languageModel?: LanguageModel
  temperature: number
  message: string
  context: PromptContext
  timeoutMs?: number
  maxRetries?: number
  /** Operator 👍/👎 on earlier messages of the category — they outrank the model's own judgement. */
  examples?: OperatorExample[]
  /** Replied-to and preceding messages, so short replies are judged in context. */
  thread?: MessageThread | null
}

export interface OperatorExample {
  text: string
  relevant: boolean
}

/** Every lead category looks for people who need something; ads from those who sell it are the most common false positive. */
const QUALIFY_GUARD = `Отличай запрос от предложения. Заявка — сообщение человека, которому что-то нужно. Если автор сам рекламирует или предлагает свои услуги/товары (портфолио, «пишите в ЛС», цены, контакты для заказа, «беру в работу», риторический вопрос вроде «Нужен сайт?» с ответом «мы сделаем»), это не заявка — relevant: false, если промпт категории прямо не просит искать исполнителей.`

function examplesBlock(examples: OperatorExample[] | undefined) {
  if (!examples?.length) return ''
  const lines = examples.map((e) => `${e.relevant ? 'ПОДХОДИТ' : 'НЕ ПОДХОДИТ'}: """${e.text.replace(/\s+/g, ' ').slice(0, 300)}"""`)
  return `\n\nРешения оператора по прошлым сообщениям этой категории. Они важнее твоего мнения: похожие сообщения оценивай так же.\n${lines.join('\n')}`
}

export interface StageResult<T> {
  output: T
  latencyMs: number
  usage: { inputTokens: number | null; outputTokens: number | null }
}

export function fillTemplate(text: string, ctx: PromptContext) {
  return text
    .replaceAll('{category}', ctx.categoryName)
    .replaceAll('{category_description}', ctx.categoryDescription)
    .replaceAll('{chat_title}', ctx.chatTitle ?? 'не указан')
}

async function runStage<S extends z.ZodTypeAny>(schema: S, call: StageCall, guard = ''): Promise<StageResult<z.infer<S>>> {
  const started = Date.now()
  const prompt = `${threadPrompt(call.thread)}Сообщение из Telegram-чата${call.context.chatTitle ? ` «${call.context.chatTitle}»` : ''}:\n"""\n${call.message}\n"""`
  const result = await generateText({
    model: call.languageModel ?? call.model,
    // OpenAI-compatible providers (VseGPT, OpenRouter…) use json_object mode, which OpenAI rejects unless the word "JSON" appears in the messages.
    instructions: `${fillTemplate(call.systemPrompt, call.context)}${guard ? `\n\n${guard}` : ''}${examplesBlock(call.examples)}\n\nОтвет верни строго в формате JSON.`,
    prompt,
    temperature: call.temperature,
    maxRetries: call.maxRetries ?? 2,
    abortSignal: call.timeoutMs ? AbortSignal.timeout(call.timeoutMs) : undefined,
    output: Output.object({ schema }),
  })
  // Re-validate: a provider returning an out-of-range route must never reach the database.
  const output = schema.parse(result.output) as z.infer<S>
  return {
    output,
    latencyMs: Date.now() - started,
    usage: { inputTokens: result.usage.inputTokens ?? null, outputTokens: result.usage.outputTokens ?? null },
  }
}

export const runQualification = (call: StageCall) => runStage(qualificationSchema, call, QUALIFY_GUARD)
export const runRouting = (call: StageCall) => runStage(routingSchema, call)
