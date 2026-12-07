'use client'

import { useState } from 'react'
import { FlaskConicalIcon, InboxIcon, PlayIcon } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Spinner } from '@/components/ui/spinner'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { EmptyState, ErrorState } from '@/components/shared/data-states'
import { Section } from '@/components/shared/page-header'
import { RelativeTime } from '@/components/shared/primitives'
import { api } from '@/lib/api/hooks'
import type { FilterDraft, FilterPreview, FilterPreviewSample } from '@/lib/api/insights'
import { comboParts } from '@/lib/filter-engine'
import type { ID } from '@/lib/types'
import { cn } from '@/lib/utils'

const LIMITS = [300, 1000, 2000]
type View = 'passed' | 'gained' | 'lost'

function escapeRegExp(v: string) {
  return v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** Highlights matched keywords; ё/е are treated as equal, like the filter engine does. */
function Highlighted({ text, words }: { text: string; words: string[] }) {
  const needles = [...new Set(words.flatMap(comboParts))]
  if (!needles.length) return <>{text}</>
  const re = new RegExp(`(${needles.map((n) => escapeRegExp(n).replace(/е/g, '[её]')).join('|')})`, 'giu')
  return (
    <>
      {text.split(re).map((part, i) =>
        i % 2 === 1 ? (
          <mark key={i} className="rounded-sm bg-primary/15 px-0.5 text-foreground">
            {part}
          </mark>
        ) : (
          <span key={i}>{part}</span>
        ),
      )}
    </>
  )
}

function SampleList({ items, empty }: { items: FilterPreviewSample[]; empty: string }) {
  if (!items.length) return <p className="px-4 py-6 text-center text-sm text-muted-foreground">{empty}</p>
  return (
    <ul className="flex flex-col divide-y">
      {items.map((s) => (
        <li key={s.messageId} className="flex flex-col gap-1.5 px-4 py-3">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
            <span className="truncate font-medium text-foreground">{s.chatTitle || 'Чат'}</span>
            <RelativeTime iso={s.at} />
            {s.reason && <span className="text-destructive">{s.reason}</span>}
          </div>
          <p className="line-clamp-4 text-sm leading-relaxed text-pretty break-words whitespace-pre-line">
            <Highlighted text={s.text} words={s.matched} />
          </p>
        </li>
      ))}
    </ul>
  )
}

function Stat({ label, value, hint, tone }: { label: string; value: React.ReactNode; hint?: string; tone?: 'up' | 'down' }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <span className="text-xs text-muted-foreground">{label}</span>
      <span className={cn('text-lg font-semibold tabular-nums', tone === 'up' && 'text-success', tone === 'down' && 'text-destructive')}>{value}</span>
      {hint && <span className="text-xs text-muted-foreground">{hint}</span>}
    </div>
  )
}

const pct = (n: number, total: number) => (total ? `${((n / total) * 100).toFixed(n / total < 0.1 ? 1 : 0)}%` : '0%')

export function FilterDryRun({ categoryId, drafts, dirty }: { categoryId: ID; drafts: FilterDraft[]; dirty: boolean }) {
  const [limit, setLimit] = useState(1000)
  const [result, setResult] = useState<FilterPreview | null>(null)
  const [ranWith, setRanWith] = useState('')
  const [error, setError] = useState<unknown>(null)
  const [loading, setLoading] = useState(false)
  const [view, setView] = useState<View>('passed')
  const draftKey = JSON.stringify(drafts)
  const stale = result !== null && ranWith !== `${draftKey}|${limit}`

  async function run() {
    setLoading(true)
    setError(null)
    try {
      const r = await api.previewFilters(categoryId, drafts, limit)
      setResult(r)
      setRanWith(`${draftKey}|${limit}`)
      setView(r.gainedCount || r.lostCount ? (r.gainedCount ? 'gained' : 'lost') : 'passed')
    } catch (e) {
      setError(e)
    } finally {
      setLoading(false)
    }
  }

  const delta = result ? result.draftPassed - result.savedPassed : 0

  return (
    <Section
      title="Пробный прогон"
      description={dirty ? 'Проверяет несохранённые списки на реальных сообщениях категории' : 'Как текущие правила отработали бы на последних сообщениях'}
      actions={
        <div className="flex items-center gap-2">
          <ToggleGroup
            size="sm"
            variant="outline"
            spacing={0}
            value={[String(limit)]}
            onValueChange={(v) => v[0] && setLimit(Number(v[0]))}
            aria-label="Сколько сообщений проверить"
          >
            {LIMITS.map((l) => (
              <ToggleGroupItem key={l} value={String(l)} className="px-2.5 text-xs tabular-nums">
                {l}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
          <Button size="sm" onClick={run} disabled={loading}>
            {loading ? <Spinner data-icon="inline-start" /> : <PlayIcon data-icon="inline-start" />}
            {result ? 'Прогнать заново' : 'Прогнать'}
          </Button>
        </div>
      }
    >
      {error ? (
        <div className="p-4">
          <ErrorState error={error} onRetry={run} title="Прогон не выполнился" />
        </div>
      ) : !result ? (
        <EmptyState
          icon={FlaskConicalIcon}
          title="Узнайте результат до сохранения"
          description={`Последние ${limit} сообщений категории будут проверены по спискам — сохранённым и тем, что вы сейчас редактируете.`}
        />
      ) : result.scanned === 0 ? (
        <EmptyState icon={InboxIcon} title="В категории пока нет сообщений" description="Прогон заработает, когда аккаунты прочитают первые сообщения из чатов." />
      ) : (
        <div className={cn('flex flex-col', stale && 'opacity-60')}>
          {stale && (
            <p role="status" className="border-b bg-warning-soft px-4 py-2 text-xs text-warning">
              Списки изменились после прогона — нажмите «Прогнать заново».
            </p>
          )}
          <div className="grid grid-cols-2 gap-4 border-b p-4 sm:grid-cols-4">
            <Stat
              label="Проверено"
              value={result.scanned}
              hint={result.oldestAt ? `с ${new Date(result.oldestAt).toLocaleDateString('ru-RU', { day: 'numeric', month: 'short' })}` : undefined}
            />
            <Stat label="Пройдёт сейчас" value={result.savedPassed} hint={pct(result.savedPassed, result.scanned)} />
            <Stat label="Пройдёт с изменениями" value={result.draftPassed} hint={pct(result.draftPassed, result.scanned)} />
            <Stat
              label="Разница"
              value={delta === 0 ? '0' : delta > 0 ? `+${delta}` : String(delta)}
              hint={`+${result.gainedCount} / −${result.lostCount}`}
              tone={delta > 0 ? 'up' : delta < 0 ? 'down' : undefined}
            />
          </div>

          {(result.keywordHits.length > 0 || result.stopWordHits.length > 0) && (
            <div className="flex flex-col gap-3 border-b p-4">
              {result.keywordHits.length > 0 && (
                <div className="flex flex-col gap-1.5">
                  <span className="text-xs text-muted-foreground">Чаще всего срабатывают</span>
                  <div className="flex flex-wrap gap-1.5">
                    {result.keywordHits.map((k) => (
                      <Badge key={k.value} variant="secondary" className="gap-1 font-normal">
                        {k.value}
                        <span className="tabular-nums text-muted-foreground">{k.count}</span>
                      </Badge>
                    ))}
                  </div>
                </div>
              )}
              {result.stopWordHits.length > 0 && (
                <div className="flex flex-col gap-1.5">
                  <span className="text-xs text-muted-foreground">Стоп-слова отсекли</span>
                  <div className="flex flex-wrap gap-1.5">
                    {result.stopWordHits.map((k) => (
                      <Badge key={k.value} variant="outline" className="gap-1 border-destructive/30 font-normal text-destructive">
                        {k.value}
                        <span className="tabular-nums">{k.count}</span>
                      </Badge>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          <div className="flex items-center gap-2 border-b px-4 py-2">
            <ToggleGroup size="sm" variant="outline" spacing={0} value={[view]} onValueChange={(v) => v[0] && setView(v[0] as View)} aria-label="Какие сообщения показать">
              <ToggleGroupItem value="passed" className="px-2.5 text-xs">
                Пройдут · {result.draftPassed}
              </ToggleGroupItem>
              <ToggleGroupItem value="gained" className="px-2.5 text-xs">
                Новые · {result.gainedCount}
              </ToggleGroupItem>
              <ToggleGroupItem value="lost" className="px-2.5 text-xs">
                Потеряются · {result.lostCount}
              </ToggleGroupItem>
            </ToggleGroup>
          </div>
          <div className="max-h-[560px] overflow-y-auto">
            {view === 'passed' && <SampleList items={result.passed} empty="С этими списками не пройдёт ни одно сообщение." />}
            {view === 'gained' && <SampleList items={result.gained} empty="Изменения не добавят новых сообщений." />}
            {view === 'lost' && <SampleList items={result.lost} empty="Ни одно сообщение, проходящее сейчас, не потеряется." />}
          </div>
          {result.reasons.length > 0 && view !== 'passed' && (
            <p className="border-t px-4 py-2 text-xs text-muted-foreground text-pretty">
              Не прошли: {result.reasons.map((r) => `${r.reason} — ${r.count}`).join('; ')}
            </p>
          )}
        </div>
      )}
    </Section>
  )
}
