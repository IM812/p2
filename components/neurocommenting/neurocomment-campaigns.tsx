'use client'

import { useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { FolderIcon, MessageCircleMoreIcon, PlusIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { EmptyState, ErrorState, TableEmptyRow, TableSkeletonRows } from '@/components/shared/data-states'
import { PageBody, PageHeader } from '@/components/shared/page-header'
import { RelativeTime } from '@/components/shared/primitives'
import { StatusBadge } from '@/components/shared/status-badge'
import { useNeurocommentCampaigns } from '@/lib/api/hooks'
import { formatNumber } from '@/lib/format'
import { campaignBase } from './campaign-context'
import { CreateCampaignDialog } from './create-campaign-dialog'

export function NeurocommentCampaigns() {
  const router = useRouter()
  const { data, error, isLoading, mutate } = useNeurocommentCampaigns()
  const [creating, setCreating] = useState(false)
  const cols = 6

  return (
    <>
      <PageHeader
        title="Нейрокомментинг"
        description="Проекты нейрокомментинга: у каждого свои каналы, аккаунты, описание продукта и правила. Проект можно привязать к категории и настраивать прямо из неё."
        actions={
          <Button onClick={() => setCreating(true)}>
            <PlusIcon data-icon="inline-start" />
            Создать проект
          </Button>
        }
      />
      <PageBody>
        {error && <ErrorState error={error} onRetry={() => mutate()} />}
        <div className="overflow-hidden rounded-lg border bg-card">
          <Table className="text-[13px]">
            <TableHeader>
              <TableRow className="hover:bg-transparent">
                <TableHead className="pl-3">Проект</TableHead>
                <TableHead className="hidden sm:table-cell">Статус</TableHead>
                <TableHead className="hidden text-right sm:table-cell">Каналы</TableHead>
                <TableHead className="hidden text-right md:table-cell">Аккаунты</TableHead>
                <TableHead className="hidden text-right sm:table-cell">Опубликовано</TableHead>
                <TableHead className="hidden pr-3 lg:table-cell">Активность</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {isLoading && !data && <TableSkeletonRows cols={cols} rows={3} />}
              {data?.length === 0 && (
                <TableEmptyRow cols={cols}>
                  <EmptyState
                    icon={MessageCircleMoreIcon}
                    title="Проектов пока нет"
                    description="Создайте проект под продукт или категорию: опишите, что продвигаете, выберите аккаунты и каналы, где они будут комментировать новые посты."
                    action={
                      <Button size="sm" onClick={() => setCreating(true)}>
                        <PlusIcon data-icon="inline-start" />
                        Создать первый проект
                      </Button>
                    }
                  />
                </TableEmptyRow>
              )}
              {data?.map((c) => {
                const href = campaignBase(c.id)
                return (
                  <TableRow key={c.id} className="cursor-pointer" onClick={() => router.push(href)}>
                    <TableCell className="max-w-96 pl-3 max-sm:w-full max-sm:max-w-0 max-sm:pr-3">
                      <Link href={href} className="flex flex-col outline-none focus-visible:underline" onClick={(e) => e.stopPropagation()}>
                        <span className="truncate font-medium">{c.name}</span>
                        <span className="flex min-w-0 items-center gap-1 truncate text-xs text-muted-foreground">
                          {c.categoryName ? (
                            <>
                              <FolderIcon aria-hidden className="size-3 shrink-0" />
                              <span className="truncate">{c.categoryName}</span>
                            </>
                          ) : (
                            'Без категории'
                          )}
                        </span>
                      </Link>
                      <span className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground sm:hidden">
                        <StatusBadge meta={c.enabled ? { label: 'Работает', tone: 'success' } : { label: 'Остановлен', tone: 'neutral' }} />
                        <span className="tabular">{c.channels} каналов</span>
                        <span aria-hidden="true">·</span>
                        <span className="tabular">{formatNumber(c.sentToday)} сегодня</span>
                      </span>
                    </TableCell>
                    <TableCell className="hidden sm:table-cell">
                      <div className="flex flex-wrap items-center gap-1">
                        <StatusBadge meta={c.enabled ? { label: 'Работает', tone: 'success' } : { label: 'Остановлен', tone: 'neutral' }} />
                        <StatusBadge meta={c.mode === 'auto' ? { label: 'Авто', tone: 'accent' } : { label: 'Модерация', tone: 'info' }} />
                        {c.awaitingApproval > 0 && (
                          <Link href={`${href}/queue?status=awaiting_approval`} onClick={(e) => e.stopPropagation()} className="rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring">
                            <StatusBadge meta={{ label: `Ждут: ${c.awaitingApproval}`, tone: 'warning' }} />
                          </Link>
                        )}
                      </div>
                    </TableCell>
                    <TableCell className="hidden text-right tabular sm:table-cell">
                      {c.channels}
                      {c.pausedChannels > 0 && <span className="text-xs text-warning"> · {c.pausedChannels} на паузе</span>}
                    </TableCell>
                    <TableCell className="hidden text-right tabular md:table-cell">{c.accounts}</TableCell>
                    <TableCell className="hidden text-right tabular sm:table-cell">
                      {formatNumber(c.sentToday)}
                      <span className="text-xs text-muted-foreground"> сегодня · {formatNumber(c.sentTotal)} всего</span>
                    </TableCell>
                    <TableCell className="hidden pr-3 text-muted-foreground lg:table-cell">
                      {c.lastActivityAt ? <RelativeTime iso={c.lastActivityAt} /> : 'Не было'}
                    </TableCell>
                  </TableRow>
                )
              })}
            </TableBody>
          </Table>
          {data && data.length > 0 && (
            <div className="border-t px-3 py-2 text-xs text-muted-foreground">
              Дневной лимит аккаунта считается по всем проектам вместе — Telegram видит аккаунт, а не проект.
            </div>
          )}
        </div>
      </PageBody>
      <CreateCampaignDialog open={creating} onOpenChange={setCreating} />
    </>
  )
}
