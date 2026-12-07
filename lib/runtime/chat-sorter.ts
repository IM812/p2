import 'server-only'
import { generateText, Output } from 'ai'
import { z } from 'zod'
import { ServiceError } from '../api/service'
import { q1 } from '../server/db'
import type { AppSettings, ID } from '../types'
import { aiProblem, loadAiConfig, resolveModel } from './ai-runner'

const BATCH = 150

interface ChatRef {
  id: ID
  title: string | null
  username: string | null
}

const schema = z.object({ picked: z.array(z.number().int()) })

/** Returns ids of chats where requests for the category are likely; judged only by title and @username. */
export async function pickRelevantChats(category: { name: string; description: string }, chats: ChatRef[]) {
  const config = await loadAiConfig()
  const problem = aiProblem(config)
  if (problem) throw new ServiceError(problem)
  const settings = await q1<{ data: AppSettings }>('select data from app_settings where id = 1')
  // Nano models are fine for per-message checks but pick almost every chat here; sorting is a rare one-off, so use the mini of the same family.
  const baseModel = settings?.data.defaultModel || 'openai/gpt-5-mini'
  const model = resolveModel(config, baseModel.replace(/-nano\b/, '-mini'), 'chat_sort')

  const batches: ChatRef[][] = []
  for (let i = 0; i < chats.length; i += BATCH) batches.push(chats.slice(i, i + BATCH))

  const results = await Promise.all(
    batches.map(async (batch) => {
      const list = batch.map((c, i) => `${i}. ${c.title ?? '—'}${c.username ? ` (@${c.username})` : ''}`).join('\n')
      const result = await generateText({
        model,
        instructions: `Ты помогаешь настроить парсер заявок из Telegram-чатов.
Категория заявок: «${category.name}».
${category.description ? `Описание: ${category.description}` : ''}
По названию и @username чата оцени, могут ли в нём появляться такие заявки от клиентов (биржи фриланса, чаты вакансий и заказов, тематические сообщества, городские/бизнес-чаты, где ищут исполнителей).
Не выбирай личные переписки, ботов, тестовые чаты и чаты на явно другую тему.
Верни номера подходящих чатов в поле picked. Ответ — строго JSON.`,
        prompt: list,
        temperature: 0,
        maxRetries: 2,
        abortSignal: AbortSignal.timeout(90_000),
        output: Output.object({ schema }),
      })
      const { picked } = schema.parse(result.output)
      return picked.filter((i) => i >= 0 && i < batch.length).map((i) => batch[i].id)
    }),
  ).catch((err: unknown) => {
    throw new ServiceError(describeAiError(err))
  })
  return [...new Set(results.flat())]
}

function describeAiError(err: unknown) {
  const message = err instanceof Error ? err.message : String(err)
  if (/credit card/i.test(message)) return 'AI Gateway не принимает запросы: в команде Vercel не привязана карта (раздел AI Gateway в Vercel).'
  if (/timeout|aborted/i.test(message)) return 'AI не ответил вовремя, попробуйте ещё раз.'
  return `AI: ${message.slice(0, 300)}`
}
