'use client'

import { useState } from 'react'
import Link from 'next/link'
import { AlertTriangleIcon } from 'lucide-react'
import { toast } from 'sonner'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { MessageThreadContext } from '@/components/applications/message-thread'
import { EventsTable } from '@/components/events/events-table'
import { ErrorState } from '@/components/shared/data-states'
import { PageBody, PageHeader, Section } from '@/components/shared/page-header'
import { PipelineTrace } from '@/components/shared/pipeline-trace'
import { CopyButton, DetailList, Mono } from '@/components/shared/primitives'
import { StatusBadge } from '@/components/shared/status-badge'
import { api, errorMessage, revalidate, useMessage } from '@/lib/api/hooks'
import type { MessageView } from '@/lib/api/service'
import { formatDateTime, formatPercent } from '@/lib/format'
import { applicationStatusMeta, chatTypeLabel, destinationMeta, outcomeMeta, ruleTypeMeta, stageLabel } from '@/lib/labels'
import type { ApplicationStatus } from '@/lib/types'
import { humanizeError } from "@/lib/error-explain"

const STATUS_OPTIONS = (Object.keys(applicationStatusMeta) as ApplicationStatus[]).map((s) => ({ value: s, label: applicationStatusMeta[s].label }))

function StatusControl({ view }: { view: MessageView }) {
  const [pending, setPending] = useState(false)
  const app = view.application
  if (!app) return null
  async function change(status: ApplicationStatus) {
    if (!app || status === app.status) return
    setPending(true)
    try {
      await api.setApplicationStatus(app.id, status)
      await revalidate('message', 'messages', 'overview')
      toast.success(`Статус заявки: ${applicationStatusMeta[status].label.toLowerCase()}`)
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      setPending(false)
    }
  }
  return (
    <Select
      items={STATUS_OPTIONS}
      value={app.status}
      onValueChange={(v) => v && change(v as ApplicationStatus)}
      disabled={pending}
    >
      <SelectTrigger className="w-44" aria-label="Статус обработки заявки">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectGroup>
          {STATUS_OPTIONS.map((o) => (
            <SelectItem key={o.value} value={o.value}>
              {o.label}
            </SelectItem>
          ))}
        </SelectGroup>
      </SelectContent>
    </Select>
  )
}

function AiResults({ view }: { view: MessageView }) {
  const r = view.message.result
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Section title="AI-проверка № 1 · квалификация">
        <div className="p-4">
          {r.ai1 ? (
            <DetailList
              items={[
                {
                  label: 'Результат',
                  value: <StatusBadge meta={r.ai1.relevant ? { label: 'Релевантно', tone: 'success' } : { label: 'Нерелевантно', tone: 'neutral' }} />,
                },
                { label: 'Уверенность', value: <span className="tabular">{formatPercent(r.ai1.confidence, 1)}</span> },
                { label: 'Обоснование', value: <span className="text-pretty">{r.ai1.reason}</span> },
                { label: 'Время ответа', value: <span className="tabular">{r.ai1.latencyMs} мс</span> },
              ]}
            />
          ) : (
            <p className="text-sm text-muted-foreground">Проверка не выполнялась — сообщение остановлено на более раннем этапе.</p>
          )}
        </div>
      </Section>
      <Section title="AI-проверка № 2 · маршрутизация">
        <div className="p-4">
          {r.ai2 ? (
            <DetailList
              items={[
                { label: 'Маршрут', value: <Badge variant="secondary">{destinationMeta[r.ai2.destination].label}</Badge> },
                { label: 'Обоснование', value: <span className="text-pretty">{r.ai2.reason}</span> },
                { label: 'Время ответа', value: <span className="tabular">{r.ai2.latencyMs} мс</span> },
              ]}
            />
          ) : (
            <p className="text-sm text-muted-foreground">Проверка не выполнялась.</p>
          )}
        </div>
      </Section>
    </div>
  )
}

export function ApplicationDetail({ id }: { id: string }) {
  const { data: view, error, mutate } = useMessage(id)

  if (error) {
    return (
      <PageBody>
        <ErrorState error={error} onRetry={() => mutate()} title="Сообщение не загружено" />
        <Button variant="outline" className="self-start" render={<Link href="/applications" />} nativeButton={false}>
          К списку заявок
        </Button>
      </PageBody>
    )
  }

  const m = view?.message
  const r = m?.result
  const isApplication = !!view?.application

  return (
    <>
      <PageHeader
        crumbs={[{ label: 'Заявки', href: isApplication || !view ? '/applications' : '/applications?view=all' }, { label: view ? (isApplication ? 'Заявка' : 'Сообщение') : '…' }]}
        title={view ? `${isApplication ? 'Заявка' : 'Сообщение'} от ${m!.authorName}` : <Skeleton className="h-6 w-56" />}
        meta={
          view &&
          (view.application ? (
            <StatusBadge meta={applicationStatusMeta[view.application.status]} />
          ) : (
            <StatusBadge meta={outcomeMeta[r!.outcome]} />
          ))
        }
        description={view ? `${view.chat.title} · ${formatDateTime(m!.receivedAt)}` : undefined}
        actions={view && <StatusControl view={view} />}
      />
      <PageBody>
        {!view || !m || !r ? (
          <Skeleton className="h-96 w-full" />
        ) : (
          <>
            <Section title="Прохождение через систему">
              <div className="p-4">
                <PipelineTrace result={r} />
              </div>
            </Section>

            {(r.rejectionReason || r.error) && (
              <Alert variant={r.outcome === 'error' ? 'destructive' : 'default'}>
                <AlertTriangleIcon />
                <AlertTitle>
                  {r.outcome === 'error' ? 'Ошибка' : 'Отклонено'}
                  {r.failedStage ? ` на этапе «${stageLabel[r.failedStage]}»` : ''}
                </AlertTitle>
                <AlertDescription>{r.error ? humanizeError(r.error) : r.rejectionReason}</AlertDescription>
              </Alert>
            )}

            <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,1fr)_380px]">
              <Section
                title="Текст сообщения"
                actions={<CopyButton value={m.text} label="Скопировать текст" />}
              >
                <div className="flex flex-col gap-3 p-4">
                  <MessageThreadContext thread={m.thread} />
                  <p className="text-sm leading-relaxed whitespace-pre-wrap text-pretty">{m.text}</p>
                  <p className="text-xs text-muted-foreground">
                    {m.authorName}
                    {m.authorUsername ? ` · @${m.authorUsername}` : ''}
                  </p>
                </div>
              </Section>
              <Section title="Источник">
                <div className="p-4">
                  <DetailList
                    items={[
                      {
                        label: 'Чат',
                        value: (
                          <Link href={`/chats?open=${view.chat.id}`} className="text-primary hover:underline">
                            {view.chat.title}
                          </Link>
                        ),
                      },
                      { label: 'Тип', value: chatTypeLabel[view.chat.type] },
                      {
                        label: 'Telegram ID',
                        value: (
                          <span className="inline-flex items-center gap-1">
                            <Mono className="text-foreground">{view.chat.telegramId}</Mono>
                            <CopyButton value={view.chat.telegramId} label="Скопировать ID чата" />
                          </span>
                        ),
                      },
                      {
                        label: 'Аккаунт',
                        value: (
                          <Link href={`/accounts/${view.account.id}`} className="text-primary hover:underline">
                            {view.account.displayName}
                          </Link>
                        ),
                      },
                      {
                        label: 'Категория',
                        value: (
                          <Link href={`/categories/${view.category.id}`} className="text-primary hover:underline">
                            {view.category.name}
                          </Link>
                        ),
                      },
                      { label: 'Получено', value: formatDateTime(m.receivedAt) },
                      {
                        label: 'Маршрут',
                        value: view.application ? destinationMeta[view.application.destination].label : <span className="text-muted-foreground">не определён</span>,
                      },
                    ]}
                  />
                </div>
              </Section>
            </div>

            <Section title="Предварительная фильтрация">
              <div className="p-4">
                {r.filterMatches.length === 0 ? (
                  <p className="text-sm text-muted-foreground">Совпадений с правилами категории нет.</p>
                ) : (
                  <ul className="flex flex-wrap gap-2">
                    {r.filterMatches.map((f, i) => (
                      <li key={`${f.ruleId}-${i}`}>
                        <Badge variant={f.type === 'exclude_any' ? 'destructive' : 'secondary'}>
                          {ruleTypeMeta[f.type].label}: «{f.value}» · {f.ruleName}
                        </Badge>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </Section>

            <AiResults view={view} />

            <Section title="События обработки" description="Записи журнала, связанные с этим сообщением">
              <EventsTable fixed={{ messageId: m.id }} />
            </Section>

            <p className="text-xs text-muted-foreground">
              Создание заявки не отправляет ответ автору. Автоматические ответы в первую версию не входят.
            </p>
          </>
        )}
      </PageBody>
    </>
  )
}
