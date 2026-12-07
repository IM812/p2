'use client'

import { useState } from 'react'
import Link from 'next/link'
import { EyeIcon, LinkIcon, RefreshCwIcon, SendIcon, SparklesIcon } from 'lucide-react'
import { toast } from 'sonner'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Field, FieldContent, FieldDescription, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { Spinner } from '@/components/ui/spinner'
import { Switch } from '@/components/ui/switch'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { ErrorState } from '@/components/shared/data-states'
import { Section } from '@/components/shared/page-header'
import { RelativeTime } from '@/components/shared/primitives'
import { api, errorMessage, revalidate, useBotChats, useBots, useCategoryReport, useSettings } from '@/lib/api/hooks'
import type { CategoryReportSettings, CategoryView } from '@/lib/api/service'
import { BotGroupField, BotTopicField } from './bot-target-fields'
import { humanizeError } from "@/lib/error-explain"

const HOURS = Array.from({ length: 24 }, (_, h) => ({ value: String(h), label: `${String(h).padStart(2, '0')}:00` }))
const WEEKDAYS = ['Понедельник', 'Вторник', 'Среда', 'Четверг', 'Пятница', 'Суббота', 'Воскресенье'].map((label, i) => ({
  value: String(i + 1),
  label,
}))

interface Draft {
  enabled: boolean
  botId: string | null
  chatId: string
  topic: string
  period: 'daily' | 'weekly' | 'monthly'
  hour: string
  weekday: string
  agentEnabled: boolean
  alertsEnabled: boolean
  inviteNotify: boolean
}

const toDraft = (r: CategoryReportSettings, fallbackBot: string | null): Draft => ({
  enabled: r.enabled,
  agentEnabled: r.agentEnabled,
  alertsEnabled: r.alertsEnabled,
  inviteNotify: r.inviteNotify,
  botId: r.botId ?? fallbackBot,
  chatId: r.chatId,
  topic: r.topicId ? String(r.topicId) : '',
  period: r.period,
  hour: String(r.hour),
  weekday: String(r.weekday),
})

function PlainSelect({ id, items, value, onChange, className }: { id: string; items: { value: string; label: string }[]; value: string; onChange: (v: string) => void; className?: string }) {
  return (
    <Select items={items} value={value} onValueChange={(v) => v != null && onChange(String(v))}>
      <SelectTrigger id={id} className={className}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent alignItemWithTrigger={false}>
        <SelectGroup>
          {items.map((i) => (
            <SelectItem key={i.value} value={i.value}>
              {i.label}
            </SelectItem>
          ))}
        </SelectGroup>
      </SelectContent>
    </Select>
  )
}

function BindGroup({ category, report, botUsername, chatTitle }: { category: CategoryView; report: CategoryReportSettings; botUsername?: string; chatTitle?: string }) {
  const [checking, setChecking] = useState(false)
  if (!report.bindCode) return null
  const link = botUsername ? `https://t.me/${botUsername}?startgroup=${report.bindCode}` : null
  const bound = report.chatId !== ''

  async function check() {
    setChecking(true)
    try {
      await revalidate('category-report')
    } finally {
      setChecking(false)
    }
  }

  return (
    <div className="flex flex-col gap-3 rounded-md border bg-muted/30 p-3">
      <div className="flex flex-col gap-1">
        <p className="text-sm font-medium">
          {bound ? (
            <>
              Группа привязана: {chatTitle ? `«${chatTitle}»` : report.chatId}
            </>
          ) : (
            'Привязать группу одной кнопкой'
          )}
        </p>
        <p className="text-sm leading-relaxed text-muted-foreground text-pretty">
          Telegram предложит выбрать группу. Бот сам поймёт, что это группа категории «{category.name}», включит ежедневный отчёт и
          ответит в группе. Если у группы есть топики, после добавления напишите{' '}
          <code className="font-mono text-xs">/bind{botUsername ? `@${botUsername}` : ''} {report.bindCode}</code> внутри нужного топика.
        </p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {link ? (
          <Button size="sm" render={<a href={link} target="_blank" rel="noreferrer" />} nativeButton={false}>
            <LinkIcon data-icon="inline-start" />
            {bound ? 'Привязать другую группу' : 'Привязать группу'}
          </Button>
        ) : (
          <p className="text-sm text-muted-foreground">У выбранного бота нет @username — выберите другого бота.</p>
        )}
        <Button size="sm" variant="ghost" onClick={check} disabled={checking}>
          {checking ? <Spinner data-icon="inline-start" /> : <RefreshCwIcon data-icon="inline-start" />}
          Проверить привязку
        </Button>
      </div>
    </div>
  )
}

function ReportForm({ category, report, bots }: { category: CategoryView; report: CategoryReportSettings; bots: NonNullable<ReturnType<typeof useBots>['data']> }) {
  const fallbackBot = bots.find((b) => b.isDefault)?.id ?? bots[0]?.id ?? null
  const initial = toDraft(report, fallbackBot)
  const [d, setD] = useState<Draft>(initial)
  const [saving, setSaving] = useState(false)
  const [sending, setSending] = useState(false)
  const [previewing, setPreviewing] = useState(false)
  const [preview, setPreview] = useState<string | null>(null)
  const [analyzing, setAnalyzing] = useState(false)
  const [analysis, setAnalysis] = useState<string | null>(null)
  const { data: settings } = useSettings()
  const { data: botChats } = useBotChats(d.botId)
  const activeBot = bots.find((b) => b.id === d.botId)
  const chat = botChats?.find((c) => c.chatId === d.chatId)
  const showTopic = chat ? chat.isForum : d.chatId.startsWith('-100')
  const dirty = JSON.stringify(d) !== JSON.stringify(initial)
  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => setD((x) => ({ ...x, [k]: v }))

  async function save() {
    setSaving(true)
    try {
      await api.updateCategoryReport(category.id, {
        enabled: d.enabled,
        botId: d.botId,
        chatId: d.chatId,
        topicId: showTopic && d.topic ? Number(d.topic) : null,
        period: d.period,
        hour: Number(d.hour),
        weekday: Number(d.weekday),
        agentEnabled: d.agentEnabled,
        alertsEnabled: d.alertsEnabled,
        inviteNotify: d.inviteNotify,
      })
      await revalidate('category-report')
      toast.success(d.enabled ? 'Отчёт включён' : 'Настройки отчёта сохранены')
    } catch (err) {
      toast.error(errorMessage(err))
    } finally {
      setSaving(false)
    }
  }

  async function sendNow() {
    setSending(true)
    try {
      await api.sendCategoryReportNow(category.id)
      await revalidate('category-report')
      toast.success('Отчёт отправлен в группу')
    } catch (err) {
      toast.error(errorMessage(err))
    } finally {
      setSending(false)
    }
  }

  async function showPreview() {
    setPreviewing(true)
    try {
      setPreview((await api.previewCategoryReport(category.id)).text)
    } catch (err) {
      toast.error(errorMessage(err))
    } finally {
      setPreviewing(false)
    }
  }

  async function runAnalysis() {
    setAnalyzing(true)
    try {
      setAnalysis((await api.previewCategoryAgent(category.id)).text)
    } catch (err) {
      toast.error(errorMessage(err))
    } finally {
      setAnalyzing(false)
    }
  }

  const botItems = bots.map((b) => ({ value: b.id, label: `@${b.username || b.name}${b.problem ? ' · ошибка' : ''}` }))
  const tz = settings?.timezone || 'Europe/Moscow'

  return (
    <div className="grid items-start gap-4 xl:grid-cols-2">
      <Section title="Отчёт по категории" description="Отдельный бот присылает в выбранную группу сводку: заявки, чаты и кто работает на категорию.">
        <div className="flex flex-col gap-5 p-4">
          {report.lastError && (
            <Alert variant="destructive">
              <AlertDescription>Последняя отправка не прошла: {humanizeError(report.lastError)}</AlertDescription>
            </Alert>
          )}
          <BindGroup category={category} report={report} botUsername={activeBot?.username} chatTitle={botChats?.find((c) => c.chatId === report.chatId)?.title} />

          <FieldGroup>
            <Field orientation="horizontal">
              <FieldContent>
                <FieldLabel htmlFor="r-enabled">Присылать по расписанию</FieldLabel>
                <FieldDescription>
                  {report.lastSentAt ? (
                    <>
                      Последний отчёт отправлен <RelativeTime iso={report.lastSentAt} />.
                    </>
                  ) : (
                    'Отчёт ещё не отправлялся.'
                  )}
                </FieldDescription>
              </FieldContent>
              <Switch id="r-enabled" checked={d.enabled} onCheckedChange={(v) => set('enabled', v)} />
            </Field>

            <Field>
              <FieldLabel htmlFor="r-bot">Бот для отчётов</FieldLabel>
              <PlainSelect id="r-bot" items={botItems} value={d.botId ?? ''} onChange={(v) => setD((x) => ({ ...x, botId: v, topic: '' }))} className="w-full" />
              <FieldDescription>
                {activeBot?.problem
                  ? `Бот не отвечает: ${activeBot.problem}`
                  : 'Можно выбрать отдельного бота, не того, что присылает заявки. Новых ботов добавляют в '}
                {!activeBot?.problem && (
                  <>
                    <Link href="/settings" className="underline underline-offset-2">
                      Настройках
                    </Link>
                    .
                  </>
                )}
              </FieldDescription>
            </Field>

            <BotGroupField
              id="r-chat"
              label="Группа для отчётов"
              chats={botChats ?? []}
              value={d.chatId}
              onChange={(v) => setD((x) => ({ ...x, chatId: v, topic: '' }))}
              botUsername={activeBot?.username}
              useTopics={showTopic}
            />
            {showTopic && <BotTopicField id="r-topic" label="ID топика" chat={chat} value={d.topic} onChange={(v) => set('topic', v)} />}
          </FieldGroup>

          <FieldGroup>
            <Field>
              <FieldLabel>Как часто</FieldLabel>
              <ToggleGroup variant="outline" size="sm" value={[d.period]} onValueChange={(v) => v[0] && set('period', v[0] as Draft['period'])} aria-label="Период отчёта">
                <ToggleGroupItem value="daily">Каждый день</ToggleGroupItem>
                <ToggleGroupItem value="weekly">Раз в неделю</ToggleGroupItem>
                <ToggleGroupItem value="monthly">Раз в месяц</ToggleGroupItem>
              </ToggleGroup>
            </Field>
            <div className="flex flex-col gap-4 sm:flex-row">
              {d.period === 'weekly' && (
                <Field className="flex-1">
                  <FieldLabel htmlFor="r-weekday">День</FieldLabel>
                  <PlainSelect id="r-weekday" items={WEEKDAYS} value={d.weekday} onChange={(v) => set('weekday', v)} className="w-full" />
                </Field>
              )}
              <Field className="flex-1">
                <FieldLabel htmlFor="r-hour">Время</FieldLabel>
                <PlainSelect id="r-hour" items={HOURS} value={d.hour} onChange={(v) => set('hour', v)} className="w-full" />
                <FieldDescription>Часовой пояс рабочего пространства: {tz}.</FieldDescription>
              </Field>
            </div>
            <Field orientation="horizontal">
              <FieldContent>
                <FieldLabel htmlFor="r-alerts">Сразу сообщать о проблемах аккаунтов</FieldLabel>
                <FieldDescription>Спамблок, бан или слетевшая сессия у аккаунта этой категории — сообщение в группу сразу, и ещё одно, когда аккаунт восстановится.</FieldDescription>
              </FieldContent>
              <Switch id="r-alerts" checked={d.alertsEnabled} onCheckedChange={(v) => set('alertsEnabled', v)} />
            </Field>
            <Field orientation="horizontal">
              <FieldContent>
                <FieldLabel htmlFor="r-invites">Сообщать о каждом инвайте</FieldLabel>
                <FieldDescription>Какой аккаунт кого пригласил, в какую группу и откуда человек. Вечерний отчёт дополнительно присылает список за день.</FieldDescription>
              </FieldContent>
              <Switch id="r-invites" checked={d.inviteNotify} onCheckedChange={(v) => set('inviteNotify', v)} />
            </Field>
            <Field orientation="horizontal">
              <FieldContent>
                <FieldLabel htmlFor="r-agent">Агент-аналитик</FieldLabel>
                <FieldDescription>
                  Следом за отчётом присылает разбор: где теряются сообщения, какие чаты дают шум, кто теряет чаты и что исправить.
                </FieldDescription>
              </FieldContent>
              <Switch id="r-agent" checked={d.agentEnabled} onCheckedChange={(v) => set('agentEnabled', v)} />
            </Field>
          </FieldGroup>

          <div className="flex flex-wrap items-center gap-2">
            <Button onClick={save} disabled={!dirty || saving}>
              {saving && <Spinner data-icon="inline-start" />}
              Сохранить
            </Button>
            <Button variant="outline" onClick={sendNow} disabled={sending || dirty || !report.chatId}>
              {sending ? <Spinner data-icon="inline-start" /> : <SendIcon data-icon="inline-start" />}
              Отправить сейчас
            </Button>
            {dirty && (
              <Button variant="ghost" onClick={() => setD(initial)}>
                Отменить
              </Button>
            )}
          </div>
          {dirty && report.chatId && <p className="text-xs text-muted-foreground">Сохраните изменения, чтобы отправить отчёт по новым настройкам.</p>}
        </div>
      </Section>

      <Section
        title="Как выглядит отчёт"
        description={`Данные ${d.period === 'monthly' ? 'за последние 30 дней' : d.period === 'weekly' ? 'за последние 7 дней' : 'за сегодня'} — так бот пришлёт его в группу. Отчёт по просмотрам закрепляется в группе автоматически: боту нужно право закреплять сообщения`}
        actions={
          <Button variant="outline" size="sm" onClick={showPreview} disabled={previewing}>
            {previewing ? <Spinner data-icon="inline-start" /> : <EyeIcon data-icon="inline-start" />}
            {preview ? 'Обновить' : 'Показать'}
          </Button>
        }
      >
        <div className="p-4">
          {preview ? (
            <pre className="overflow-x-auto rounded-md bg-muted/50 p-3 font-sans text-sm leading-relaxed whitespace-pre-wrap">{preview}</pre>
          ) : (
            <p className="text-sm leading-relaxed text-muted-foreground text-pretty">
              В отчёт входят: все аккаунты категории с ролями (парсеры, инвайтеры, отправители, комментаторы) и их состояние — спамблоки,
              баны, слетевшие сессии; инвайт — сколько приглашено, пропущено и в очереди, по каждому инвайтеру против дневного лимита;
              заявки по статусам, воронка фильтра и AI, оценки 👍/👎, чаты и откуда пришли заявки.
            </p>
          )}
        </div>
      </Section>

      <Section
        title="Агент-аналитик"
        description="Воронка за 7 дней, примеры отказов AI, источники трафика, потери чатов и мусор в каталоге — с выводами и действиями"
        actions={
          <Button variant="outline" size="sm" onClick={runAnalysis} disabled={analyzing}>
            {analyzing ? <Spinner data-icon="inline-start" /> : <SparklesIcon data-icon="inline-start" />}
            {analysis ? 'Повторить разбор' : 'Запустить разбор'}
          </Button>
        }
        className="xl:col-span-2"
      >
        <div className="p-4">
          {analysis ? (
            <pre className="overflow-x-auto rounded-md bg-muted/50 p-3 font-sans text-sm leading-relaxed whitespace-pre-wrap">{analysis}</pre>
          ) : (
            <p className="text-sm leading-relaxed text-muted-foreground text-pretty">
              {analyzing
                ? 'Агент собирает данные и пишет выводы, это занимает до минуты.'
                : 'Разбор делает один вызов AI. Здесь его можно запустить вручную; по расписанию он приходит в группу отчёта, если включён переключатель «Агент-аналитик».'}
            </p>
          )}
        </div>
      </Section>
    </div>
  )
}

export function CategoryReports({ category }: { category: CategoryView }) {
  const { data: report, error, mutate } = useCategoryReport(category.id)
  const { data: bots } = useBots()
  if (error) return <ErrorState error={error} onRetry={() => mutate()} />
  if (!report || !bots) return <Skeleton className="h-96 w-full" />
  if (bots.length === 0) {
    return (
      <Alert>
        <AlertDescription>
          Сначала добавьте бота в{' '}
          <Link href="/settings" className="underline underline-offset-2">
            Настройках
          </Link>{' '}
          — он будет присылать отчёты.
        </AlertDescription>
      </Alert>
    )
  }
  return <ReportForm key={`${report.botId}-${report.chatId}-${report.period}-${report.hour}-${report.weekday}-${report.enabled}-${report.topicId}-${report.agentEnabled}-${report.alertsEnabled}-${report.inviteNotify}`} category={category} report={report} bots={bots} />
}
