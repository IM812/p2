/**
 * AI work split by kind, so cheap models do the bulk scoring and checks while a stronger one writes the texts people
 * read. A feature's own model (category, campaign, scenario) still wins; the task model replaces only the workspace
 * default.
 */
export type AiTask = 'analysis' | 'check' | 'writing'

export type TaskModels = Partial<Record<AiTask, string>>

export const AI_TASKS: { id: AiTask; label: string; description: string; recommended: string }[] = [
  {
    id: 'analysis',
    label: 'Анализ и сортировка',
    // Measured on 40 real posts against gpt-5.4-nano: flash-lite 38/40 same verdicts, gpt-4.1-nano only 12/25.
    description: 'Оценка постов для нейрокомментинга, разбор лидов, теги чатов, проверка VK. Самая массовая задача — больше половины расходов.',
    recommended: 'google/gemini-2.5-flash-lite',
  },
  {
    id: 'check',
    label: 'Проверка качества',
    description: 'Оценка готовых комментариев и ответов перед отправкой. Правила-фильтры работают и без модели.',
    recommended: 'google/gemini-2.5-flash-lite',
  },
  {
    id: 'writing',
    label: 'Написание текстов',
    description: 'Комментарии, ответы авторам, диалоги, реплики чаттеров, провокации. Это видят люди — экономить здесь рискованно.',
    recommended: 'openai/gpt-5.4-nano',
  },
]

const STAGE_TASK: Record<string, AiTask> = {
  neurocomment_analysis: 'analysis',
  lead_analysis: 'analysis',
  tagging: 'analysis',
  vk_check: 'analysis',
  neurocomment_quality: 'check',
  reply_check: 'check',
  neurocomment: 'writing',
  reply: 'writing',
  dialog: 'writing',
  provocation: 'writing',
  chat_activity: 'writing',
  vk_reply: 'writing',
  join_comment: 'writing',
  base_message: 'writing',
  channel_boost: 'writing',
  report_agent: 'writing',
}

export const taskForStage = (stage: string): AiTask | null => STAGE_TASK[stage] ?? null

export const STAGES_BY_TASK = Object.fromEntries(
  AI_TASKS.map((t) => [t.id, Object.entries(STAGE_TASK).filter(([, v]) => v === t.id).map(([k]) => k)]),
) as Record<AiTask, string[]>
