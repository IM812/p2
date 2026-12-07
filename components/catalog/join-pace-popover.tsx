'use client'

import { useState } from 'react'
import { SlidersHorizontalIcon } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Field, FieldContent, FieldDescription, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Popover, PopoverContent, PopoverDescription, PopoverHeader, PopoverTitle, PopoverTrigger } from '@/components/ui/popover'
import { Spinner } from '@/components/ui/spinner'
import { Switch } from '@/components/ui/switch'
import { api, errorMessage, revalidate } from '@/lib/api/hooks'
import type { JoinQueueView } from '@/lib/api/service'

const JOIN_PRESETS = [3, 5, 10, 15]
const CHECK_PRESETS = [{ label: '30 мин', minutes: 30 }, { label: '2 ч', minutes: 120 }, { label: '6 ч', minutes: 360 }, { label: '10 ч', minutes: 600 }]

/** Pace of joins and membership checks, edited right where the queue is visible. */
export function JoinPacePopover({ queue }: { queue: JoinQueueView }) {
  const [open, setOpen] = useState(false)
  const [joinMinutes, setJoinMinutes] = useState(String(queue.joinIntervalSeconds / 60))
  const [checkMinutes, setCheckMinutes] = useState(String(queue.chatSyncIntervalMinutes))
  const [rejoin, setRejoin] = useState(queue.autoRejoinKicked)
  const [saving, setSaving] = useState(false)

  function reset() {
    setJoinMinutes(String(queue.joinIntervalSeconds / 60))
    setCheckMinutes(String(queue.chatSyncIntervalMinutes))
    setRejoin(queue.autoRejoinKicked)
  }

  async function save(e: React.FormEvent) {
    e.preventDefault()
    const joinSeconds = Math.round(Number(joinMinutes.replace(',', '.')) * 60)
    const check = Math.round(Number(checkMinutes))
    if (!(joinSeconds >= 30 && joinSeconds <= 3600)) return toast.error('Пауза между вступлениями: от 0,5 до 60 минут')
    if (!(check >= 5 && check <= 1440)) return toast.error('Проверка: от 5 минут до 24 часов')
    setSaving(true)
    try {
      await api.updateSettings({ joinIntervalSeconds: joinSeconds, chatSyncIntervalMinutes: check, autoRejoinKicked: rejoin })
      await revalidate('catalog', 'settings')
      toast.success('Темп вступлений сохранён')
      setOpen(false)
    } catch (err) {
      toast.error(errorMessage(err))
    } finally {
      setSaving(false)
    }
  }

  return (
    <Popover
      open={open}
      onOpenChange={(o) => {
        if (o) reset()
        setOpen(o)
      }}
    >
      <PopoverTrigger render={<Button variant="outline" size="sm" />}>
        <SlidersHorizontalIcon data-icon="inline-start" />
        Темп
      </PopoverTrigger>
      <PopoverContent align="end" className="w-80">
        <PopoverHeader>
          <PopoverTitle>Темп вступлений</PopoverTitle>
          <PopoverDescription>Общий для всех аккаунтов. Каждый аккаунт вступает строго по одному чату за раз.</PopoverDescription>
        </PopoverHeader>
        <form onSubmit={save} className="flex flex-col gap-4">
          <FieldGroup className="gap-4">
            <Field>
              <FieldLabel htmlFor="pace-join">Одно вступление раз в, мин</FieldLabel>
              <Input id="pace-join" inputMode="decimal" value={joinMinutes} onChange={(e) => setJoinMinutes(e.target.value)} className="tabular" />
              <div className="flex flex-wrap gap-1">
                {JOIN_PRESETS.map((m) => (
                  <Button key={m} type="button" size="xs" variant={Number(joinMinutes) === m ? 'secondary' : 'ghost'} onClick={() => setJoinMinutes(String(m))}>
                    {m} мин
                  </Button>
                ))}
              </div>
              <FieldDescription>5 минут — проверенный безопасный темп без ограничений Telegram.</FieldDescription>
            </Field>
            <Field>
              <FieldLabel htmlFor="pace-check">Проверять реальные чаты каждые, мин</FieldLabel>
              <Input id="pace-check" inputMode="numeric" value={checkMinutes} onChange={(e) => setCheckMinutes(e.target.value)} className="tabular" />
              <div className="flex flex-wrap gap-1">
                {CHECK_PRESETS.map((p) => (
                  <Button key={p.minutes} type="button" size="xs" variant={Number(checkMinutes) === p.minutes ? 'secondary' : 'ghost'} onClick={() => setCheckMinutes(String(p.minutes))}>
                    {p.label}
                  </Button>
                ))}
              </div>
              <FieldDescription>Telegram не всегда честно отвечает на вступление — сверка сравнивает реальный список чатов аккаунта с тем, что ему назначено.</FieldDescription>
            </Field>
            <Field orientation="horizontal">
              <FieldContent>
                <FieldLabel htmlFor="pace-rejoin">Возвращаться после исключения</FieldLabel>
                <FieldDescription>Исключённые чаты снова встают в очередь.</FieldDescription>
              </FieldContent>
              <Switch id="pace-rejoin" checked={rejoin} onCheckedChange={setRejoin} />
            </Field>
          </FieldGroup>
          <Button type="submit" size="sm" disabled={saving}>
            {saving && <Spinner data-icon="inline-start" />}
            Сохранить
          </Button>
        </form>
      </PopoverContent>
    </Popover>
  )
}
