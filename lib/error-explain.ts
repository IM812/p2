/**
 * Turns raw technical errors (AI SDK, Telegram MTProto, Bot API, Postgres, network) into a plain-Russian
 * "what happened / why / what to do". Pure and client-safe: used when events are written and when old texts are shown.
 */
export type ErrorExplanation = {
  /** What happened, one short phrase. */
  title: string
  /** Why it happened, in plain words. */
  why: string
  /** What the operator should do; empty when nothing is needed (the system retries itself). */
  action: string
}

type Rule = { re: RegExp; explain: (m: RegExpMatchArray) => ErrorExplanation }

const isAi = (m: RegExpMatchArray) => /AI_\w+Error|«ai[12]»|AI-|\bAI\b|model|модел|ai.?gateway|openai|anthropic|gemini/i.test(m.input ?? '')

const minutes = (sec: number) => (sec < 90 ? `${sec} с` : sec < 5400 ? `${Math.round(sec / 60)} мин` : `${Math.round(sec / 3600)} ч`)

const RULES: Rule[] = [
  // ── AI provider ──
  {
    re: /insufficient[_ ](funds|credits|balance|quota)|credit balance|payment required|\b402\b|billing/i,
    explain: () => ({ title: 'У AI закончились деньги', why: 'Провайдер отказал: на балансе AI Gateway не хватает средств.', action: 'Пополните баланс — до этого заявки не проверяются.' }),
  },
  {
    // Telegram RPC errors also carry 400/403 codes ("403: CHAT_WRITE_FORBIDDEN (caused by messages.SendMessage)");
    // they are explained by the Telegram rules below, not as a bad API key.
    re: /^(?![\s\S]*caused by \w+\.\w+)[\s\S]*(\b(401|403)\b|unauthori[sz]ed|invalid api key|forbidden.*(api|key|token)|authentication)/i,
    explain: (m) =>
      isAi(m)
        ? { title: 'AI не принимает ключ доступа', why: 'Провайдер ответил, что ключ неверный или у него нет прав на эту модель.', action: 'Проверьте ключ AI Gateway и доступ к выбранной модели в настройках.' }
        : { title: 'Сервис отказал в доступе', why: 'Внешний сервис ответил, что ключ или токен неверный либо прав недостаточно.', action: 'Проверьте токен или ключ этого сервиса в настройках.' },
  },
  {
    re: /\b429\b|rate.?limit|too many requests|quota exceeded/i,
    explain: (m) => ({
      title: isAi(m) ? 'AI временно ограничил запросы' : 'Сервис временно ограничил запросы',
      why: 'Отправили слишком много запросов подряд, сервис попросил притормозить.',
      action: 'Ничего делать не нужно — действие повторится автоматически. Если часто, уменьшите параллельность.',
    }),
  },
  {
    re: /model.*(not found|does not exist|not supported|unavailable)|unknown model|no such model/i,
    explain: () => ({ title: 'Выбранная модель AI недоступна', why: 'Провайдер не знает такую модель или её отключили.', action: 'Выберите другую модель в настройках промпта категории.' }),
  },
  {
    re: /\b(500|502|503|504|529)\b|internal server error|bad gateway|service unavailable|gateway time-?out|overloaded/i,
    explain: (m) =>
      isAi(m)
        ? { title: 'Сбой на стороне AI-провайдера', why: 'Сервер провайдера модели вернул внутреннюю ошибку — проблема у них, не в наших настройках.', action: 'Обычно проходит само за несколько минут, сообщения проверятся повторно. Если держится дольше 30 минут — смените модель в промпте категории.' }
        : { title: 'Сбой на стороне внешнего сервиса', why: 'Сервер ответил внутренней ошибкой — проблема у них, не в наших настройках.', action: 'Обычно проходит само, действие повторится автоматически.' },
  },
  {
    re: /no object generated|could not parse|failed to parse|invalid json|json.*(parse|schema)|type validation failed|response did not match schema/i,
    explain: () => ({ title: 'AI ответил в неверном формате', why: 'Модель вернула текст, который не удалось разобрать как ответ проверки.', action: 'Разовые случаи не страшны. Если часто — смените модель на более сильную или упростите промпт.' }),
  },
  {
    re: /content.?(filter|policy)|safety|flagged/i,
    explain: () => ({ title: 'AI отказался обрабатывать текст', why: 'Сработал фильтр безопасности провайдера на содержимое сообщения.', action: 'Ничего делать не нужно — это сообщение будет пропущено.' }),
  },
  {
    re: /context.?length|maximum context|too many tokens|prompt is too long/i,
    explain: () => ({ title: 'Слишком длинный текст для AI', why: 'Сообщение вместе с промптом не помещается в модель.', action: 'Сократите промпт категории или выберите модель с большим контекстом.' }),
  },

  // ── Telegram account (MTProto) ──
  {
    re: /(?:FLOOD|SLOWMODE)_WAIT_(\d+)|wait of (\d+) seconds/i,
    explain: (m) => {
      const sec = Number(m[1] ?? m[2])
      return { title: `Telegram попросил подождать ${minutes(sec)}`, why: 'Аккаунт делал действия слишком часто, Telegram временно ограничил его.', action: 'Ничего делать не нужно — аккаунт продолжит после паузы. Если часто, снизьте лимиты действий.' }
    },
  },
  {
    re: /PEER_FLOOD/i,
    explain: () => ({ title: 'Аккаунт получил спамблок', why: 'Telegram посчитал действия аккаунта спамом и запретил писать незнакомым.', action: 'Дайте аккаунту отдохнуть 1–3 дня, проверьте его в @SpamBot и снизьте лимиты.' }),
  },
  {
    re: /USER_DEACTIVATED(_BAN)?|PHONE_NUMBER_BANNED/i,
    explain: () => ({ title: 'Аккаунт заблокирован Telegram', why: 'Telegram удалил или забанил этот аккаунт.', action: 'Аккаунт больше не работает — замените его другим.' }),
  },
  {
    re: /AUTH_KEY_(UNREGISTERED|DUPLICATED|INVALID)|SESSION_(REVOKED|EXPIRED)|SESSION_PASSWORD_NEEDED/i,
    explain: () => ({ title: 'Слетела сессия аккаунта', why: 'Telegram завершил вход: вышли с другого устройства, сменили пароль или сессию отозвали.', action: 'Зайдите в аккаунт заново на странице «Аккаунты».' }),
  },
  {
    re: /USER_PRIVACY_RESTRICTED|USER_NOT_MUTUAL_CONTACT/i,
    explain: () => ({ title: 'Человек закрыл приглашения', why: 'В настройках приватности он запретил добавлять себя в группы незнакомым.', action: 'Ничего делать не нужно — ему отправляется ссылка на группу в личку.' }),
  },
  {
    re: /USERS_TOO_MUCH|CHANNELS_TOO_MUCH/i,
    explain: () => ({ title: 'Достигнут лимит Telegram', why: 'В группе слишком много участников или аккаунт состоит в максимуме групп (500).', action: 'Выйдите из ненужных чатов этим аккаунтом или используйте другой.' }),
  },
  {
    re: /USER_BANNED_IN_CHANNEL|USER_KICKED|CHANNEL_BANNED/i,
    explain: () => ({ title: 'Аккаунт забанен в этом чате', why: 'Админы чата исключили или заблокировали аккаунт.', action: 'Этот чат для аккаунта потерян — замените чат или аккаунт.' }),
  },
  {
    re: /CHAT_WRITE_FORBIDDEN|CHAT_SEND_\w+_FORBIDDEN|CHAT_RESTRICTED/i,
    explain: () => ({ title: 'В чате нельзя писать', why: 'Админы запретили отправку сообщений этому аккаунту или всем участникам.', action: 'Отключите ответы в этом чате или попросите админа снять ограничение.' }),
  },
  {
    re: /CHAT_ADMIN_REQUIRED|RIGHT_FORBIDDEN/i,
    explain: () => ({ title: 'Не хватает прав администратора', why: 'Для этого действия аккаунту нужны права админа в группе.', action: 'Выдайте аккаунту права на приглашение участников в целевой группе.' }),
  },
  {
    re: /CHANNEL_PRIVATE|CHANNEL_INVALID|CHAT_ID_INVALID|PEER_ID_INVALID/i,
    explain: () => ({ title: 'Чат недоступен', why: 'Чат стал закрытым, удалён, или аккаунт в нём больше не состоит.', action: 'Проверьте ссылку на чат и что аккаунт в нём участник.' }),
  },
  {
    re: /INVITE_HASH_(EXPIRED|INVALID)|INVITE_REQUEST_SENT/i,
    explain: (m) =>
      /REQUEST_SENT/i.test(m[0])
        ? { title: 'Подана заявка на вступление', why: 'Чат принимает участников только после одобрения админом.', action: 'Ждём одобрения админа, повторять не нужно.' }
        : { title: 'Ссылка-приглашение не работает', why: 'Ссылка устарела или её отозвали.', action: 'Обновите ссылку на чат.' },
  },
  {
    re: /USERNAME_(NOT_OCCUPIED|INVALID)/i,
    explain: () => ({ title: 'Такого @username нет', why: 'Пользователь или чат сменил имя либо удалился.', action: 'Проверьте написание или обновите ссылку.' }),
  },
  {
    re: /USER_ALREADY_PARTICIPANT/i,
    explain: () => ({ title: 'Уже участник', why: 'Человек или аккаунт уже состоит в этой группе.', action: '' }),
  },

  // ── Telegram bot (Bot API) ──
  {
    re: /bot was (kicked|blocked)|bot is not a member|need administrator rights|not enough rights/i,
    explain: () => ({ title: 'Бот не может писать в группу', why: 'Бота удалили из группы, заблокировали или у него нет прав.', action: 'Добавьте бота в группу заново и разрешите ему отправлять сообщения.' }),
  },
  {
    re: /chat not found/i,
    explain: () => ({ title: 'Бот не видит группу', why: 'Группа не найдена: неверный ID или бота в ней нет.', action: 'Перепривяжите группу отчётов через код привязки.' }),
  },
  {
    re: /can't parse entities|message is too long|MESSAGE_TOO_LONG/i,
    explain: () => ({ title: 'Telegram не принял текст сообщения', why: 'Сообщение слишком длинное или содержит неверную разметку.', action: 'Это ошибка в тексте отчёта — сообщите разработчику.' }),
  },

  // ── Database / network ──
  {
    re: /too many (clients|connections)|remaining connection slots/i,
    explain: () => ({ title: 'База данных перегружена', why: 'Открыто слишком много подключений к базе одновременно.', action: 'Обычно проходит само. Если повторяется — уменьшите параллельность обработки.' }),
  },
  {
    re: /statement timeout|canceling statement|query read timeout/i,
    explain: () => ({ title: 'База данных ответила слишком медленно', why: 'Запрос к базе не уложился в лимит времени.', action: 'Обычно проходит само при следующем цикле.' }),
  },
  {
    re: /ECONNRESET|ECONNREFUSED|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|socket hang up|fetch failed|network error|timed? ?out|aborted/i,
    explain: () => ({ title: 'Пропала связь с сервисом', why: 'Запрос не дошёл или ответ не пришёл вовремя — сетевой сбой.', action: 'Ничего делать не нужно — действие повторится автоматически.' }),
  },
]

const STAGES: Record<string, string> = {
  filter: 'фильтр по ключевым словам',
  ai1: 'AI-проверка «это заявка или нет»',
  ai2: 'AI-выбор маршрута и черновик ответа',
  application: 'создание заявки',
  delivery: 'отправка заявки',
}

export function stageLabel(stage: string) {
  return STAGES[stage] ?? stage
}

export function explainError(raw: string | null | undefined): ErrorExplanation | null {
  if (!raw) return null
  for (const rule of RULES) {
    const m = raw.match(rule.re)
    if (m) return rule.explain(m)
  }
  return null
}

const TECH_MARKER = /(Failed after \d+ attempts|AI_\w+Error|\b[A-Z][a-zA-Z]*Error\b|\b[A-Z]{3,}(?:_[A-Z0-9]+)+\b|\b[45]\d\d\b|Error:|fetch failed|ECONN|ETIMEDOUT)/

/**
 * Rewrites a text that may carry a raw technical error into a readable sentence. Keeps the operator-facing context
 * already present before the technical part ("Ответ в чат «X» не ушёл: …"). Returns the text unchanged when nothing
 * technical is recognised, so it is safe to call on already-readable texts.
 */
export function humanizeError(text: string | null | undefined): string {
  if (!text) return text ?? ''
  const withStages = text.replace(/«(ai1|ai2|filter|application|delivery)»/g, (_, s: string) => `«${stageLabel(s)}»`)
  const ex = explainError(withStages)
  if (!ex) return withStages
  const cut = withStages.search(TECH_MARKER)
  const prefix = (cut > 0 ? withStages.slice(0, cut) : '').replace(/[\s:,.—-]+$/, '').trim()
  return [prefix ? `${prefix}: ${lower(ex.title)}.` : `${ex.title}.`, ex.why, ex.action].filter(Boolean).join(' ')
}

const lower = (s: string) => s.charAt(0).toLowerCase() + s.slice(1)
