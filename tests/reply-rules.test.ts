import { describe, expect, it, vi } from 'vitest'
import { hitsStopWord, normalizeReplyRules } from '../lib/category-settings'

vi.mock('../lib/server/db', () => ({ q: vi.fn(), q1: vi.fn() }))

describe('reply rules', () => {
  it('normalizes junk into safe defaults', () => {
    const r = normalizeReplyRules({
      onCheckFail: 'whatever',
      fallbackModels: ['openai/gpt-5-mini', 'not a model', 'openai/gpt-5-mini', ' google/gemini-2.5-flash '],
      dailyReplyLimit: -4,
      stopWords: [' Уже  нашли ', 'уже  нашли', '', 'Неактуально'],
      redirect: { enabled: 1, mode: 'x' },
    })
    expect(r.onCheckFail).toBe('regenerate')
    expect(r.fallbackModels).toEqual(['openai/gpt-5-mini', 'google/gemini-2.5-flash'])
    expect(r.dailyReplyLimit).toBe(0)
    expect(r.stopWords).toEqual(['уже  нашли', 'неактуально'])
    expect(r.redirect.enabled).toBe(true)
    expect(r.redirect.mode).toBe('template')
    expect(r.redirect.template).not.toBe('')
  })

  it('matches stop words as whole words and phrases', () => {
    const words = ['уже нашли', 'дорого']
    expect(hitsStopWord('Спасибо, мы УЖЕ   нашли мастера', words)).toBe('уже нашли')
    expect(hitsStopWord('Слишком дорого!', words)).toBe('дорого')
    expect(hitsStopWord('Недорогой вариант есть?', words)).toBeNull()
    expect(hitsStopWord('Ещё ищем', [])).toBeNull()
  })
})

describe('withFallback', () => {
  it('tries models in priority order and stops at the first success', async () => {
    const { withFallback } = await import('../lib/runtime/ai-runner')
    const tried: string[] = []
    const out = await withFallback(['a/one', 'b/two', 'c/three', 'a/one'], async (m) => {
      tried.push(m)
      if (m !== 'b/two') throw new Error(`${m} down`)
      return m
    })
    expect(out).toBe('b/two')
    expect(tried).toEqual(['a/one', 'b/two'])
  })

  it('throws the last error when every model fails', async () => {
    const { withFallback } = await import('../lib/runtime/ai-runner')
    await expect(withFallback(['a/one', 'b/two'], async (m) => Promise.reject(new Error(`${m} down`)))).rejects.toThrow('b/two down')
  })
})
