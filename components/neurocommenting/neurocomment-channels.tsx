'use client'

import { useState } from 'react'
import { AlertTriangleIcon, MegaphoneIcon, PauseCircleIcon, PlayIcon, PlusIcon, Trash2Icon } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Field, FieldDescription, FieldError, FieldLabel } from '@/components/ui/field'
import { Skeleton } from '@/components/ui/skeleton'
import { Spinner } from '@/components/ui/spinner'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import { ConfirmDialog } from '@/components/shared/confirm-dialog'
import { EmptyState } from '@/components/shared/data-states'
import { Section } from '@/components/shared/page-header'
import { RelativeTime } from '@/components/shared/primitives'
import { api, errorMessage, revalidate } from '@/lib/api/hooks'
import type { NeurocommentChannelView } from '@/lib/neurocomment'
import { useCampaign } from './campaign-context'

export function NeurocommentChannels({ channels }: { channels: NeurocommentChannelView[] | undefined }) {
  const [adding, setAdding] = useState(false)
  const [removing, setRemoving] = useState<NeurocommentChannelView | null>(null)
  const [resuming, setResuming] = useState<string | null>(null)
  const active = channels?.filter((c) => !c.pausedAt) ?? []
  const paused = channels?.filter((c) => c.pausedAt) ?? []

  async function resume(c: NeurocommentChannelView) {
    setResuming(c.id)
    try {
      await api.updateNeurocommentChannel(c.id, { resume: true })
      await revalidate('neurocomment')
      toast.success('Канал снова комментируется — с новых постов')
    } catch (err) {
      toast.error(errorMessage(err))
    } finally {
      setResuming(null)
    }
  }

  async function setEnabled(c: NeurocommentChannelView, enabled: boolean) {
    try {
      await api.updateNeurocommentChannel(c.id, { enabled })
      await revalidate('neurocomment')
    } catch (err) {
      toast.error(errorMessage(err))
    }
  }

  return (
    <Section
      title={
        <span className="flex items-center gap-2">
          <MegaphoneIcon aria-hidden className="size-4 text-muted-foreground" />
          Каналы
        </span>
      }
      description="Под новыми постами этих каналов пишутся комментарии"
      actions={
        <Button size="sm" variant="outline" onClick={() => setAdding(true)}>
          <PlusIcon data-icon="inline-start" />
          Добавить
        </Button>
      }
    >
      {!channels ? (
        <div className="flex flex-col gap-2 p-4">
          <Skeleton className="h-12 w-full" />
          <Skeleton className="h-12 w-full" />
        </div>
      ) : channels.length === 0 ? (
        <EmptyState
          icon={MegaphoneIcon}
          title="Каналов пока нет"
          description="Добавьте каналы с открытыми комментариями — аккаунты начнут комментировать посты, вышедшие после добавления."
          action={
            <Button size="sm" onClick={() => setAdding(true)}>
              <PlusIcon data-icon="inline-start" />
              Добавить каналы
            </Button>
          }
        />
      ) : (
        <>
          {active.length > 0 && (
            <ul className="flex flex-col divide-y">
              {active.map((c) => (
                <li key={c.id} className="flex items-start gap-3 px-4 py-3">
                  <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <ChannelLink c={c} />
                    <p className="flex flex-wrap gap-x-2 text-xs text-muted-foreground">
                      <span className="tabular-nums">
                        {c.sentToday} сегодня · {c.sentTotal} всего
                      </span>
                      <span>
                        {c.owner
                          ? `пишет: ${c.owner.name}${c.owner.username ? ` (@${c.owner.username})` : ''}`
                          : c.checkedAt
                            ? 'аккаунт ещё не назначен'
                            : 'ждёт первой проверки — аккаунт вступит в канал в течение пары минут'}
                      </span>
                      {c.checkedAt && (
                        <span>
                          проверен <RelativeTime iso={c.checkedAt} />
                        </span>
                      )}
                    </p>
                    <RiskLine c={c} />
                    {c.lastError && <p className="text-xs text-destructive text-pretty">{c.lastError}</p>}
                  </div>
                  <Switch checked={c.enabled} onCheckedChange={(v) => setEnabled(c, v)} aria-label={`Комментировать ${c.title || c.link}`} />
                  <Button size="icon-xs" variant="ghost" onClick={() => setRemoving(c)} aria-label={`Удалить ${c.title || c.link}`}>
                    <Trash2Icon />
                  </Button>
                </li>
              ))}
            </ul>
          )}

          {paused.length > 0 && (
            <section aria-labelledby="nc-paused-title" className="flex flex-col border-t">
              <header className="flex items-center gap-2 bg-muted/50 px-4 py-2">
                <PauseCircleIcon aria-hidden className="size-4 text-muted-foreground" />
                <h3 id="nc-paused-title" className="text-sm font-medium">
                  На паузе
                </h3>
                <span className="text-xs tabular-nums text-muted-foreground">{paused.length}</span>
              </header>
              <ul className="flex flex-col divide-y">
                {paused.map((c) => (
                  <li key={c.id} className="flex items-start gap-3 px-4 py-3">
                    <div className="flex min-w-0 flex-1 flex-col gap-1">
                      <ChannelLink c={c} />
                      <p className="text-xs text-pretty">
                        <span className="font-medium">Причина:</span> {c.pauseReason ?? 'не указана'}
                      </p>
                      <p className="flex flex-wrap gap-x-2 text-xs text-muted-foreground">
                        {c.pausedAt && (
                          <span>
                            на паузе с <RelativeTime iso={c.pausedAt} />
                          </span>
                        )}
                        {c.bannedAccounts > 0 && <span>забанено аккаунтов: {c.bannedAccounts}</span>}
                        {c.deletedRecent > 0 && <span>удалено комментариев за 7 дней: {c.deletedRecent}</span>}
                      </p>
                    </div>
                    <Button size="sm" variant="outline" onClick={() => resume(c)} disabled={resuming === c.id}>
                      {resuming === c.id ? <Spinner data-icon="inline-start" /> : <PlayIcon data-icon="inline-start" />}
                      Возобновить
                    </Button>
                    <Button size="icon-xs" variant="ghost" onClick={() => setRemoving(c)} aria-label={`Удалить ${c.title || c.link}`}>
                      <Trash2Icon />
                    </Button>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </>
      )}

      <AddChannelsDialog open={adding} onOpenChange={setAdding} />
      <ConfirmDialog
        open={!!removing}
        onOpenChange={(o) => !o && setRemoving(null)}
        title="Удалить канал?"
        description="Запланированные комментарии к его постам отменятся, история комментариев удалится. Аккаунты останутся подписаны на канал."
        confirmLabel="Удалить"
        destructive
        onConfirm={async () => {
          await api.deleteNeurocommentChannel(removing!.id)
          await revalidate('neurocomment', 'neurocomments')
          setRemoving(null)
        }}
      />
    </Section>
  )
}

function ChannelLink({ c }: { c: NeurocommentChannelView }) {
  return (
    <a href={c.link} target="_blank" rel="noreferrer" className="truncate text-sm font-medium hover:underline underline-offset-2">
      {c.title || (c.username ? `@${c.username}` : c.link.replace('https://', ''))}
    </a>
  )
}

/** Early warning on a still-active channel: something was deleted or someone got banned, but below the pause threshold. */
function RiskLine({ c }: { c: NeurocommentChannelView }) {
  if (!c.deletedRecent && !c.bannedAccounts) return null
  return (
    <p className="flex items-center gap-1 text-xs text-destructive">
      <AlertTriangleIcon aria-hidden className="size-3.5 shrink-0" />
      {[c.deletedRecent ? `удалено комментариев за 7 дней: ${c.deletedRecent}` : '', c.bannedAccounts ? `исключено аккаунтов: ${c.bannedAccounts}` : '']
        .filter(Boolean)
        .join(' · ')}
    </p>
  )
}

function AddChannelsDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const [text, setText] = useState('')
  const [error, setError] = useState('')
  const [pending, setPending] = useState(false)
  const { id: campaignId } = useCampaign()

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    setPending(true)
    setError('')
    try {
      const r = await api.addNeurocommentChannels(campaignId, text.split(/[\s,]+/).filter(Boolean))
      await revalidate('neurocomment', 'neurocomment-campaigns')
      if (r.invalid.length) {
        setText(r.invalid.map((i) => i.link).join('\n'))
        setError(`Не распознаны: ${r.invalid.map((i) => i.link).join(', ')}. ${r.invalid[0].error}`)
        if (r.added) toast.success(`Добавлено каналов: ${r.added}`)
        return
      }
      toast.success(r.added ? `Добавлено каналов: ${r.added}` : 'Эти каналы уже добавлены')
      setText('')
      onOpenChange(false)
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setPending(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <form onSubmit={submit} className="flex flex-col gap-4">
          <DialogHeader>
            <DialogTitle>Добавить каналы</DialogTitle>
            <DialogDescription>Комментарии пишутся только к постам, вышедшим после добавления. В канале должны быть включены комментарии.</DialogDescription>
          </DialogHeader>
          <Field data-invalid={!!error || undefined}>
            <FieldLabel htmlFor="nc-links">Ссылки на каналы</FieldLabel>
            <Textarea
              id="nc-links"
              rows={6}
              value={text}
              onChange={(e) => setText(e.target.value)}
              placeholder={'@durov\nhttps://t.me/telegram\nhttps://t.me/+AbCdEf123'}
              className="font-mono text-sm"
              aria-invalid={!!error || undefined}
            />
            {error ? <FieldError>{error}</FieldError> : <FieldDescription>По одной на строку: @username, t.me/username или пригласительная ссылка.</FieldDescription>}
          </Field>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)} disabled={pending}>
              Отмена
            </Button>
            <Button type="submit" disabled={pending || !text.trim()}>
              {pending && <Spinner data-icon="inline-start" />}
              Добавить
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
