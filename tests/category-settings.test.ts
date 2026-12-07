import { describe, expect, it } from 'vitest'
import { isStopRequest, isWithinSchedule, nextScheduleOpening, normalizeSchedule } from '../lib/category-settings'
import { parseAuthorLine } from '../lib/api/guard'

const TZ = 'Europe/Moscow'
const weekdays = normalizeSchedule({ enabled: true, days: [1, 2, 3, 4, 5], from: '09:00', to: '18:00' })

describe('category schedule', () => {
  it('is open inside the window on a working day', () => {
    // Wednesday 2026-11-11 12:00 MSK = 09:00 UTC
    expect(isWithinSchedule(weekdays, TZ, new Date('2026-11-11T09:00:00Z'))).toBe(true)
    expect(isWithinSchedule(weekdays, TZ, new Date('2026-11-11T16:00:00Z'))).toBe(false)
    // Saturday
    expect(isWithinSchedule(weekdays, TZ, new Date('2026-11-14T09:00:00Z'))).toBe(false)
  })

  it('handles overnight windows on the day they start', () => {
    const night = normalizeSchedule({ enabled: true, days: [5], from: '22:00', to: '06:00' })
    expect(isWithinSchedule(night, TZ, new Date('2026-11-13T20:00:00Z'))).toBe(true) // Fri 23:00
    expect(isWithinSchedule(night, TZ, new Date('2026-11-14T01:00:00Z'))).toBe(true) // Sat 04:00
    expect(isWithinSchedule(night, TZ, new Date('2026-11-15T01:00:00Z'))).toBe(false) // Sun 04:00
  })

  it('finds the next opening', () => {
    const next = nextScheduleOpening(weekdays, TZ, new Date('2026-11-14T09:00:00Z'))
    expect(next?.toISOString()).toBe('2026-11-16T06:00:00.000Z') // Monday 09:00 MSK
  })

  it('treats a disabled schedule as always open', () => {
    expect(isWithinSchedule(normalizeSchedule({ enabled: false }), TZ, new Date('2026-11-14T01:00:00Z'))).toBe(true)
  })
})

describe('stop requests', () => {
  it('recognises requests to stop writing', () => {
    expect(isStopRequest('Не пишите мне больше')).toBe(true)
    expect(isStopRequest('СТОП')).toBe(true)
    expect(isStopRequest('Сколько стоит покраска?')).toBe(false)
  })
})

describe('author import lines', () => {
  it('reads ids, usernames, links and CSV rows', () => {
    expect(parseAuthorLine('123456789')).toEqual({ telegramId: '123456789', username: null })
    expect(parseAuthorLine('@Perekup_Max')).toEqual({ telegramId: null, username: 'perekup_max' })
    expect(parseAuthorLine('https://t.me/spam_bot_x')).toEqual({ telegramId: null, username: 'spam_bot_x' })
    expect(parseAuthorLine('987654321;@dealer_one;Иван')).toEqual({ telegramId: '987654321', username: 'dealer_one' })
    expect(parseAuthorLine('просто текст')).toBeNull()
  })
})
