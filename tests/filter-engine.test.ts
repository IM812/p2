import { describe, expect, it } from 'vitest'
import { evaluateFilters } from '../lib/filter-engine'
import type { FilterRule } from '../lib/types'

const rule = (p: Partial<FilterRule>): FilterRule => ({
  id: p.id ?? Math.random().toString(36),
  name: p.name ?? 'rule',
  categoryId: p.categoryId ?? 'cat',
  chatId: p.chatId ?? null,
  type: p.type ?? 'include_any',
  matchMode: p.matchMode ?? 'word',
  values: p.values ?? [],
  priority: p.priority ?? 100,
  active: p.active ?? true,
  createdAt: '2026-01-01T00:00:00Z',
})

describe('evaluateFilters', () => {
  const ctx = { categoryId: 'cat', chatId: 'chat1' }

  it('rejects when the category has no active rules', () => {
    const r = evaluateFilters('нужен ремонт', [rule({ values: ['ремонт'], active: false })], ctx)
    expect(r.passed).toBe(false)
    expect(r.reason).toMatch(/нет активных правил/)
  })

  it('passes on any keyword and records the match', () => {
    const r = evaluateFilters('Ищу мастера по ремонту квартиры', [rule({ name: 'kw', values: ['мастера', 'плиточник'] })], ctx)
    expect(r.passed).toBe(true)
    expect(r.matches).toEqual([expect.objectContaining({ ruleName: 'kw', value: 'мастера' })])
  })

  describe('reply to a post', () => {
    const donor = rule({ values: ['перевела|скинула|куда перевести + бойцам|фронт|сбор'] })
    const stop = rule({ type: 'exclude_any', values: ['реквизиты'] })
    const post = 'Открываем сбор бойцам на тепловизор, реквизиты в закрепе'

    it('a short reply takes the missing combo part from the parent post', () => {
      expect(evaluateFilters('Перевела 500', [donor], ctx).passed).toBe(false)
      expect(evaluateFilters('Перевела 500', [donor], { ...ctx, replyToText: post }).passed).toBe(true)
    })

    it('the reply itself must contribute at least one part', () => {
      expect(evaluateFilters('Спасибо вам', [donor], { ...ctx, replyToText: post }).passed).toBe(false)
    })

    it('stop-words in the parent post do not reject the reply', () => {
      expect(evaluateFilters('Куда перевести?', [donor, stop], { ...ctx, replyToText: post }).passed).toBe(true)
      expect(evaluateFilters('Куда перевести? реквизиты', [donor, stop], { ...ctx, replyToText: post }).passed).toBe(false)
    })

    it('a single-part value still has to be in the reply', () => {
      expect(evaluateFilters('Спасибо', [rule({ values: ['сбор'] })], { ...ctx, replyToText: post }).passed).toBe(false)
    })
  })

  it('stop-words win over keywords', () => {
    const rules = [rule({ values: ['ремонт'] }), rule({ name: 'stop', type: 'exclude_any', values: ['реклама'] })]
    const r = evaluateFilters('Ремонт квартир, реклама', rules, ctx)
    expect(r.passed).toBe(false)
    expect(r.reason).toMatch(/Стоп-слово «реклама»/)
  })

  it('combo value needs every part, in any order', () => {
    const rules = [rule({ name: 'kw', matchMode: 'substring', values: ['помоч + бойц'] })]
    expect(evaluateFilters('Подскажите, как помочь нашим бойцам?', rules, ctx).passed).toBe(true)
    expect(evaluateFilters('Бойцы вернулись, надо помочь с ремонтом', rules, ctx).passed).toBe(true)
    expect(evaluateFilters('Бойцы вернулись домой', rules, ctx).passed).toBe(false)
  })

  it('combo parts accept "|" alternatives; word mode keeps word boundaries per alternative', () => {
    const sub = [rule({ name: 'kw', matchMode: 'substring', values: ['пожертв|задонат + фронт|бойц'] })]
    expect(evaluateFilters('Куда задонатить на фронт?', sub, ctx).passed).toBe(true)
    expect(evaluateFilters('Хочу пожертвовать бойцам', sub, ctx).passed).toBe(true)
    expect(evaluateFilters('Хочу пожертвовать приюту', sub, ctx).passed).toBe(false)
    const word = [rule({ name: 'kw', matchMode: 'word', values: ['сво + помочь|сбор'] })]
    expect(evaluateFilters('Открыт сбор для ребят на СВО', word, ctx).passed).toBe(true)
    expect(evaluateFilters('Помочь своим соседям', word, ctx).passed).toBe(false)
  })

  it('combo stop-word only blocks when all parts are present', () => {
    const rules = [rule({ values: ['фонд'] }), rule({ name: 'stop', type: 'exclude_any', matchMode: 'substring', values: ['призов + фонд'] })]
    expect(evaluateFilters('Посоветуйте фонд', rules, ctx).passed).toBe(true)
    expect(evaluateFilters('Призовой фонд турнира', rules, ctx).passed).toBe(false)
  })

  it('requires every value of an include_all rule', () => {
    const rules = [rule({ type: 'include_all', values: ['москва', 'срочно'] })]
    expect(evaluateFilters('Москва, нужен электрик', rules, ctx).passed).toBe(false)
    expect(evaluateFilters('Москва, срочно нужен электрик', rules, ctx).passed).toBe(true)
  })

  it('word mode does not match inside other words; substring mode does', () => {
    expect(evaluateFilters('кот', [rule({ values: ['кот'] })], ctx).passed).toBe(true)
    expect(evaluateFilters('который час', [rule({ values: ['кот'] })], ctx).passed).toBe(false)
    expect(evaluateFilters('который час', [rule({ values: ['кот'], matchMode: 'substring' })], ctx).passed).toBe(true)
  })

  it('treats ё and е as the same letter, case-insensitively', () => {
    expect(evaluateFilters('Нужна ЁЛКА', [rule({ values: ['елка'] })], ctx).passed).toBe(true)
  })

  it('applies chat-bound rules only to that chat and ignores other categories', () => {
    const rules = [rule({ values: ['ремонт'] }), rule({ type: 'exclude_any', values: ['ремонт'], chatId: 'chat2' }), rule({ categoryId: 'other', type: 'exclude_any', values: ['ремонт'] })]
    expect(evaluateFilters('ремонт', rules, ctx).passed).toBe(true)
    expect(evaluateFilters('ремонт', rules, { categoryId: 'cat', chatId: 'chat2' }).passed).toBe(false)
  })
})
