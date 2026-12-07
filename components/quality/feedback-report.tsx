'use client'

import { useState } from 'react'
import Link from 'next/link'
import { BanIcon, PlayIcon, ThumbsDownIcon } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Spinner } from '@/components/ui/spinner'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { DaysToggle } from '@/components/shared/days-toggle'
import { EmptyState, ErrorState, TableSkeletonRows } from '@/components/shared/data-states'
import { PageBody, PageHeader, Section } from '@/components/shared/page-header'
import { StatusBadge } from '@/components/shared/status-badge'
import { api, errorMessage, revalidate, useFeedbackReport } from '@/lib/api/hooks'
import type { FeedbackRow } from '@/lib/api/service'
import type { ChatStatus } from '@/lib/types'
import { formatNumber, formatPercent } from '@/lib/format'

/** A chat is flagged as a junk source once operators rejected at least half of a meaningful sample. */
const isJunk = (r: FeedbackRow) => r.down >= 3 && r.down / r.rated >= 0.5

function ShareBar({ up, down }: { up: number; down: number }) {
  const total = up + down
  if (total === 0) return <span className="text-xs text-muted-foreground">—</span>
  return (
    <div className="flex items-center gap-2">
      <div className="flex h-1.5 w-20 overflow-hidden rounded-full bg-muted" aria-hidden>
        <div className="bg-success" style={{ width: `${(up / total) * 100}%` }} />
        <div className="bg-destructive" style={{ width: `${(down / total) * 100}%` }} />
      </div>
      <span className="text-xs tabular">{formatPercent(down, total)}</span>
    </div>
  )
}

function ChatSwitch({ chatId, title, status }: { chatId: string; title: string; status: ChatStatus | null }) {
  const [busy, setBusy] = useState(false)

  async function setStatus(next: 'active' | 'stopped', quiet = false) {
    setBusy(true)
    try {
      await api.bulkUpdateChats([chatId], { status: next })
      await revalidate('feedback-report', 'chats', 'chat', 'categories', 'category')
      if (quiet) return
      if (next === 'stopped') {
        toast.success(`«${title}» отключён`, {
          description: 'Сообщения из чата больше не обрабатываются.',
          action: { label: 'Вернуть', onClick: () => void setStatus('active', true) },
        })
      } else {
        toast.success(`«${title}» снова в мониторинге`)
      }
    } catch (err) {
      toast.error(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  if (status === 'stopped') {
    return (
      <Button variant="ghost" size="xs" onClick={() => setStatus('active')} disabled={busy}>
        {busy ? <Spinner data-icon="inline-start" /> : <PlayIcon data-icon="inline-start" />}
        Включить
      </Button>
    )
  }
  if (status !== 'active') return null
  return (
    <Button variant="outline" size="xs" onClick={() => setStatus('stopped')} disabled={busy} aria-label={`Отключить чат ${title}`}>
      {busy ? <Spinner data-icon="inline-start" /> : <BanIcon data-icon="inline-start" />}
      Отключить
    </Button>
  )
}

function Stat({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5 px-4 py-3">
      <span className="text-xs text-muted-foreground">{label}</span>
      <span className="text-xl font-semibold tabular">{value}</span>
      {sub && <span className="text-xs text-muted-foreground">{sub}</span>}
    </div>
  )
}

export function FeedbackReport() {
  const [days, setDays] = useState(30)
  const { data, error, isLoading, mutate } = useFeedbackReport(days)
  const t = data?.totals

  return (
    <>
      <PageHeader
        title="Качество заявок"
        description="Как операторы оценивают заявки реакциями 👍/👎 под постами бота: какая доля проверена и откуда приходит мусор."
        actions={<DaysToggle value={days} onChange={setDays} />}
      />
      <PageBody>
        {error && <ErrorState error={error} onRetry={() => mutate()} />}

        <section aria-label="Итоги" className="grid grid-cols-2 divide-x divide-y overflow-hidden rounded-xl border bg-card shadow-xs md:grid-cols-4 md:divide-y-0">
          <Stat label="Заявок за период" value={t ? formatNumber(t.applications) : '—'} />
          <Stat label="Оценено" value={t ? formatNumber(t.rated) : '—'} sub={t ? `${formatPercent(t.rated, t.applications)} от заявок` : undefined} />
          <Stat label="Отмечено 👎" value={t ? formatNumber(t.down) : '—'} sub={t ? `${formatPercent(t.down, t.rated)} оценённых` : undefined} />
          <Stat label="Оператор не согласен с AI" value={t ? formatNumber(t.disagreed) : '—'} sub="Попадают в промпт как примеры" />
        </section>

        {data && data.totals.rated === 0 && (
          <Section>
            <EmptyState
              icon={ThumbsDownIcon}
              title="Реакций пока нет"
              description="Операторы ставят 👍 или 👎 под постами бота в группе. Бот видит реакции, только если он администратор группы."
            />
          </Section>
        )}

        <div className="grid gap-4 xl:grid-cols-2">
          <Section title="По категориям" description="Доля 👎 среди оценённых заявок">
            <Table className="text-[13px]">
              <TableHeader>
                <TableRow className="hover:bg-transparent">
                  <TableHead className="pl-4">Категория</TableHead>
                  <TableHead className="text-right">Заявки</TableHead>
                  <TableHead className="text-right">Оценено</TableHead>
                  <TableHead className="pr-4">Доля 👎</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {isLoading && !data && <TableSkeletonRows cols={4} rows={4} />}
                {data?.categories.length === 0 && (
                  <TableRow className="hover:bg-transparent">
                    <TableCell colSpan={4} className="py-6 text-center text-muted-foreground">За период нет заявок</TableCell>
                  </TableRow>
                )}
                {data?.categories.map((c) => (
                  <TableRow key={c.categoryId}>
                    <TableCell className="max-w-56 pl-4">
                      <Link href={`/categories/${c.categoryId}?tab=diagnostics`} className="truncate font-medium hover:underline">
                        {c.name}
                      </Link>
                    </TableCell>
                    <TableCell className="text-right tabular">{formatNumber(c.applications)}</TableCell>
                    <TableCell className="text-right tabular">
                      {formatNumber(c.rated)}
                      <span className="text-xs text-muted-foreground"> · {formatPercent(c.rated, c.applications)}</span>
                    </TableCell>
                    <TableCell className="pr-4">
                      <ShareBar up={c.up} down={c.down} />
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </Section>

          <Section title="По чатам-источникам" description="Сверху — чаты, откуда операторы чаще всего отклоняют заявки">
            <Table className="text-[13px]">
              <TableHeader>
                <TableRow className="hover:bg-transparent">
                  <TableHead className="pl-4">Чат</TableHead>
                  <TableHead className="text-right">👍</TableHead>
                  <TableHead className="text-right">👎</TableHead>
                  <TableHead className="pr-4">Доля 👎</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {isLoading && !data && <TableSkeletonRows cols={4} rows={6} />}
                {data?.chats.length === 0 && (
                  <TableRow className="hover:bg-transparent">
                    <TableCell colSpan={4} className="py-6 text-center text-muted-foreground">Нет оценённых заявок</TableCell>
                  </TableRow>
                )}
                {data?.chats.map((c, i) => (
                  <TableRow key={c.chatId ?? `t-${i}`}>
                    <TableCell className="max-w-64 pl-4">
                      <div className="flex min-w-0 items-center gap-2">
                        {c.chatId ? (
                          <Link href={`/chats?open=${c.chatId}`} className="truncate font-medium hover:underline">{c.title}</Link>
                        ) : (
                          <span className="truncate font-medium">{c.title}</span>
                        )}
                        {c.status === 'stopped' ? (
                          <StatusBadge meta={{ label: 'Отключён', tone: 'neutral' }} />
                        ) : (
                          isJunk(c) && <StatusBadge meta={{ label: 'Мусор', tone: 'danger' }} />
                        )}
                        {c.chatId && (isJunk(c) || c.status === 'stopped') && (
                          <span className="ml-auto shrink-0">
                            <ChatSwitch chatId={c.chatId} title={c.title} status={c.status} />
                          </span>
                        )}
                      </div>
                    </TableCell>
                    <TableCell className="text-right tabular">{formatNumber(c.up)}</TableCell>
                    <TableCell className="text-right tabular">{formatNumber(c.down)}</TableCell>
                    <TableCell className="pr-4">
                      <ShareBar up={c.up} down={c.down} />
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </Section>
        </div>
        <p className="text-xs text-muted-foreground">
          «Мусор» — от 3 отклонений и не меньше половины оценок 👎. Такой чат можно отключить прямо здесь — кнопкой в строке — или усилить для него стоп-слова.
        </p>
      </PageBody>
    </>
  )
}
