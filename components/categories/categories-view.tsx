'use client'

import { useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { FolderKanbanIcon, PlusIcon, SearchIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { EmptyState, ErrorState, TableEmptyRow, TableSkeletonRows } from '@/components/shared/data-states'
import { PageBody, PageHeader } from '@/components/shared/page-header'
import { Mono, RelativeTime } from '@/components/shared/primitives'
import { StatusBadge } from '@/components/shared/status-badge'
import { SearchInput, Toolbar } from '@/components/shared/table-controls'
import { useCategories } from '@/lib/api/hooks'
import type { CategoryView } from '@/lib/api/service'
import { formatNumber, formatPercent } from '@/lib/format'
import { categoryStatusMeta, type StatusMeta } from '@/lib/labels'
import { BotGroupsPopover } from './bot-groups-popover'
import { CreateCategoryDialog } from './create-category-dialog'

const STALE_DAYS = 3

type Problem = 'no_group' | 'bot_rights' | 'bot_blind' | 'stale'

const PROBLEMS: Record<Problem, StatusMeta & { tab: string; hint: string }> = {
  no_group: {
    label: 'Нет группы для заявок',
    tone: 'warning',
    tab: 'delivery',
    hint: 'Не выбрана группа Telegram, куда бот присылает заявки операторам (ни общая, ни для заявок, ключевых слов или ответов). Нажмите — откроется вкладка «Доставка»',
  },
  bot_rights: { label: 'Бот без прав', tone: 'danger', tab: 'delivery', hint: 'Бота нет в группе или ему запрещено писать' },
  bot_blind: { label: 'Бот не видит 👍/👎', tone: 'warning', tab: 'delivery', hint: 'Бот не администратор в группе — Telegram не присылает ему реакции операторов' },
  stale: { label: `Нет заявок ${STALE_DAYS}+ дн.`, tone: 'neutral', tab: 'diagnostics', hint: `Активна, но заявок не было ${STALE_DAYS} дня или больше — откроется диагностика` },
}

function problemsOf(c: CategoryView): Problem[] {
  const b = c.delivery.bot
  const list: Problem[] = []
  if (!b.chatId && !b.keywordsChatId && !b.applicationsChatId && !b.repliesChatId) list.push('no_group')
  if (c.botProblemGroups > 0) list.push('bot_rights')
  else if (c.botBlindGroups > 0) list.push('bot_blind')
  const staleSince = Date.now() - STALE_DAYS * 86_400_000
  if (c.status === 'active' && (!c.lastApplicationAt || new Date(c.lastApplicationAt).getTime() < staleSince)) list.push('stale')
  return list
}

const badgeTarget = 'rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring'

/** Bot problems open the per-group check right on the list; the rest lead to the tab that fixes them. */
function ProblemBadge({ problem, categoryId }: { problem: Problem; categoryId: string }) {
  const meta = PROBLEMS[problem]
  if (problem === 'bot_rights' || problem === 'bot_blind') {
    return (
      <BotGroupsPopover
        categoryId={categoryId}
        trigger={
          <button type="button" title={`${meta.hint}. Нажмите, чтобы увидеть группы`} className={`cursor-pointer ${badgeTarget}`}>
            <StatusBadge meta={meta} />
          </button>
        }
      />
    )
  }
  return (
    <Link href={`/categories/${categoryId}?tab=${meta.tab}`} title={meta.hint} onClick={(e) => e.stopPropagation()} className={badgeTarget}>
      <StatusBadge meta={meta} />
    </Link>
  )
}

export function CategoriesView({ openCreate }: { openCreate?: boolean }) {
  const router = useRouter()
  const { data, error, isLoading, mutate } = useCategories()
  const [creating, setCreating] = useState(!!openCreate)
  const [search, setSearch] = useState('')
  const [filters, setFilters] = useState<Problem[]>([])
  const cols = 7

  const rows = (data ?? []).map((c) => ({ c, problems: problemsOf(c) }))
  const counts = Object.fromEntries((Object.keys(PROBLEMS) as Problem[]).map((p) => [p, rows.filter((r) => r.problems.includes(p)).length])) as Record<Problem, number>
  const needle = search.trim().toLowerCase()
  const shown = rows.filter(
    ({ c, problems }) =>
      (!needle || c.name.toLowerCase().includes(needle) || c.slug.includes(needle) || c.description.toLowerCase().includes(needle)) &&
      (filters.length === 0 || filters.some((f) => problems.includes(f))),
  )
  const filtering = !!needle || filters.length > 0

  return (
    <>
      <PageHeader
        title="Категории"
        description="Каждая категория — отдельное направление мониторинга со своими чатами, правилами фильтрации и двумя AI-промптами."
        actions={
          <Button onClick={() => setCreating(true)}>
            <PlusIcon data-icon="inline-start" />
            Создать категорию
          </Button>
        }
      />
      <PageBody>
        {error && <ErrorState error={error} onRetry={() => mutate()} />}
        <div className="overflow-hidden rounded-lg border bg-card">
          {data && data.length > 0 && (
            <Toolbar>
              <SearchInput value={search} onChange={setSearch} placeholder="Название, идентификатор или описание" />
              <ToggleGroup
                multiple
                variant="outline"
                size="sm"
                value={filters}
                onValueChange={(v) => setFilters(v as Problem[])}
                aria-label="Фильтр по проблемам"
                className="max-w-full overflow-x-auto [scrollbar-width:none]"
              >
                {(Object.keys(PROBLEMS) as Problem[]).map((p) => (
                  <ToggleGroupItem key={p} value={p} title={PROBLEMS[p].hint} disabled={counts[p] === 0 && !filters.includes(p)}>
                    {PROBLEMS[p].label} · <span className="tabular">{counts[p]}</span>
                  </ToggleGroupItem>
                ))}
              </ToggleGroup>
              {filtering && (
                <Button variant="ghost" size="sm" onClick={() => { setSearch(''); setFilters([]) }}>
                  Сбросить
                </Button>
              )}
            </Toolbar>
          )}
          <Table className="text-[13px]">
            <TableHeader>
              <TableRow className="hover:bg-transparent">
                <TableHead className="pl-3">Категория</TableHead>
                <TableHead className="hidden sm:table-cell">Статус</TableHead>
                <TableHead className="hidden text-right sm:table-cell">Чаты</TableHead>
                <TableHead className="hidden text-right md:table-cell">Правила</TableHead>
                <TableHead className="hidden text-right lg:table-cell">Входящие · 7 дн.</TableHead>
                <TableHead className="hidden text-right sm:table-cell">Заявки · 7 дн.</TableHead>
                <TableHead className="hidden pr-3 xl:table-cell">Последняя заявка</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {isLoading && !data && <TableSkeletonRows cols={cols} rows={5} />}
              {data?.length === 0 && (
                <TableEmptyRow cols={cols}>
                  <EmptyState
                    icon={FolderKanbanIcon}
                    title="Категорий пока нет"
                    description="Создайте первую категорию: задайте ключевые слова, стоп-слова и два AI-промпта, затем назначьте её чатам."
                    action={<Button size="sm" onClick={() => setCreating(true)}><PlusIcon data-icon="inline-start" />Создать первую категорию</Button>}
                  />
                </TableEmptyRow>
              )}
              {data && data.length > 0 && shown.length === 0 && (
                <TableEmptyRow cols={cols}>
                  <EmptyState
                    icon={SearchIcon}
                    title="Ничего не найдено"
                    description="Под запрос и выбранные фильтры не подходит ни одна категория."
                    action={<Button size="sm" variant="outline" onClick={() => { setSearch(''); setFilters([]) }}>Сбросить фильтры</Button>}
                  />
                </TableEmptyRow>
              )}
              {shown.map(({ c, problems }) => (
                <TableRow key={c.id} className="cursor-pointer" onClick={() => router.push(`/categories/${c.id}`)}>
                  <TableCell className="max-w-96 pl-3 max-sm:w-full max-sm:max-w-0 max-sm:pr-3">
                    <Link href={`/categories/${c.id}`} className="flex flex-col outline-none focus-visible:underline" onClick={(e) => e.stopPropagation()}>
                      <span className="flex min-w-0 items-baseline gap-2">
                        <span className="truncate font-medium">{c.name}</span>
                        <Mono className="hidden truncate sm:inline">{c.slug}</Mono>
                      </span>
                      <span className="truncate text-xs text-muted-foreground">{c.description || 'Без описания'}</span>
                    </Link>
                    <span className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground sm:hidden">
                      <StatusBadge meta={categoryStatusMeta[c.status]} />
                      {problems.map((p) => (
                        <ProblemBadge key={p} problem={p} categoryId={c.id} />
                      ))}
                      <span className="tabular">{c.activeChatsCount} / {c.chatsCount} чатов</span>
                      <span aria-hidden="true">·</span>
                      <span className="tabular">{formatNumber(c.applications7d)} заявок за 7 дн.</span>
                    </span>
                  </TableCell>
                  <TableCell className="hidden sm:table-cell">
                    <div className="flex flex-wrap items-center gap-1">
                      <StatusBadge meta={categoryStatusMeta[c.status]} />
                      {problems.map((p) => (
                        <ProblemBadge key={p} problem={p} categoryId={c.id} />
                      ))}
                    </div>
                  </TableCell>
                  <TableCell className="hidden text-right tabular sm:table-cell" onClick={(e) => e.stopPropagation()}>
                    <Link href={`/categories/${c.id}?tab=chats`} className="hover:underline">{c.activeChatsCount} / {c.chatsCount}</Link>
                  </TableCell>
                  <TableCell className="hidden text-right tabular md:table-cell">
                    {c.rulesCount}
                    <span className="text-xs text-muted-foreground"> · {formatNumber(c.keywordsCount)} знач.</span>
                  </TableCell>
                  <TableCell className="hidden text-right tabular lg:table-cell">{formatNumber(c.received7d)}</TableCell>
                  <TableCell className="hidden text-right tabular sm:table-cell">
                    {formatNumber(c.applications7d)}
                    <span className="text-xs text-muted-foreground"> · {formatPercent(c.applications7d, c.received7d)}</span>
                  </TableCell>
                  <TableCell className="hidden pr-3 text-muted-foreground xl:table-cell">
                    {c.lastApplicationAt ? <RelativeTime iso={c.lastApplicationAt} /> : 'Не было'}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          {data && data.length > 0 && (
            <div className="border-t px-3 py-2 text-xs text-muted-foreground">
              {filtering ? `Показано ${shown.length} из ${data.length}. ` : ''}Чаты: в мониторинге / назначено. Доля заявок — от входящих сообщений категории.
            </div>
          )}
        </div>
      </PageBody>
      <CreateCategoryDialog open={creating} onOpenChange={setCreating} />
    </>
  )
}
