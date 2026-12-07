import { z } from 'zod'
import { runQualification, runRouting } from '@/lib/pipeline/ai'
import { resolveStageCall } from '@/lib/runtime/ai-runner'
import { recordAiCall } from '@/lib/runtime/ai-usage'
import { requireAdmin } from '@/lib/server/admin-session'

export const maxDuration = 60

const requestSchema = z.object({
  stage: z.enum(['qualification', 'routing']),
  systemPrompt: z.string().trim().min(1).max(20_000),
  model: z.string().trim().regex(/^[\w.:/@+-]{2,200}$/, 'Некорректный идентификатор модели'),
  temperature: z.number().min(0).max(1),
  message: z.string().trim().min(1).max(4_000),
  context: z.object({
    categoryName: z.string().max(200),
    categoryDescription: z.string().max(2_000),
    chatTitle: z.string().max(300).optional(),
  }),
})

export async function POST(req: Request) {
  const denied = await requireAdmin()
  if (denied) return denied
  let body: unknown
  try {
    body = await req.json()
  } catch {
    return Response.json({ error: 'Некорректный JSON в запросе' }, { status: 400 })
  }
  const parsed = requestSchema.safeParse(body)
  if (!parsed.success) {
    return Response.json({ error: parsed.error.issues.map((i) => i.message).join('; ') }, { status: 400 })
  }
  const { stage, ...call } = parsed.data
  try {
    const resolved = await resolveStageCall({ ...call, maxRetries: 1 })
    const result = stage === 'qualification' ? await runQualification(resolved) : await runRouting(resolved)
    await recordAiCall({ stage: 'test', model: call.model, usage: result.usage })
    return Response.json({ ...result, model: call.model })
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Неизвестная ошибка AI-провайдера'
    return Response.json({ error: message }, { status: 502 })
  }
}
