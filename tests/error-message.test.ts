import { describe, expect, it } from 'vitest'
import { describeServerError } from '../lib/server/error-message'

describe('describeServerError', () => {
  it('explains a missing migration instead of a generic error', () => {
    const r = describeServerError(Object.assign(new Error('column "bot_message_id" does not exist'), { code: '42703' }))
    expect(r.status).toBe(500)
    expect(r.message).toContain('миграция')
    expect(r.message).toContain('bot_message_id')
  })

  it('maps unique violations to a conflict', () => {
    expect(describeServerError(Object.assign(new Error('dup'), { code: '23505' }))).toEqual({ status: 409, message: 'Такая запись уже существует' })
  })

  it('shows the underlying reason and strips secrets', () => {
    const r = describeServerError(new Error('bad key sk-or-vis-abcdef1234567890 for bot 123456789:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsawxx at postgres://u:p@host/db'))
    expect(r.message.startsWith('Ошибка сервера: ')).toBe(true)
    expect(r.message).not.toContain('abcdef1234567890')
    expect(r.message).not.toContain('AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsawxx')
    expect(r.message).not.toContain('u:p@host')
  })

  it('labels AI provider failures', () => {
    const err = Object.assign(new Error('Insufficient balance'), { name: 'AI_APICallError' })
    expect(describeServerError(err)).toMatchObject({ status: 502, message: 'AI-провайдер вернул ошибку: Insufficient balance' })
  })
})
