import { describe, expect, it } from 'vitest'
import { explainError, humanizeError } from '../lib/error-explain'

describe('humanizeError', () => {
  it('explains the AI provider 500 from the alert', () => {
    const out = humanizeError('Обработка остановлена на этапе «ai1»: Failed after 3 attempts. Last error: AI_APICallError: Internal Server Error')
    expect(out).toContain('Обработка остановлена на этапе «AI-проверка «это заявка или нет»»: сбой на стороне AI-провайдера.')
    expect(out).toContain('проблема у них')
    expect(out).not.toMatch(/AI_APICallError|Failed after/)
  })

  it('does not blame AI for a Telegram bot 500', () => {
    expect(explainError('Bot API 502 Bad Gateway')?.title).toBe('Сбой на стороне внешнего сервиса')
  })

  it('explains Telegram account errors with the wait time', () => {
    expect(humanizeError('Ответ в чат «Поляна» не ушёл: FLOOD_WAIT_420')).toBe(
      'Ответ в чат «Поляна» не ушёл: telegram попросил подождать 7 мин. Аккаунт делал действия слишком часто, Telegram временно ограничил его. Ничего делать не нужно — аккаунт продолжит после паузы. Если часто, снизьте лимиты действий.',
    )
    expect(explainError('USER_PRIVACY_RESTRICTED')?.title).toBe('Человек закрыл приглашения')
    expect(explainError('AUTH_KEY_UNREGISTERED')?.action).toContain('Зайдите в аккаунт заново')
  })

  it('leaves readable texts untouched', () => {
    const text = 'Создана заявка в категории «Сайты»'
    expect(humanizeError(text)).toBe(text)
    expect(humanizeError(humanizeError('FLOOD_WAIT_60'))).toBe(humanizeError('FLOOD_WAIT_60'))
  })
})
