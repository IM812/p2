/**
 * Turns an unexpected server error into a short Russian explanation for the admin panel.
 * The panel is admin-only, so the underlying reason is shown — with secrets stripped.
 */
export function describeServerError(err: unknown): { message: string; status: number } {
  const e = (err ?? {}) as { code?: string; message?: string; name?: string; constraint?: string; column?: string; table?: string }
  const raw = redact(e.message || String(err))

  switch (e.code) {
    case '22P02':
    case '22007':
    case '22023':
      return { status: 400, message: `Некорректное значение в запросе: ${raw}` }
    case '23502':
      return { status: 400, message: `Не заполнено обязательное поле${e.column ? ` «${e.column}»` : ''}` }
    case '23503':
      return { status: 400, message: 'Связанная запись не найдена или уже удалена — обновите страницу' }
    case '23505':
      return { status: 409, message: 'Такая запись уже существует' }
    case '23514':
      return { status: 400, message: `Значение не прошло проверку базы${e.constraint ? ` (${e.constraint})` : ''}` }
    case '42P01':
    case '42703':
      return { status: 500, message: `Схема базы не совпадает с кодом — похоже, не применена миграция: ${raw}` }
    case '42P08':
    case '42P18':
    case '08P01':
      return { status: 500, message: `Ошибка в запросе к базе: ${raw}` }
    case '57014':
      return { status: 504, message: 'База данных не ответила вовремя — повторите попытку' }
    case '53300':
      return { status: 503, message: 'У базы данных закончились свободные подключения — повторите через минуту' }
    case 'ECONNREFUSED':
    case 'ENOTFOUND':
    case 'ETIMEDOUT':
    case 'ECONNRESET':
      return { status: 503, message: 'Нет связи с базой данных или внешним сервисом — повторите попытку' }
  }

  if (e.name?.startsWith('AI_') || /APICallError|RetryError/.test(e.name ?? '')) {
    return { status: 502, message: `AI-провайдер вернул ошибку: ${raw}` }
  }
  if (/fetch failed|network|socket hang up/i.test(raw)) {
    return { status: 502, message: 'Внешний сервис недоступен — повторите попытку' }
  }
  return { status: 500, message: `Ошибка сервера: ${raw}` }
}

function redact(text: string) {
  return text
    .replace(/sk-[A-Za-z0-9_-]{8,}/g, 'sk-…')
    .replace(/\b\d{6,12}:[A-Za-z0-9_-]{30,}\b/g, '[токен бота]')
    .replace(/postgres(ql)?:\/\/[^\s'"]+/gi, '[адрес базы]')
    .slice(0, 300)
}
