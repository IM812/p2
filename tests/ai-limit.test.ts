import { describe, expect, it } from 'vitest'
import { limitAi } from '../lib/pipeline/limit'
import type { AiRunner } from '../lib/pipeline/process'

describe('limitAi', () => {
  it('never runs more AI calls at once than the limit and finishes every call', async () => {
    let active = 0
    let peak = 0
    const slow = async () => {
      active++
      peak = Math.max(peak, active)
      await new Promise((r) => setTimeout(r, 5))
      active--
      return { output: { relevant: false, confidence: 0, reason: '' }, latencyMs: 5 }
    }
    const base = { qualify: slow, route: slow } as unknown as AiRunner
    const ai = limitAi(base, 3)
    const calls = Array.from({ length: 20 }, (_, i) => (i % 2 ? ai.qualify({} as never) : ai.route({} as never)))
    const results = await Promise.all(calls)
    expect(results).toHaveLength(20)
    expect(peak).toBe(3)
  })

  it('releases the slot when a call throws', async () => {
    const failing = { qualify: async () => Promise.reject(new Error('boom')), route: async () => Promise.reject(new Error('boom')) } as unknown as AiRunner
    const ai = limitAi(failing, 1)
    await expect(ai.qualify({} as never)).rejects.toThrow('boom')
    await expect(ai.route({} as never)).rejects.toThrow('boom')
  })
})
