'use client'

import { useState } from 'react'
import { DatabaseIcon, MonitorIcon, RadioTowerIcon, ServerIcon, SparklesIcon, WorkflowIcon } from 'lucide-react'
import { ErrorState } from '@/components/shared/data-states'
import { PageBody, PageHeader, Section } from '@/components/shared/page-header'
import { PeriodToggle } from '@/components/shared/period-toggle'
import { useOverview, useSettings, useSystemStatus } from '@/lib/api/hooks'
import { formatNumber } from '@/lib/format'
import { periodLabel } from '@/lib/labels'
import type { Period } from '@/lib/types'
import { FlowArrow, FlowNode } from './flow'
import { ProcessingPipeline } from './processing-pipeline'
import { WorkerResourcesSection } from './worker-resources'

function Legend() {
  const items = [
    { tone: 'bg-success', label: 'Работает штатно' },
    { tone: 'bg-warning', label: 'Частично / требует внимания' },
    { tone: 'bg-destructive', label: 'Недоступно' },
  ]
  return (
    <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
      {items.map((i) => (
        <li key={i.label} className="flex items-center gap-1.5">
          <span aria-hidden className={`size-1.5 rounded-full ${i.tone}`} />
          {i.label}
        </li>
      ))}
    </ul>
  )
}

export function SystemView() {
  const [period, setPeriod] = useState<Period>('today')
  const { data, error, mutate } = useOverview(period)
  const { data: settings } = useSettings()
  const loading = !data && !error
  const { data: status } = useSystemStatus()
  const worker = status?.workers.find((w) => w.online) ?? null

  const apiStatus = error ? 'danger' : 'success'
  const workerOk = !!worker
  const aiErrors = data?.funnel.errors ?? 0

  return (
    <>
      <PageHeader
        title="Схема системы"
        description="Как устроен парсер: от веб-панели до заявок. Узлы показывают живые показатели и ведут в соответствующие разделы."
        actions={<PeriodToggle value={period} onChange={setPeriod} />}
      />
      <PageBody>
        {error && <ErrorState error={error} onRetry={() => mutate()} />}

        <div className="grid gap-4 lg:grid-cols-[minmax(0,5fr)_minmax(0,6fr)]">
          <Section
            title="Инфраструктура"
            description="Компоненты и связи между ними"
            bodyClassName="flex flex-col p-4 md:p-5"
          >
            <FlowNode
              icon={MonitorIcon}
              title="Веб-панель"
              subtitle="Parser Control Center"
              tone="info"
              status="success"
              statusLabel="Вы здесь"
            />
            <FlowArrow label="HTTPS · REST" />
            <FlowNode
              icon={ServerIcon}
              title="Backend API"
              subtitle="Next.js Route Handlers"
              tone="accent"
              status={apiStatus}
              statusLabel={error ? 'Ошибка' : 'Онлайн'}
              href="/settings"
            />
            <div className="grid grid-cols-2 gap-3">
              <FlowArrow label="SQL" />
              <FlowArrow label="Запросы к модели" />
              <FlowNode
                icon={DatabaseIcon}
                title="База данных"
                subtitle="Сообщения и заявки"
                value={data ? formatNumber(data.funnel.received) : undefined}
                hint={periodLabel[period].toLowerCase()}
                loading={loading}
                tone="neutral"
                status={apiStatus}
                href="/events"
              />
              <FlowNode
                icon={SparklesIcon}
                title="AI API"
                subtitle={settings?.defaultModel ?? 'Vercel AI Gateway'}
                value={data ? formatNumber(aiErrors) : undefined}
                hint="ошибок"
                loading={loading}
                tone="accent"
                status={worker && !worker.aiConfigured ? 'danger' : aiErrors > 0 ? 'warning' : 'success'}
                statusLabel={worker && !worker.aiConfigured ? 'Нет ключа' : undefined}
                href="/categories"
              />
              <FlowArrow direction="up" label="Сохраняет сообщения" />
              <div aria-hidden />
            </div>
            <FlowNode
              icon={WorkflowIcon}
              title={worker?.mode === 'serverless' ? 'Обработчик (Vercel)' : 'Telegram Worker'}
              subtitle={
                worker
                  ? worker.mode === 'serverless'
                    ? `Циклы по cron / из панели · в очереди ${status?.queue.pending ?? 0}`
                    : `${worker.workerId} · в очереди ${status?.queue.pending ?? 0}`
                  : 'Циклы на Vercel или постоянный процесс на VPS'
              }
              value={worker ? `${worker.connectedAccounts} / ${data?.infra.accounts ?? 0}` : undefined}
              hint="аккаунтов подключено"
              share={worker && data?.infra.accounts ? worker.connectedAccounts / data.infra.accounts : 0}
              loading={!status && !error}
              tone="info"
              status={!worker ? 'danger' : worker.telegramConfigured ? 'success' : 'warning'}
              statusLabel={!worker ? 'Офлайн' : worker.telegramConfigured ? 'Онлайн' : 'Нет API ID'}
              href="/accounts"
            />
            <FlowArrow label="Сессии аккаунтов" />
            <FlowNode
              icon={RadioTowerIcon}
              title="Telegram MTProto"
              subtitle="Протокол Telegram"
              value={worker ? formatNumber(worker.monitoredChats) : undefined}
              hint="чатов слушаем"
              loading={loading}
              tone="info"
              status={workerOk ? 'success' : 'warning'}
              href="/chats"
            />
          </Section>

          <Section
            title="Конвейер обработки сообщения"
            description={`Поступает из Telegram MTProto · ${periodLabel[period].toLowerCase()}`}
            bodyClassName="flex flex-col p-4 md:p-5"
          >
            <ProcessingPipeline data={data} orientation="vertical" />
          </Section>
        </div>

        <WorkerResourcesSection worker={worker} />

        <Legend />
      </PageBody>
    </>
  )
}
