import type { NeurocommentEvent, NeurocommentStatus, RejectReason } from './neurocomment'
import type {
  AccountStatus,
  ApplicationStatus,
  CategoryStatus,
  ChatStatus,
  ChatType,
  Destination,
  EventLevel,
  EventType,
  FilterMatchMode,
  FilterRuleType,
  MessageOutcome,
  Period,
  PipelineStage,
} from './types'

export type Tone = 'success' | 'warning' | 'danger' | 'info' | 'neutral' | 'accent'

export interface StatusMeta {
  label: string
  tone: Tone
}

export const accountStatusMeta: Record<AccountStatus, StatusMeta> = {
  active: { label: 'Активен', tone: 'success' },
  connecting: { label: 'Подключается', tone: 'info' },
  code_required: { label: 'Ожидает код', tone: 'warning' },
  password_required: { label: 'Ожидает пароль 2FA', tone: 'warning' },
  disconnected: { label: 'Отключён', tone: 'neutral' },
  auth_required: { label: 'Требуется авторизация', tone: 'warning' },
  error: { label: 'Ошибка', tone: 'danger' },
  paused: { label: 'Приостановлен', tone: 'neutral' },
}

export const chatStatusMeta: Record<ChatStatus, StatusMeta> = {
  active: { label: 'Мониторинг', tone: 'success' },
  stopped: { label: 'Остановлен', tone: 'neutral' },
  unavailable: { label: 'Недоступен', tone: 'warning' },
  access_error: { label: 'Ошибка доступа', tone: 'danger' },
  pending: { label: 'Ожидает настройки', tone: 'info' },
}

export const chatTypeLabel: Record<ChatType, string> = {
  group: 'Группа',
  supergroup: 'Супергруппа',
  channel: 'Канал',
}

export const categoryStatusMeta: Record<CategoryStatus, StatusMeta> = {
  active: { label: 'Активна', tone: 'success' },
  paused: { label: 'Приостановлена', tone: 'neutral' },
}

export const ruleTypeMeta: Record<FilterRuleType, { label: string; short: string; hint: string }> = {
  include_any: {
    label: 'Ключевые слова',
    short: 'Любое из',
    hint: 'Сообщение проходит, если содержит хотя бы одно значение.',
  },
  include_all: {
    label: 'Обязательные слова',
    short: 'Все из',
    hint: 'Сообщение проходит, только если содержит все значения.',
  },
  exclude_any: {
    label: 'Стоп-слова',
    short: 'Исключить',
    hint: 'Сообщение отклоняется, если содержит любое значение.',
  },
}

export const matchModeLabel: Record<FilterMatchMode, string> = {
  word: 'Целое слово',
  substring: 'Вхождение',
}

export const destinationMeta: Record<Destination, { label: string; short: string }> = {
  private: { label: 'Личные сообщения', short: 'ЛС' },
  chat: { label: 'Исходный чат', short: 'Чат' },
}

export const outcomeMeta: Record<MessageOutcome, StatusMeta> = {
  application: { label: 'Заявка создана', tone: 'success' },
  pending: { label: 'В обработке', tone: 'info' },
  filtered_out: { label: 'Отклонено фильтром', tone: 'neutral' },
  ai1_rejected: { label: 'Отклонено AI № 1', tone: 'warning' },
  error: { label: 'Ошибка обработки', tone: 'danger' },
}

export const applicationStatusMeta: Record<ApplicationStatus, StatusMeta> = {
  new: { label: 'Новая', tone: 'info' },
  in_progress: { label: 'В работе', tone: 'warning' },
  done: { label: 'Обработана', tone: 'success' },
  dismissed: { label: 'Отклонена', tone: 'neutral' },
}

export const stageLabel: Record<PipelineStage, string> = {
  received: 'Получено',
  filter: 'Фильтрация',
  ai1: 'AI-проверка № 1',
  ai2: 'AI-проверка № 2',
  application: 'Заявка создана',
}

export const eventLevelMeta: Record<EventLevel, StatusMeta> = {
  info: { label: 'Инфо', tone: 'neutral' },
  warning: { label: 'Предупреждение', tone: 'warning' },
  error: { label: 'Ошибка', tone: 'danger' },
}

export const eventTypeLabel: Record<EventType, string> = {
  account_connected: 'Подключение аккаунта',
  account_disconnected: 'Отключение аккаунта',
  processing_started: 'Начало обработки',
  message_received: 'Получение сообщения',
  filter_matched: 'Срабатывание фильтра',
  message_rejected: 'Отклонение сообщения',
  ai1_started: 'Запуск AI-проверки № 1',
  ai1_completed: 'Завершение AI-проверки № 1',
  ai2_started: 'Запуск AI-проверки № 2',
  application_created: 'Создание заявки',
  telegram_api_error: 'Ошибка Telegram API',
  ai_provider_error: 'Ошибка AI-провайдера',
  processing_error: 'Ошибка обработки',
  settings_changed: 'Изменение настроек',
  application_delivered: 'Заявка отправлена в группу',
  reply_sent: 'Ответ автору',
  delivery_error: 'Ошибка доставки',
  chat_joined: 'Вступление в чат',
  chat_left: 'Выход из чата',
  operator_verdict: 'Решение оператора',
  alert_sent: 'Тревога в Telegram',
  neurocomment_sent: 'Нейрокомментарий',
  neurocomment_error: 'Ошибка нейрокомментинга',
  provocation_sent: 'Провокатор',
  provocation_error: 'Ошибка провокатора',
  chat_activity_sent: 'Общение в чате',
  chat_activity_error: 'Ошибка общения в чате',
  node_event: 'Событие ноды',
}

export const neurocommentStatusMeta: Record<NeurocommentStatus, StatusMeta> = {
  found: { label: 'Найдено', tone: 'neutral' },
  analyzing: { label: 'Анализируется', tone: 'info' },
  relevant: { label: 'Подходит', tone: 'info' },
  awaiting_generation: { label: 'Ожидает генерации', tone: 'info' },
  generating: { label: 'Генерируется', tone: 'info' },
  generated: { label: 'Сгенерировано', tone: 'info' },
  awaiting_approval: { label: 'Ожидает подтверждения', tone: 'warning' },
  approved: { label: 'Одобрено', tone: 'success' },
  sending: { label: 'Публикуется', tone: 'info' },
  sent: { label: 'Опубликовано', tone: 'success' },
  rejected: { label: 'Отклонено', tone: 'neutral' },
  failed: { label: 'Ошибка', tone: 'danger' },
}

export const rejectReasonLabel: Record<RejectReason, string> = {
  relevance: 'Ниже порога релевантности',
  spam: 'Спам или нежелательный контент',
  unsuitable: 'Не подходит для комментария',
  quality: 'Не прошло контроль качества',
  user: 'Отклонено оператором',
  unavailable: 'Пост недоступен или комментарии закрыты',
  stale: 'Пост устарел',
  ai: 'Нейросеть отказалась комментировать',
  paused: 'Канал на автопаузе',
  channel_limit: 'Достигнут дневной лимит канала',
  similar: 'Слишком похож на прошлый комментарий',
}

export const neurocommentStageLabel: Record<NeurocommentEvent['stage'], string> = {
  scan: 'Сбор',
  analysis: 'Анализ',
  generation: 'Генерация',
  quality: 'Качество',
  moderation: 'Модерация',
  publish: 'Публикация',
  system: 'Система',
}

export const periodLabel: Record<Period, string> = {
  today: 'Сегодня',
  '7d': '7 дней',
  '30d': '30 дней',
}

export const AI_MODELS = [
  { id: 'google/gemini-3.5-flash', label: 'Gemini 3.5 Flash' },
  { id: 'openai/gpt-5.4-mini', label: 'GPT-5.4 mini' },
  { id: 'anthropic/claude-haiku-4.5', label: 'Claude Haiku 4.5' },
  { id: 'openai/gpt-5.5', label: 'GPT-5.5' },
  { id: 'anthropic/claude-sonnet-4.6', label: 'Claude Sonnet 4.6' },
] as const

export const AI_MODEL_IDS = AI_MODELS.map((m) => m.id) as string[]

export function modelLabel(id: string) {
  return AI_MODELS.find((m) => m.id === id)?.label ?? id
}

export const catalogStateMeta: Record<'pending' | 'joined' | 'kicked' | 'failed', StatusMeta> = {
  joined: { label: 'В чате', tone: 'success' },
  pending: { label: 'Ожидает вступления', tone: 'info' },
  kicked: { label: 'Исключён', tone: 'warning' },
  failed: { label: 'Ошибка', tone: 'danger' },
}
