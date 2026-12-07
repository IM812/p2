import { describe, expect, it } from 'vitest'
import { SIMILARITY_LIMIT, textSimilarity } from '../lib/neurocomment'
import { contextDependent, normalizeThread, threadCardLines, threadPrompt } from '../lib/pipeline/thread'
import type { MessageThread } from '../lib/types'

const thread: MessageThread = {
  replyTo: { author: 'Анна', text: 'Делаю логотипы под ключ', sameAuthor: false },
  before: [{ author: 'Иван', text: 'Нужен дизайн логотипа для кофейни', sameAuthor: true }],
}

describe('message thread', () => {
  it('puts context before the evaluated message and marks the author', () => {
    const p = threadPrompt(thread)
    expect(p).toContain('Иван (автор сообщения): Нужен дизайн логотипа для кофейни')
    expect(p).toContain('> Анна: Делаю логотипы под ключ')
    expect(p).toContain('Оценивай последнее сообщение')
  })

  it('is silent without context', () => {
    expect(threadPrompt(null)).toBe('')
    expect(threadPrompt({ replyTo: null, before: [] })).toBe('')
    expect(threadCardLines({ replyTo: null, before: [] })).toEqual([])
  })

  it('does not reuse cached verdicts for short or reply messages with context', () => {
    expect(contextDependent('а сколько стоит?', thread)).toBe(true)
    expect(contextDependent('а сколько стоит?', null)).toBe(false)
    const longAd = 'Ищем дизайнера для разработки фирменного стиля сети кофеен, нужен логотип, паттерны, упаковка и вывески, бюджет обсуждаем лично'
    expect(contextDependent(longAd, { replyTo: null, before: thread.before })).toBe(false)
    expect(contextDependent(longAd, thread)).toBe(true)
  })

  it('normalizes stored snapshots defensively', () => {
    expect(normalizeThread(null)).toBeNull()
    expect(normalizeThread({ before: [{ author: 'A', text: '  ' }, { author: 'B', text: 'ok' }], replyTo: 5 })).toEqual({
      replyTo: null,
      before: [{ author: 'B', text: 'ok', sameAuthor: false }],
    })
  })
})

describe('comment similarity', () => {
  it('flags reworded copies and lets different comments through', () => {
    const a = 'Согласен, без нормальной аналитики любая реклама превращается в лотерею'
    const b = 'Согласен, без нормальной аналитики любая реклама превращается в лотерею, проверено'
    const c = 'Интересно, как вы считали окупаемость первых кампаний?'
    expect(textSimilarity(a, b)).toBeGreaterThanOrEqual(SIMILARITY_LIMIT)
    expect(textSimilarity(a, c)).toBeLessThan(SIMILARITY_LIMIT)
    expect(textSimilarity('Ёлка', 'елка')).toBe(1)
  })
})
