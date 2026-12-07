'use client'

import { useState } from 'react'
import { BellRingIcon, CalendarClockIcon, PlayIcon, SendIcon } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Field, FieldContent, FieldDescription, FieldError, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Spinner } from '@/components/ui/spinner'
import { Switch } from '@/components/ui/switch'
import { BotGroupField, BotTopicField } from '@/components/categories/bot-target-fields'
import { Section } from '@/components/shared/page-header'
import { api, errorMessage, revalidate, useBotChats, useBots } from '@/lib/api/hooks'
import { ServiceError } from '@/lib/api/service'
import type { AppSettings } from '@/lib/types'

const DEFAULT_BOT = '__default'
const NO_MORNING = '__none'
const HOURS = Array.from({ length: 24 }, (_, h) => ({ value: String(h), label: `${String(h).padStart(2, '0')}:00` }))

const MORNING_HOURS = [{ value: NO_MORNING, label: 'Не присылать' }, ...HOURS]

interface Draft {
  reportBotId: string
  alertsChatId: string
  alertsTopicId: string
  summaryChatId: string
  summaryTopicId: string
  summaryHour: string
  summaryMorningHour: string
  summaryCategoryReports: boolean
  notifyOnSpamBlock: boolean
  alertBalanceBelow: string
  alertSilenceHours: string
  alertNoApplicationsHours: string
  alertLostChatsPerDay: string
  notifyOnAccountError: boolean
  notifyOnAiError: boolean
  notifyOnBotRemoved: boolean
  notifyDailySummary: boolean
}

const toDraft = (s: AppSettings): Draft => ({
  reportBotId: s.reportBotId ?? DEFAULT_BOT,
  alertsChatId: s.alertsChatId ?? '',
  alertsTopicId: s.alertsTopicId ? String(s.alertsTopicId) : '',
  summaryChatId: s.summaryChatId ?? '',
  summaryTopicId: s.summaryTopicId ? String(s.summaryTopicId) : '',
  summaryHour: String(s.summaryHour ?? 21),
  summaryMorningHour: s.summaryMorningHour == null ? NO_MORNING : String(s.summaryMorningHour),
  summaryCategoryReports: s.summaryCategoryReports ?? false,
  notifyOnSpamBlock: s.notifyOnSpamBlock ?? true,
  alertBalanceBelow: String(s.alertBalanceBelow ?? 0),
  alertSilenceHours: String(s.alertSilenceHours ?? 6),
  alertNoApplicationsHours: String(s.alertNoApplicationsHours ?? 8),
  alertLostChatsPerDay: String(s.alertLostChatsPerDay ?? 10),
  notifyOnAccountError: s.notifyOnAccountError,
  notifyOnAiError: s.notifyOnAiError,
  notifyOnBotRemoved: s.notifyOnBotRemoved ?? true,
  notifyDailySummary: s.notifyDailySummary,
})

function toPatch(d: Draft): Partial<AppSettings> {
  return {
    reportBotId: d.reportBotId === DEFAULT_BOT ? null : d.reportBotId,
    alertsChatId: d.alertsChatId,
    alertsTopicId: d.alertsTopicId ? Number(d.alertsTopicId) : null,
    summaryChatId: d.summaryChatId,
    summaryTopicId: d.summaryTopicId ? Number(d.summaryTopicId) : null,
    summaryHour: Number(d.summaryHour),
    summaryMorningHour: d.summaryMorningHour === NO_MORNING ? null : Number(d.summaryMorningHour),
    summaryCategoryReports: d.summaryCategoryReports,
    notifyOnSpamBlock: d.notifyOnSpamBlock,
    alertBalanceBelow: Number(d.alertBalanceBelow.replace(',', '.')),
    alertSilenceHours: Number(d.alertSilenceHours),
    alertNoApplicationsHours: Number(d.alertNoApplicationsHours),
    alertLostChatsPerDay: Number(d.alertLostChatsPerDay),
    notifyOnAccountError: d.notifyOnAccountError,
    notifyOnAiError: d.notifyOnAiError,
    notifyOnBotRemoved: d.notifyOnBotRemoved,
    notifyDailySummary: d.notifyDailySummary,
  }
}

function TestButton({ stream, disabled }: { stream: 'alerts' | 'summary'; disabled: boolean }) {
  const [busy, setBusy] = useState(false)
  async function run() {
    setBusy(true)
    try {
      await api.sendTestReport(stream)
      toast.success(stream === 'summary' ? 'Сводка за сегодня отправлена' : 'Тестовая тревога отправлена')
    } catch (err) {
      toast.error(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Button type="button" variant="outline" size="sm" disabled={disabled || busy} onClick={() => void run()}>
      {busy ? <Spinner data-icon="inline-start" /> : <SendIcon data-icon="inline-start" />}
      {stream === 'summary' ? 'Прислать сводку сейчас' : 'Проверить'}
    </Button>
  )
}

const RUN_NOW = {
  categories: { label: 'Отчёты по категориям сейчас', done: (n: number) => `Отправлено отчётов по категориям: ${n}` },
  alerts: { label: 'Прислать текущие тревоги', done: (n: number) => (n ? `Отправлено тревог: ${n}` : 'Сейчас проблем нет, тревог нет') },
} as const

function RunNowButton({ kind, disabled }: { kind: keyof typeof RUN_NOW; disabled: boolean }) {
  const [busy, setBusy] = useState(false)
  async function run() {
    setBusy(true)
    try {
      const { sent } = await api.runReportsNow(kind)
      toast.success(RUN_NOW[kind].done(sent))
    } catch (err) {
      toast.error(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Button type="button" variant="secondary" size="sm" disabled={disabled || busy} onClick={() => void run()}>
      {busy ? <Spinner data-icon="inline-start" /> : <PlayIcon data-icon="inline-start" />}
      {RUN_NOW[kind].label}
    </Button>
  )
}

export function ReportsPanel({ settings }: { settings: AppSettings }) {
  const [draft, setDraft] = useState<Draft>(() => toDraft(settings))
  const [errors, setErrors] = useState<Partial<Record<keyof Draft, string>>>({})
  const [saving, setSaving] = useState(false)
  const { data: bots } = useBots()
  const botId = draft.reportBotId === DEFAULT_BOT ? null : draft.reportBotId
  const { data: chats = [] } = useBotChats(botId)
  const bot = bots?.find((b) => (botId ? b.id === botId : b.isDefault))
  const initial = toDraft(settings)
  const dirty = (Object.keys(initial) as (keyof Draft)[]).some((k) => initial[k] !== draft[k])

  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => {
    setDraft((d) => ({ ...d, [k]: v }))
    setErrors((e) => ({ ...e, [k]: undefined }))
  }

  const toggle = (
    k: 'notifyOnAccountError' | 'notifyOnAiError' | 'notifyOnBotRemoved' | 'notifyDailySummary' | 'notifyOnSpamBlock' | 'summaryCategoryReports',
    label: string,
    description: string,
  ) => (
    <Field orientation="horizontal">
      <FieldContent>
        <FieldLabel htmlFor={`r-${k}`}>{label}</FieldLabel>
        <FieldDescription>{description}</FieldDescription>
      </FieldContent>
      <Switch id={`r-${k}`} checked={draft[k]} onCheckedChange={(v) => set(k, v)} />
    </Field>
  )

  async function save() {
    const next: typeof errors = {}
    const balance = Number(draft.alertBalanceBelow.replace(',', '.'))
    if (!Number.isFinite(balance) || balance < 0) next.alertBalanceBelow = 'Число не меньше 0'
    const silence = Number(draft.alertSilenceHours)
    if (!Number.isInteger(silence) || silence < 0 || silence > 168) next.alertSilenceHours = 'Целое число от 0 до 168'
    const noApps = Number(draft.alertNoApplicationsHours)
    if (!Number.isInteger(noApps) || noApps < 0 || noApps > 168) next.alertNoApplicationsHours = 'Целое число от 0 до 168'
    const lost = Number(draft.alertLostChatsPerDay)
    if (!Number.isInteger(lost) || lost < 0 || lost > 1000) next.alertLostChatsPerDay = 'Целое число от 0 до 1000'
    if ((draft.notifyDailySummary || draft.summaryCategoryReports) && !draft.summaryChatId) next.summaryChatId = 'Укажите группу для сводки'
    if (draft.summaryMorningHour !== NO_MORNING && Number(draft.summaryMorningHour) >= Number(draft.summaryHour)) {
      next.summaryMorningHour = 'Утренняя сводка должна быть раньше вечерней'
    }
    setErrors(next)
    if (Object.keys(next).length) return
    setSaving(true)
    try {
      await api.updateSettings(toPatch(draft))
      await revalidate('settings')
      toast.success('Настройки отчётов сохранены')
    } catch (err) {
      if (err instanceof ServiceError && err.field) setErrors({ [err.field]: err.message })
      else toast.error(errorMessage(err))
    } finally {
      setSaving(false)
    }
  }

  const botItems = [
    { value: DEFAULT_BOT, label: `По умолчанию${bots?.find((b) => b.isDefault) ? ` · @${bots.find((b) => b.isDefault)!.username}` : ''}` },
    ...(bots ?? []).filter((b) => !b.isDefault).map((b) => ({ value: b.id, label: `@${b.username || b.name}` })),
  ]
  const alertsChat = chats.find((c) => c.chatId === draft.alertsChatId)
  const summaryChat = chats.find((c) => c.chatId === draft.summaryChatId)

  return (
    <Section
      title="Отчёты в Telegram"
      description="Общий чат отчётов: тревоги, утренняя и вечерняя сводки, отчёт по каждой категории. Можно указать одну группу для всего"
      actions={
        <Button type="button" size="sm" disabled={!dirty || saving} onClick={() => void save()}>
          {saving && <Spinner data-icon="inline-start" />}
          Сохранить
        </Button>
      }
    >
      <div className="flex flex-col divide-y">
        <FieldGroup className="p-4">
          <Field>
            <FieldLabel htmlFor="r-bot">Бот для отчётов</FieldLabel>
            <Select items={botItems} value={draft.reportBotId} onValueChange={(v) => v && set('reportBotId', String(v))}>
              <SelectTrigger id="r-bot" className="w-full sm:max-w-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectGroup>
                  {botItems.map((i) => (
                    <SelectItem key={i.value} value={i.value}>
                      {i.label}
                    </SelectItem>
                  ))}
                </SelectGroup>
              </SelectContent>
            </Select>
            <FieldDescription>Можно взять отдельного бота, чтобы тревоги не смешивались с заявками.</FieldDescription>
          </Field>
        </FieldGroup>

        <div className="grid divide-y lg:grid-cols-2 lg:divide-x lg:divide-y-0">
          <FieldGroup className="p-4">
            <div className="flex items-center justify-between gap-2">
              <span className="flex items-center gap-2 text-sm font-medium">
                <BellRingIcon aria-hidden className="size-4 text-muted-foreground" />
                Тревоги
              </span>
              <div className="flex flex-wrap gap-2">
  <RunNowButton kind="alerts" disabled={dirty || !(settings.alertsChatId || settings.summaryChatId)} />
  <TestButton stream="alerts" disabled={dirty || !(settings.alertsChatId || settings.summaryChatId)} />
  </div>
            </div>
            <BotGroupField
              id="r-alerts-chat"
              label="Группа для тревог (пусто — общая группа сводки)"
              chats={chats}
              value={draft.alertsChatId}
              onChange={(v) => set('alertsChatId', v)}
              error={errors.alertsChatId}
              botUsername={bot?.username}
              useTopics={!!alertsChat?.isForum}
            />
            {alertsChat?.isForum && (
              <BotTopicField id="r-alerts-topic" chat={alertsChat} value={draft.alertsTopicId} onChange={(v) => set('alertsTopicId', v)} />
            )}
            {toggle('notifyOnSpamBlock', 'Спамблоки аккаунтов', 'Сообщение, когда @SpamBot ограничил аккаунт, с названием категории и датой снятия. Потом придёт «спамблок снят».')}
            {toggle('notifyOnAccountError', 'Аккаунты-парсеры', 'Вылетел, слетела сессия или похоже на бан.')}
            {toggle('notifyOnBotRemoved', 'Бота удалили из группы', 'Группы, куда категории присылают заявки.')}
            {toggle('notifyOnAiError', 'AI-провайдер', 'Ошибки запросов и низкий баланс.')}
            <div className="grid gap-4 sm:grid-cols-2">
              <Field data-invalid={!!errors.alertBalanceBelow || undefined}>
                <FieldLabel htmlFor="r-balance">Баланс ниже</FieldLabel>
                <Input
                  id="r-balance"
                  inputMode="decimal"
                  value={draft.alertBalanceBelow}
                  onChange={(e) => set('alertBalanceBelow', e.target.value)}
                  aria-invalid={!!errors.alertBalanceBelow || undefined}
                />
                {errors.alertBalanceBelow ? <FieldError>{errors.alertBalanceBelow}</FieldError> : <FieldDescription>В валюте провайдера (VseGPT — ₽). 0 — выключено.</FieldDescription>}
              </Field>
              <Field data-invalid={!!errors.alertSilenceHours || undefined}>
                <FieldLabel htmlFor="r-silence">Нет сообщений дольше, ч</FieldLabel>
                <Input
                  id="r-silence"
                  type="number"
                  inputMode="numeric"
                  min={0}
                  max={168}
                  value={draft.alertSilenceHours}
                  onChange={(e) => set('alertSilenceHours', e.target.value)}
                  aria-invalid={!!errors.alertSilenceHours || undefined}
                />
                {errors.alertSilenceHours ? <FieldError>{errors.alertSilenceHours}</FieldError> : <FieldDescription>0 — выключено.</FieldDescription>}
              </Field>
              <Field data-invalid={!!errors.alertNoApplicationsHours || undefined}>
                <FieldLabel htmlFor="r-no-apps">Нет заявок дольше, ч</FieldLabel>
                <Input
                  id="r-no-apps"
                  type="number"
                  inputMode="numeric"
                  min={0}
                  max={168}
                  value={draft.alertNoApplicationsHours}
                  onChange={(e) => set('alertNoApplicationsHours', e.target.value)}
                  aria-invalid={!!errors.alertNoApplicationsHours || undefined}
                />
                {errors.alertNoApplicationsHours ? (
                  <FieldError>{errors.alertNoApplicationsHours}</FieldError>
                ) : (
                  <FieldDescription>По каждой активной категории отдельно. 0 — выключено.</FieldDescription>
                )}
              </Field>
              <Field data-invalid={!!errors.alertLostChatsPerDay || undefined}>
                <FieldLabel htmlFor="r-lost">Потеряно чатов за сутки</FieldLabel>
                <Input
                  id="r-lost"
                  type="number"
                  inputMode="numeric"
                  min={0}
                  max={1000}
                  value={draft.alertLostChatsPerDay}
                  onChange={(e) => set('alertLostChatsPerDay', e.target.value)}
                  aria-invalid={!!errors.alertLostChatsPerDay || undefined}
                />
                {errors.alertLostChatsPerDay ? (
                  <FieldError>{errors.alertLostChatsPerDay}</FieldError>
                ) : (
                  <FieldDescription>Тревога при этом числе или при резком росте против обычного. 0 — выключено.</FieldDescription>
                )}
              </Field>
            </div>
          </FieldGroup>

          <FieldGroup className="p-4">
            <div className="flex items-center justify-between gap-2">
              <span className="flex items-center gap-2 text-sm font-medium">
                <CalendarClockIcon aria-hidden className="size-4 text-muted-foreground" />
                Сводка за день
              </span>
              <div className="flex flex-wrap gap-2">
  <RunNowButton kind="categories" disabled={dirty || !settings.summaryChatId} />
  <TestButton stream="summary" disabled={dirty || !settings.summaryChatId} />
  </div>
            </div>
            {toggle('notifyDailySummary', 'Общая сводка', 'Заявки по категориям, отправленные ответы, инвайты, исключения из чатов, баны и спам-блоки аккаунтов, расход на AI и самые полезные чаты.')}
            {toggle('summaryCategoryReports', 'Отчёт по каждой категории', 'Вместе со сводкой бот присылает отдельный отчёт по каждой активной категории: заявки, аккаунты, чаты, проблемы. У категорий со своей группой отчётов он не дублируется.')}
            <BotGroupField
              id="r-summary-chat"
              label="Группа для сводки"
              chats={chats}
              value={draft.summaryChatId}
              onChange={(v) => set('summaryChatId', v)}
              error={errors.summaryChatId}
              botUsername={bot?.username}
              useTopics={!!summaryChat?.isForum}
            />
            {summaryChat?.isForum && (
              <BotTopicField id="r-summary-topic" chat={summaryChat} value={draft.summaryTopicId} onChange={(v) => set('summaryTopicId', v)} />
            )}
            <Field data-invalid={!!errors.summaryMorningHour || undefined}>
              <FieldLabel htmlFor="r-morning-hour">Утренний отчёт</FieldLabel>
              <Select items={MORNING_HOURS} value={draft.summaryMorningHour} onValueChange={(v) => v && set('summaryMorningHour', String(v))}>
                <SelectTrigger id="r-morning-hour" className="w-full sm:max-w-40" aria-invalid={!!errors.summaryMorningHour || undefined}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    {MORNING_HOURS.map((h) => (
                      <SelectItem key={h.value} value={h.value}>
                        {h.label}
                      </SelectItem>
                    ))}
                  </SelectGroup>
                </SelectContent>
              </Select>
              {errors.summaryMorningHour ? <FieldError>{errors.summaryMorningHour}</FieldError> : <FieldDescription>Итоги за последние 24 часа. Утром бот также напомнит, что было за ночь.</FieldDescription>}
            </Field>
            <Field>
              <FieldLabel htmlFor="r-hour">Вечерний отчёт</FieldLabel>
              <Select items={HOURS} value={draft.summaryHour} onValueChange={(v) => v && set('summaryHour', String(v))}>
                <SelectTrigger id="r-hour" className="w-full sm:max-w-40">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    {HOURS.map((h) => (
                      <SelectItem key={h.value} value={h.value}>
                        {h.label}
                      </SelectItem>
                    ))}
                  </SelectGroup>
                </SelectContent>
              </Select>
              <FieldDescription>По часовому поясу пространства. Можно указать ту же группу, что и для тревог.</FieldDescription>
            </Field>
          </FieldGroup>
        </div>
        {dirty && <p className="px-4 py-2 text-xs text-muted-foreground">Сохраните изменения, чтобы проверить отправку.</p>}
      </div>
    </Section>
  )
}
