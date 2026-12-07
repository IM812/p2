import { describe, expect, it } from 'vitest'
import { evaluateFilters } from '../lib/filter-engine'
import {
  chatSourceKeys,
  fillPlaceholders,
  normalizeInvite,
  normalizeLeadAnalysis,
  normalizePhone,
  parseBaseEntry,
  parseTelegramTarget,
  phonesInText,
  similarity,
} from '../lib/growth-settings'
import type { FilterRule } from '../lib/types'

const rule = (values: string[], type: FilterRule['type'] = 'include_any'): FilterRule =>
  ({ id: 'r1', categoryId: 'c1', chatId: null, name: 'Ключи', type, values, matchMode: 'word', priority: 1, active: true }) as unknown as FilterRule

describe('keyword masks', () => {
  it('* matches any word ending, ? exactly one character', () => {
    const rules = [rule(['прод*', 'iphone 1?'])]
    expect(evaluateFilters('Продаю диван недорого', rules, { categoryId: 'c1' }).passed).toBe(true)
    expect(evaluateFilters('Куплю iphone 15 pro', rules, { categoryId: 'c1' }).passed).toBe(true)
    expect(evaluateFilters('Куплю iphone 1', rules, { categoryId: 'c1' }).passed).toBe(false)
    expect(evaluateFilters('Распродажа', rules, { categoryId: 'c1' }).passed).toBe(false)
  })

  it('masks work as stop words too', () => {
    const rules = [rule(['диван']), { ...rule(['реклам*'], 'exclude_any'), id: 'r2' }]
    expect(evaluateFilters('Диван, рекламное объявление', rules, { categoryId: 'c1' }).passed).toBe(false)
  })
})

describe('base entries', () => {
  it('detects usernames, links, phones and ids with a note', () => {
    expect(parseBaseEntry('@Ivan_Petrov')).toEqual({ kind: 'username', value: 'ivan_petrov', note: '' })
    expect(parseBaseEntry('https://t.me/anna_k; клиент')).toEqual({ kind: 'username', value: 'anna_k', note: 'клиент' })
    expect(parseBaseEntry('8 (900) 123-45-67, Иван')).toEqual({ kind: 'phone', value: '79001234567', note: 'Иван' })
    expect(parseBaseEntry('id:123456789')).toEqual({ kind: 'user_id', value: '123456789', note: '' })
    expect(parseBaseEntry('просто текст')).toBeNull()
  })

  it('normalises phones and finds them in text', () => {
    expect(normalizePhone('+7 900 123 45 67')).toBe('79001234567')
    expect(normalizePhone('9001234567')).toBe('79001234567')
    expect(phonesInText('Звоните +7 (900) 123-45-67 или 8-912-000-11-22')).toEqual(['79001234567', '79120001122'])
  })
})

describe('settings', () => {
  it('fills defaults and clamps numbers', () => {
    const la = normalizeLeadAnalysis({ enabled: true, minRelevance: 500, model: 'not a model' })
    expect(la.enabled).toBe(true)
    expect(la.minRelevance).toBe(100)
    expect(la.model).toBe('')
    expect(la.buyPrompt.length).toBeGreaterThan(10)
    const inv = normalizeInvite({ mode: 'add', dailyLimitPerAccount: 0, joinActivity: { reactProbability: -5 } })
    expect(inv.mode).toBe('add')
    expect(inv.dailyLimitPerAccount).toBe(1)
    expect(inv.joinActivity.reactProbability).toBe(0)
  })

  it('parses telegram targets', () => {
    expect(parseTelegramTarget('@my_channel')).toEqual({ kind: 'username', value: 'my_channel' })
    expect(parseTelegramTarget('https://t.me/+AbCdEf123')).toEqual({ kind: 'invite', value: 'AbCdEf123' })
    expect(parseTelegramTarget('t.me/joinchat/XyZ')).toEqual({ kind: 'invite', value: 'XyZ' })
    expect(parseTelegramTarget('не ссылка')).toBeNull()
  })

  it('fills placeholders without dangling punctuation', () => {
    expect(fillPlaceholders('{first_name}, привет! {link}', { firstName: '', link: 'https://t.me/x' })).toBe('привет! https://t.me/x')
    expect(fillPlaceholders('Здравствуйте, {first_name}!', { firstName: 'Анна' })).toBe('Здравствуйте, Анна!')
  })

  it('scores similar requests higher', () => {
    const buyer = 'Куплю детскую коляску в Казани'
    expect(similarity(buyer, 'Продаю детскую коляску, Казань')).toBeGreaterThan(similarity(buyer, 'Сдам квартиру посуточно'))
  })

  it('keeps only valid chat sources and safe defaults for chat authors', () => {
    const s = normalizeInvite({ chatAuthors: { enabled: true, chats: ['@Krasnaya_Polyana', 'https://t.me/+AbCdEf12', 'не ссылка', '@Krasnaya_Polyana'], minLength: 9999 } })
    expect(s.chatAuthors.chats).toEqual(['@Krasnaya_Polyana', 'https://t.me/+AbCdEf12'])
    expect(s.chatAuthors.skipLinks).toBe(true)
    expect(s.chatAuthors.minLength).toBe(200)
    expect(normalizeInvite({}).chatAuthors.enabled).toBe(false)
    expect(chatSourceKeys(s.chatAuthors.chats)).toEqual({ usernames: ['krasnaya_polyana'], hashes: ['AbCdEf12'] })
  })
})
