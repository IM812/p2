import { describe, expect, it } from 'vitest'
import { extractLoginCode } from '../lib/runtime/tg-service-messages'

describe('extractLoginCode', () => {
  it('reads Russian and English Telegram login codes', () => {
    expect(extractLoginCode('Код для входа в Telegram: 52814. Не давайте код никому, даже если его требуют от имени Telegram!')).toBe('52814')
    expect(extractLoginCode('Login code: 71203. Do not give this code to anyone, even if they say they are from Telegram!')).toBe('71203')
  })

  it('reads alphanumeric my.telegram.org codes', () => {
    expect(extractLoginCode('Your login code:\nAbCd3fGh_1\n\nThis code can be used to log in to your Telegram account.')).toBe('AbCd3fGh_1')
  })

  it('returns null for alerts without a code', () => {
    expect(extractLoginCode('Новый вход в аккаунт. Мы обнаружили вход в ваш аккаунт с нового устройства.')).toBeNull()
  })
})
