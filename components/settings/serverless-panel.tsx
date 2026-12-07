'use client'

import { CheckCircle2Icon, CircleAlertIcon, CopyIcon } from 'lucide-react'
import useSWR from 'swr'
import { toast } from 'sonner'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Section } from '@/components/shared/page-header'

type CronInfo = {
  secretConfigured: boolean
  url: string | null
  vpsOnline: boolean
  lastCycleAt: string | null
  lastCronAt: string | null
  queuePending: number
  queueOldestAt: string | null
}

async function loadCronInfo(): Promise<CronInfo> {
  const res = await fetch('/api/cron/info', { cache: 'no-store' })
  if (!res.ok) throw new Error('Не удалось загрузить данные автозапуска')
  return res.json()
}

function ago(iso: string | null) {
  if (!iso) return null
  const sec = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000))
  if (sec < 90) return `${sec} с назад`
  if (sec < 5400) return `${Math.round(sec / 60)} мин назад`
  return `${Math.round(sec / 3600)} ч назад`
}

export function ServerlessPanel() {
  const { data } = useSWR('cron-info', loadCronInfo, { refreshInterval: 15_000 })
  if (!data) return null

  const lastCycle = ago(data.lastCycleAt)
  const lastCron = ago(data.lastCronAt)
  const isFresh = (iso: string | null) => !!iso && Date.now() - new Date(iso).getTime() < 3 * 60_000
  const cronRunning = isFresh(data.lastCronAt)
  const running = data.vpsOnline || cronRunning
  const panelOnly = !running && isFresh(data.lastCycleAt)
  const backlog = data.queuePending >= 200

  async function copy() {
    if (!data?.url) return
    await navigator.clipboard.writeText(data.url)
    toast.success('Ссылка скопирована')
  }

  return (
    <Section
      title="Работа без VPS"
      description="Пока нет сервера, обработку запускает внешний планировщик: он раз в минуту открывает ссылку ниже."
      actions={
        <Badge variant="secondary" className={running ? 'text-success' : 'text-warning'}>
          {running ? <CheckCircle2Icon data-icon="inline-start" /> : <CircleAlertIcon data-icon="inline-start" />}
          {data.vpsOnline ? 'Работает VPS' : running ? 'Автозапуск работает' : panelOnly ? 'Только при открытой панели' : 'Автозапуск не настроен'}
        </Badge>
      }
    >
      <div className="flex flex-col gap-4 p-4">
        {(panelOnly || backlog) && (
          <div role="status" className="flex flex-col gap-1 rounded-md border border-warning/40 bg-warning/10 p-3 text-sm">
            {panelOnly && (
              <p className="font-medium text-foreground">
                Планировщик не вызывает ссылку{lastCron ? ` (последний раз ${lastCron})` : ''}. Сейчас циклы идут только из этой вкладки — закроете её, и обработка остановится.
              </p>
            )}
            {backlog && (
              <p className="text-muted-foreground">
                В очереди {data.queuePending.toLocaleString('ru-RU')} сообщений
                {data.queueOldestAt ? `, самое старое ждёт ${ago(data.queueOldestAt)}` : ''}. Свежие и отмеченные 👍 обрабатываются первыми.
              </p>
            )}
          </div>
        )}
        {!data.secretConfigured ? (
          <p className="text-sm text-muted-foreground">
            Добавьте переменную окружения <code className="font-mono">CRON_SECRET</code> в проекте, затем обновите страницу — здесь появится ссылка.
          </p>
        ) : (
          <>
            <div className="flex flex-col gap-2">
              <span className="text-sm font-medium">Ссылка для планировщика</span>
              <div className="flex gap-2">
                <Input readOnly value={data.url ?? ''} className="font-mono text-xs" aria-label="Ссылка для планировщика" onFocus={(e) => e.currentTarget.select()} />
                <Button type="button" variant="outline" onClick={copy}>
                  <CopyIcon data-icon="inline-start" />
                  Копировать
                </Button>
              </div>
              <p className="text-sm text-muted-foreground">
                {lastCycle ? `Последний цикл: ${lastCycle}.` : 'Циклов ещё не было.'} Ссылку никому не показывайте — она запускает обработку.
              </p>
            </div>
            <ol className="flex list-decimal flex-col gap-1 pl-5 text-sm text-muted-foreground">
              <li>Зайдите на cron-job.org (бесплатно) и создайте задачу.</li>
              <li>Вставьте ссылку выше в поле URL, расписание — каждую минуту.</li>
              <li>Сохраните. Через минуту плашка вверху станет зелёной, панель открывать не нужно.</li>
            </ol>
          </>
        )}
      </div>
    </Section>
  )
}
