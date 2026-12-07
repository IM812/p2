'use client'

import Link from 'next/link'
import { useState } from 'react'
import { toast } from 'sonner'
import { HeartPulseIcon, ShieldCheckIcon } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { Skeleton } from '@/components/ui/skeleton'
import { Spinner } from '@/components/ui/spinner'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { EmptyState, ErrorState, TableSkeletonRows } from '@/components/shared/data-states'
import { PageBody, PageHeader, Section } from '@/components/shared/page-header'
import { RelativeTime } from '@/components/shared/primitives'
import { StatusBadge } from '@/components/shared/status-badge'
import { api, errorMessage, revalidate, useAccountHealth, useAccountIncidents } from '@/lib/api/hooks'
import type { AccountHealthRow, AccountIncident } from '@/lib/api/insights'
import type { StatusMeta } from '@/lib/labels'
import type { ID } from '@/lib/types'
import { cn } from '@/lib/utils'
import { humanizeError } from "@/lib/error-explain"

function spamMeta(row: AccountHealthRow): StatusMeta {
  if (row.spamCheckQueued) return { label: 'Проверяется…', tone: 'info' }
  if (!row.spam) return { label: 'Не проверялся', tone: 'neutral' }
  if (row.spam.status === 'clean') return { label: 'Без ограничений', tone: 'success' }
  if (row.spam.status === 'limited') return { label: 'Спам-блок', tone: 'danger' }
  return { label: 'Ответ не распознан', tone: 'warning' }
}

const INCIDENT_META: Record<AccountIncident['kind'], StatusMeta> = {
  flood: { label: 'Флуд', tone: 'warning' },
  ban: { label: 'Бан', tone: 'danger' },
  kick: { label: 'Исключён', tone: 'warning' },
  error: { label: 'Ошибка', tone: 'neutral' },
  spam: { label: '@SpamBot', tone: 'info' },
}

/** 0–100: spam block and bans weigh most, floods and kicks wear the account down gradually. */
function healthScore(r: AccountHealthRow) {
  let s = 100
  if (r.spam?.status === 'limited') s -= 45
  if (r.status !== 'active') s -= 25
  s -= Math.min(20, r.floods7d * 4)
  s -= Math.min(15, r.chatLosses7d * 2)
  s -= Math.min(10, r.errors7d)
  return Math.max(0, s)
}

function Score({ value }: { value: number }) {
  const tone = value >= 80 ? 'bg-success' : value >= 50 ? 'bg-warning' : 'bg-destructive'
  return (
    <div className="flex items-center gap-2" title={`Индекс здоровья ${value} из 100`}>
      <div aria-hidden className="h-1.5 w-14 overflow-hidden rounded-full bg-muted">
        <div className={cn('h-full rounded-full', tone)} style={{ width: `${value}%` }} />
      </div>
      <span className="font-mono text-xs tabular-nums">{value}</span>
    </div>
  )
}

function Count({ n, warn = 1 }: { n: number; warn?: number }) {
  return <span className={cn('font-mono tabular-nums', n >= warn ? 'text-warning' : 'text-muted-foreground')}>{n}</span>
}

function IncidentsSheet({ account, onClose }: { account: AccountHealthRow | null; onClose: () => void }) {
  const { data, error, isLoading } = useAccountIncidents(account?.accountId ?? null)
  return (
    <Sheet open={account !== null} onOpenChange={(o) => !o && onClose()}>
      <SheetContent className="flex w-full flex-col gap-0 sm:max-w-lg">
        <SheetHeader className="border-b">
          <SheetTitle>{account?.name}</SheetTitle>
          <SheetDescription>Флуд-ошибки, баны, исключения из чатов и проверки @SpamBot за 30 дней</SheetDescription>
        </SheetHeader>
        <div className="flex-1 overflow-y-auto">
          {account?.spam?.reply && (
            <div className="flex flex-col gap-1 border-b bg-muted/40 px-4 py-3">
              <span className="text-xs text-muted-foreground">
                Последний ответ @SpamBot · <RelativeTime iso={account.spam.checkedAt} />
              </span>
              <p className="text-sm leading-relaxed whitespace-pre-line text-pretty">{account.spam.reply}</p>
            </div>
          )}
          {error ? (
            <div className="p-4">
              <ErrorState error={error} />
            </div>
          ) : isLoading ? (
            <div className="flex flex-col gap-2 p-4">
              {Array.from({ length: 6 }, (_, i) => (
                <Skeleton key={i} className="h-10" />
              ))}
            </div>
          ) : !data?.length ? (
            <EmptyState icon={ShieldCheckIcon} title="Инцидентов нет" description="За 30 дней аккаунт не ловил флуд, баны и исключения." />
          ) : (
            <ol className="flex flex-col divide-y">
              {data.map((e, i) => (
                <li key={`${e.at}-${i}`} className="flex flex-col gap-1 px-4 py-2.5">
                  <div className="flex items-center gap-2 text-xs text-muted-foreground">
                    <StatusBadge meta={INCIDENT_META[e.kind]} />
                    <RelativeTime iso={e.at} />
                  </div>
                  <p className="text-sm text-pretty break-words">{humanizeError(e.summary)}</p>
                </li>
              ))}
            </ol>
          )}
        </div>
        {account && (
          <div className="border-t p-3">
            <Button variant="outline" size="sm" className="w-full" render={<Link href={`/accounts/${account.accountId}`} />} nativeButton={false}>
              Открыть аккаунт
            </Button>
          </div>
        )}
      </SheetContent>
    </Sheet>
  )
}

export function AccountHealth() {
  const { data, error, isLoading, mutate } = useAccountHealth()
  const [open, setOpen] = useState<AccountHealthRow | null>(null)
  const [checking, setChecking] = useState<ID | 'all' | null>(null)
  const rows = [...(data?.accounts ?? [])].sort((a, b) => healthScore(a) - healthScore(b))
  const limited = rows.filter((r) => r.spam?.status === 'limited').length
  const floods = rows.reduce((s, r) => s + r.floods7d, 0)
  const checkable = rows.filter((r) => r.status === 'active' && !r.spamCheckQueued).map((r) => r.accountId)

  async function check(ids: ID[], key: ID | 'all') {
    setChecking(key)
    try {
      const { queued } = await api.checkSpamBot(ids)
      toast.success(queued === 1 ? 'Проверка запущена — ответ придёт через несколько секунд' : `Проверка запущена для ${queued} аккаунтов`)
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      setChecking(null)
      // Statuses may have changed since the last poll (e.g. a session expired), so the table must not stay stale either way.
      await revalidate('account-health')
    }
  }

  return (
    <>
      <PageHeader
        title="Здоровье аккаунтов"
        description="Спам-блок по данным @SpamBot (проверяется автоматически раз в сутки), флуд-ошибки, баны и исключения из чатов за 7 дней."
        crumbs={[{ label: 'Универсальные аккаунты', href: '/accounts' }, { label: 'Здоровье' }]}
        actions={
          <Button size="sm" onClick={() => check(checkable, 'all')} disabled={!checkable.length || checking !== null}>
            {checking === 'all' ? <Spinner data-icon="inline-start" /> : <ShieldCheckIcon data-icon="inline-start" />}
            Проверить все через @SpamBot
          </Button>
        }
      />
      <PageBody>
        {data && (
          <div className="flex flex-wrap gap-2">
            <Badge variant={limited ? 'destructive' : 'secondary'}>Спам-блок: {limited}</Badge>
            <Badge variant="secondary">Флуд-ошибок за 7 дн.: {floods}</Badge>
            <Badge variant="secondary">Не проверены: {rows.filter((r) => !r.spam).length}</Badge>
          </div>
        )}
        <Section>
          {error ? (
            <div className="p-4">
              <ErrorState error={error} onRetry={() => mutate()} />
            </div>
          ) : !isLoading && rows.length === 0 ? (
            <EmptyState icon={HeartPulseIcon} title="Аккаунтов нет" description="Добавьте аккаунт в разделе «Универсальные аккаунты»." />
          ) : (
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Аккаунт</TableHead>
                    <TableHead>Индекс</TableHead>
                    <TableHead>@SpamBot</TableHead>
                    <TableHead className="text-right">Флуд</TableHead>
                    <TableHead className="text-right">Исключён</TableHead>
                    <TableHead className="hidden text-right md:table-cell">Ошибок</TableHead>
                    <TableHead className="hidden lg:table-cell">Последний инцидент</TableHead>
                    <TableHead className="w-28">
                      <span className="sr-only">Действия</span>
                    </TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {isLoading && !data ? (
                    <TableSkeletonRows cols={8} rows={5} />
                  ) : (
                    rows.map((r) => (
                      <TableRow key={r.accountId} className="cursor-pointer" onClick={() => setOpen(r)}>
                        <TableCell className="max-w-56">
                          <div className="flex min-w-0 flex-col">
                            <span className="truncate font-medium">{r.name}</span>
                            {r.status !== 'active' && <span className="truncate text-xs text-destructive">{r.lastError ? humanizeError(r.lastError) : `Статус: ${r.status}`}</span>}
                          </div>
                        </TableCell>
                        <TableCell>
                          <Score value={healthScore(r)} />
                        </TableCell>
                        <TableCell>
                          <div className="flex flex-col gap-0.5">
                            <StatusBadge meta={spamMeta(r)} />
                            {r.spam?.limitedUntil && (
                              <span className="text-xs text-muted-foreground">
                                до {new Date(r.spam.limitedUntil).toLocaleDateString('ru-RU', { day: 'numeric', month: 'short', year: 'numeric' })}
                              </span>
                            )}
                            {r.spam && !r.spamCheckQueued && (
                              <span className="text-xs text-muted-foreground">
                                <RelativeTime iso={r.spam.checkedAt} />
                              </span>
                            )}
                          </div>
                        </TableCell>
                        <TableCell className="text-right">
                          <Count n={r.floods7d} />
                        </TableCell>
                        <TableCell className="text-right">
                          <Count n={r.chatLosses7d} warn={3} />
                        </TableCell>
                        <TableCell className="hidden text-right md:table-cell">
                          <Count n={r.errors7d} warn={5} />
                        </TableCell>
                        <TableCell className="hidden text-xs text-muted-foreground lg:table-cell">
                          {r.lastIncidentAt ? <RelativeTime iso={r.lastIncidentAt} /> : '—'}
                        </TableCell>
                        <TableCell className="text-right">
                          <Button
                            size="sm"
                            variant="ghost"
                            disabled={r.status !== 'active' || r.spamCheckQueued || checking !== null}
                            onClick={(e) => {
                              e.stopPropagation()
                              check([r.accountId], r.accountId)
                            }}
                          >
                            {checking === r.accountId && <Spinner data-icon="inline-start" />}
                            Проверить
                          </Button>
                        </TableCell>
                      </TableRow>
                    ))
                  )}
                </TableBody>
              </Table>
            </div>
          )}
        </Section>
      </PageBody>
      <IncidentsSheet account={open} onClose={() => setOpen(null)} />
    </>
  )
}
