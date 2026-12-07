import type { Destination, PromptStage } from '../types'

export interface QualificationOutput {
  relevant: boolean
  confidence: number
  reason: string
}

export interface RoutingOutput {
  destination: Destination
  reason: string
}

export interface PromptTestRequest {
  stage: PromptStage
  systemPrompt: string
  model: string
  temperature: number
  message: string
  context: { categoryName: string; categoryDescription: string; chatTitle?: string }
}

export interface PromptTestResponse<T> {
  output: T
  model: string
  latencyMs: number
  usage: { inputTokens: number | null; outputTokens: number | null }
}

export type BatchVerdict = 'passed' | 'rejected'

export interface BatchTestItem {
  messageId: string
  text: string
  receivedAt: string
  author: string
  chatTitle: string
  /** Saved verdict of the live pipeline; null — AI № 1 had not checked it yet. */
  before: BatchVerdict | null
  beforeConfidence: number | null
  /** Operator verdict (👍 → passed, 👎 → rejected); only in the feedback source. */
  expected: BatchVerdict | null
  after: BatchVerdict | 'error'
  confidence: number | null
  reason: string
  error: string | null
}

export type BatchSource = 'recent' | 'feedback'

export interface BatchTestResponse {
  model: string
  source: BatchSource
  items: BatchTestItem[]
  usage: { inputTokens: number; outputTokens: number }
}

/** Runs a draft AI № 1 prompt over the category's latest real messages; nothing is saved or sent. */
export async function runBatchPromptTest(req: {
  categoryId: string
  systemPrompt: string
  model: string
  temperature: number
  minConfidence: number
  limit: number
  source: BatchSource
}): Promise<BatchTestResponse> {
  const res = await fetch('/api/prompt-test/batch', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(req),
  })
  const json = await res.json().catch(() => ({ error: `Ошибка ${res.status}` }))
  if (!res.ok) throw new Error(json.error ?? `Ошибка ${res.status}`)
  return json as BatchTestResponse
}

/** Реальный вызов модели через серверный маршрут и Vercel AI Gateway. */
export async function runPromptTest<T>(req: PromptTestRequest): Promise<PromptTestResponse<T>> {
  const res = await fetch('/api/prompt-test', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(req),
  })
  const json = await res.json().catch(() => ({ error: `Ошибка ${res.status}` }))
  if (!res.ok) throw new Error(json.error ?? `Ошибка ${res.status}`)
  return json as PromptTestResponse<T>
}
