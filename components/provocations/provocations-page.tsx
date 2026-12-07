'use client'

import { useState } from 'react'
import { MessagesSquareIcon, PencilIcon, PlusIcon, RocketIcon, Trash2Icon, XIcon } from 'lucide-react'
import { toast } from 'sonner'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { Switch } from '@/components/ui/switch'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { ConfirmDialog } from '@/components/shared/confirm-dialog'
import { EmptyState, ErrorState, TableEmptyRow, TableSkeletonRows } from '@/components/shared/data-states'
import { PageBody, PageHeader, Section } from '@/components/shared/page-header'
import { RelativeTime } from '@/components/shared/primitives'
import { FilterSelect, TablePagination, Toolbar } from '@/components/shared/table-controls'
import { api, errorMessage, revalidate, useProvocationScenarios, useProvocations } from '@/lib/api/hooks'
import type { ProvocationScenario, ProvocationStatus } from '@/lib/api/engagement'
import { formatNumber } from '@/lib/format'
import { cn } from '@/lib/utils'
import { PlanDialog } from './plan-dialog'
import { ScenarioDialog } from './scenario-dialog'

const STATUS: Record<ProvocationStatus, { label: string; className: string }> = {
  scheduled: { label: 'В очереди', className: 'bg-muted text-muted-foreground' },
  asked: { label: 'Ждёт ответа', className: 'bg-primary/10 text-primary' },
  done: { label: 'Выполнено', className: 'bg-chart-2/15 text-chart-2' },
  failed: { label: 'Ошибка', className: 'bg-destructive/10 text-destructive' },
  cancelled: { label: 'Отменено', className: 'bg-muted text-muted-foreground' },
}

function ScenarioRow({ s, onEdit, onPlan, onDelete }: { s: ProvocationScenario; onEdit: () => void; onPlan: () => void; onDelete: () => void }) {
  const [toggling, setToggling] = useState(false)
  async function toggle(on: boolean) {
    setToggling(true)
    try {
      await api.saveProvocationScenario(s.id, { ...s, enabled: on })
      await revalidate('provocation-scenarios')
    } catch (err) {
      toast.error(errorMessage(err))
    } finally {
      setToggling(false)
    }
  }
  return (
    <li className="flex flex-col gap-3 px-4 py-3 md:flex-row md:items-center md:gap-6">
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-sm font-medium">{s.name}</span>
          {s.categoryName && <span className="text-xs text-muted-foreground">· {s.categoryName}</span>}
        </div>
        <p className="line-clamp-2 text-xs text-muted-foreground text-pretty">{s.brief}</p>
        <p className="text-xs text-muted-foreground tabular">
          {s.askerAccountIds.length} провок. · {s.answererAccountIds.length} отвеч. · ответ через {s.answerDelayMin}–{s.answerDelayMax} мин · до {s.dailyLimit || '∞'} в сутки
        </p>
      </div>
      <dl className="flex shrink-0 gap-4 text-xs tabular">
        {(
          [
            ['В очереди', s.stats.scheduled],
            ['Ждут ответа', s.stats.asked],
            ['Выполнено', s.stats.done],
            ['Ошибки', s.stats.failed],
          ] as const
        ).map(([label, n]) => (
          <div key={label} className="flex flex-col">
            <dt className="text-muted-foreground">{label}</dt>
            <dd className={cn('text-sm font-medium', label === 'Ошибки' && n > 0 && 'text-destructive')}>{formatNumber(n)}</dd>
          </div>
        ))}
      </dl>
      <div className="flex shrink-0 items-center gap-1">
        <Switch checked={s.enabled} onCheckedChange={(v) => toggle(!!v)} disabled={toggling} aria-label={s.enabled ? 'Приостановить сценарий' : 'Включить сценарий'} />
        <Button variant="outline" size="sm" className="ml-2" onClick={onPlan}>
          <RocketIcon data-icon="inline-start" />
          Запустить
        </Button>
        <Button variant="ghost" size="icon-sm" aria-label="Изменить сценарий" onClick={onEdit}>
          <PencilIcon />
        </Button>
        <Button variant="ghost" size="icon-sm" aria-label="Удалить сценарий" onClick={onDelete}>
          <Trash2Icon />
        </Button>
      </div>
    </li>
  )
}

function TaskLog({ scenarios }: { scenarios: ProvocationScenario[] }) {
  const [scenarioId, setScenarioId] = useState<string | undefined>()
  const [status, setStatus] = useState<ProvocationStatus | undefined>()
  const [page, setPage] = useState(1)
  const { data, error, isLoading, mutate } = useProvocations({ scenarioId, status, page, pageSize: 25 })
  async function cancel(id: string) {
    try {
      await api.cancelProvocation(id)
      await mutate()
      await revalidate('provocation-scenarios')
    } catch (err) {
      toast.error(errorMessage(err))
    }
  }
  if (error) return <ErrorState error={error} onRetry={() => mutate()} />
  return (
    <div className="overflow-hidden rounded-lg border bg-card">
      <Toolbar>
        <span className="text-sm font-medium">Задачи</span>
        <FilterSelect label="Сценарий" value={scenarioId} onChange={(v) => (setScenarioId(v), setPage(1))} options={scenarios.map((s) => ({ value: s.id, label: s.name }))} allLabel="Все сценарии" />
        <FilterSelect
          label="Статус"
          value={status}
          onChange={(v) => (setStatus(v as ProvocationStatus | undefined), setPage(1))}
          options={(Object.keys(STATUS) as ProvocationStatus[]).map((k) => ({ value: k, label: STATUS[k].label }))}
          allLabel="Любой статус"
        />
      </Toolbar>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Чат</TableHead>
            <TableHead>Статус</TableHead>
            <TableHead className="min-w-72">Вопрос и ответ</TableHead>
            <TableHead>Когда</TableHead>
            <TableHead className="w-10">
              <span className="sr-only">Действия</span>
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {isLoading && !data ? (
            <TableSkeletonRows cols={5} rows={5} />
          ) : !data?.items.length ? (
            <TableEmptyRow cols={5}>Задач нет — запустите сценарий по чатам каталога</TableEmptyRow>
          ) : (
            data.items.map((p) => (
              <TableRow key={p.id} className="align-top">
                <TableCell className="max-w-48">
                  <div className="flex flex-col">
                    <span className="truncate text-sm">{p.chatTitle || p.chatLink}</span>
                    <span className="truncate text-xs text-muted-foreground">{p.scenarioName}</span>
                  </div>
                </TableCell>
                <TableCell>
                  <Badge variant="outline" className={cn('border-transparent', STATUS[p.status].className)}>
                    {STATUS[p.status].label}
                  </Badge>
                  {p.error && <p className="mt-1 max-w-48 text-xs text-muted-foreground text-pretty">{p.error}</p>}
                </TableCell>
                <TableCell className="whitespace-normal">
                  {p.question ? (
                    <div className="flex flex-col gap-1 text-xs">
                      <p>
                        <span className="text-muted-foreground">{p.askerName ?? 'Провокатор'}: </span>
                        {p.question}
                      </p>
                      {p.answer && (
                        <p>
                          <span className="text-muted-foreground">{p.answererName ?? 'Отвечающий'}: </span>
                          {p.answer}
                        </p>
                      )}
                    </div>
                  ) : (
                    <span className="text-xs text-muted-foreground">Тексты напишет AI перед отправкой</span>
                  )}
                </TableCell>
                <TableCell className="text-xs text-muted-foreground">
                  {p.status === 'scheduled' ? (
                    <>
                      вопрос <RelativeTime iso={p.scheduledAt} />
                    </>
                  ) : p.status === 'asked' ? (
                    <>
                      ответ <RelativeTime iso={p.answerDueAt} />
                    </>
                  ) : (
                    <RelativeTime iso={p.answeredAt ?? p.askedAt ?? p.scheduledAt} />
                  )}
                </TableCell>
                <TableCell>
                  {(p.status === 'scheduled' || p.status === 'asked') && (
                    <Button variant="ghost" size="icon-sm" aria-label="Отменить задачу" onClick={() => cancel(p.id)}>
                      <XIcon />
                    </Button>
                  )}
                </TableCell>
              </TableRow>
            ))
          )}
        </TableBody>
      </Table>
      {data && data.total > 0 && <TablePagination page={page} pageSize={25} total={data.total} onPageChange={setPage} />}
    </div>
  )
}

export function ProvocationsPage() {
  const { data: scenarios, error, mutate } = useProvocationScenarios()
  const [editing, setEditing] = useState<ProvocationScenario | 'new' | null>(null)
  const [planning, setPlanning] = useState<ProvocationScenario | null>(null)
  const [deleting, setDeleting] = useState<ProvocationScenario | null>(null)

  return (
    <>
      <PageHeader
        title="Провокатор и отвечающий"
        description="Один аккаунт задаёт в чате вопрос, второй через несколько минут отвечает рекомендацией. Работает поверх аккаунтов и вступления в чаты, которые уже есть."
        actions={
          <Button onClick={() => setEditing('new')}>
            <PlusIcon data-icon="inline-start" />
            Новый сценарий
          </Button>
        }
      />
      <PageBody>
        {error ? (
          <ErrorState error={error} onRetry={() => mutate()} />
        ) : !scenarios ? (
          <Skeleton className="h-40 w-full" />
        ) : !scenarios.length ? (
          <Section>
            <div className="p-4">
              <EmptyState
                icon={MessagesSquareIcon}
                title="Сценариев пока нет"
                description="Опишите ситуацию и что нужно порекомендовать, выберите аккаунты — и запустите по чатам каталога, отфильтровав их по тегам и регионам."
              />
            </div>
          </Section>
        ) : (
          <Section title="Сценарии">
            <ul className="flex flex-col divide-y">
              {scenarios.map((s) => (
                <ScenarioRow key={s.id} s={s} onEdit={() => setEditing(s)} onPlan={() => setPlanning(s)} onDelete={() => setDeleting(s)} />
              ))}
            </ul>
          </Section>
        )}
        <TaskLog scenarios={scenarios ?? []} />
      </PageBody>

      {editing && <ScenarioDialog key={editing === 'new' ? 'new' : editing.id} scenario={editing === 'new' ? null : editing} open onOpenChange={(o) => !o && setEditing(null)} />}
      {planning && <PlanDialog key={planning.id} scenario={planning} open onOpenChange={(o) => !o && setPlanning(null)} />}
      {deleting && (
        <ConfirmDialog
          open
          onOpenChange={(o) => !o && setDeleting(null)}
          destructive
          title={`Удалить сценарий «${deleting.name}»?`}
          description="Его задачи в очереди тоже удалятся. Уже отправленные сообщения останутся в чатах."
          confirmLabel="Удалить"
          onConfirm={async () => {
            await api.deleteProvocationScenario(deleting.id)
            await revalidate('provocation-scenarios', 'provocations')
            toast.success('Сценарий удалён')
            setDeleting(null)
          }}
        />
      )}
    </>
  )
}
