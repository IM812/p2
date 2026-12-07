import { Fragment } from 'react'
import { BotIcon, FilterIcon, InboxIcon, MessagesSquareIcon, RouteIcon } from 'lucide-react'
import type { Overview } from '@/lib/api/service'
import { formatNumber, formatPercent } from '@/lib/format'
import { cn } from '@/lib/utils'
import { FlowArrow, FlowNode, type FlowNodeProps } from './flow'

export function pipelineStages(data: Overview | undefined): FlowNodeProps[] {
  const f = data?.funnel
  const received = f?.received ?? 0
  const ratio = (n: number) => (received ? n / received : 0)
  return [
    {
      icon: MessagesSquareIcon,
      title: 'Подключённые чаты',
      subtitle: data?.infra.pendingChats
        ? `${formatNumber(data.infra.pendingChats)} ждут категорию`
        : f
          ? `${formatNumber(received)} входящих сообщений`
          : 'Источник сообщений',
      value: data ? formatNumber(data.infra.activeChats) : undefined,
      hint: data ? `из ${formatNumber(data.infra.chats)}` : undefined,
      share: data && data.infra.chats ? data.infra.activeChats / data.infra.chats : 0,
      tone: 'info',
      href: '/chats',
    },
    {
      icon: FilterIcon,
      title: 'Фильтрация',
      subtitle: 'Стоп-слова и ключевые слова',
      value: f ? formatNumber(f.passedFilter) : undefined,
      hint: f ? formatPercent(f.passedFilter, f.received) : undefined,
      share: f ? ratio(f.passedFilter) : 0,
      tone: 'neutral',
      href: '/categories',
    },
    {
      icon: BotIcon,
      title: 'Первый AI-промпт',
      subtitle: 'Квалификация запроса',
      value: f ? formatNumber(f.passedAi1) : undefined,
      hint: f ? formatPercent(f.passedAi1, f.passedFilter) : undefined,
      share: f ? ratio(f.passedAi1) : 0,
      tone: 'accent',
      href: '/categories',
    },
    {
      icon: RouteIcon,
      title: 'Второй AI-промпт',
      subtitle: 'Маршрут и ответ',
      value: f ? formatNumber(f.applications) : undefined,
      hint: f ? formatPercent(f.applications, f.passedAi1) : undefined,
      share: f ? ratio(f.applications) : 0,
      tone: 'accent',
      href: '/categories',
    },
    {
      icon: InboxIcon,
      title: 'Заявки',
      subtitle: 'Готовы к работе',
      value: f ? formatNumber(f.applications) : undefined,
      hint: f ? `${formatPercent(f.applications, f.received)} от входящих` : undefined,
      share: f ? ratio(f.applications) : 0,
      tone: 'success',
      href: '/applications',
      highlight: true,
    },
  ]
}

export function ProcessingPipeline({
  data,
  orientation = 'responsive',
}: {
  data: Overview | undefined
  orientation?: 'responsive' | 'vertical'
}) {
  const stages = pipelineStages(data)
  const horizontal = orientation === 'responsive'
  return (
    <ol className={cn('flex flex-col', horizontal && 'lg:flex-row lg:items-stretch')}>
      {stages.map((stage, i) => (
        <Fragment key={stage.title}>
          {i > 0 && (
            <li aria-hidden className="flex">
              <FlowArrow responsive={horizontal} className="w-full" />
            </li>
          )}
          <li className={cn('flex min-w-0 flex-col', horizontal && 'lg:flex-1')}>
            <FlowNode {...stage} loading={!data} className="flex-1" />
          </li>
        </Fragment>
      ))}
    </ol>
  )
}
