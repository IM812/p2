import { RelativeTime } from '@/components/shared/primitives'
import { StatusChecklist, type CheckItem } from '@/components/shared/status-checklist'
import type { AccountView } from '@/lib/api/service'
import type { NeurocommentChannelView, NeurocommentView } from '@/lib/neurocomment'

const channelName = (c: NeurocommentChannelView) => c.title || (c.username ? `@${c.username}` : c.link.replace('https://', ''))

/** One screen answer to "why is nothing posted": project, accounts, every channel with its reason, and the comment pipeline. */
export function CampaignStatus({ data, accounts }: { data: NeurocommentView; accounts: AccountView[] | undefined }) {
  const { settings, channels, stats } = data
  const selected = new Set(data.accountIds)
  const activeAccounts = accounts?.filter((a) => selected.has(a.id) && a.status === 'active') ?? []
  const brokenAccounts = accounts?.filter((a) => selected.has(a.id) && a.status !== 'active') ?? []

  const paused = channels.filter((c) => c.pausedAt)
  const off = channels.filter((c) => !c.pausedAt && !c.enabled)
  const live = channels.filter((c) => !c.pausedAt && c.enabled)
  const working = live.filter((c) => c.joinedAccounts > 0)
  const joining = live.filter((c) => c.joinedAccounts === 0)

  const items: CheckItem[] = [
    settings.enabled
      ? { state: 'ok', title: 'Проект включён', detail: settings.mode === 'auto' ? 'Комментарии публикуются автоматически' : 'Режим модерации: каждый комментарий ждёт вашего подтверждения' }
      : { state: 'bad', title: 'Проект выключен', detail: 'Новые посты не обрабатываются — включите переключатель «Обработка» выше' },

    data.accountIds.length === 0
      ? { state: 'bad', title: 'Аккаунты не выбраны', detail: 'Выберите аккаунты на вкладке «Аккаунты и каналы»' }
      : activeAccounts.length === 0
        ? { state: 'bad', title: 'Нет активных аккаунтов', detail: `Выбрано ${data.accountIds.length}, но ни один не подключён`, lines: brokenAccounts.map((a) => `${a.displayName}: ${a.lastError ?? a.status}`) }
        : {
            state: brokenAccounts.length ? 'warn' : 'ok',
            title: `Аккаунтов в работе: ${activeAccounts.length} из ${data.accountIds.length}`,
            detail: `Лимит ${settings.dailyLimitPerAccount} комментариев в сутки на аккаунт`,
            lines: brokenAccounts.map((a) => `${a.displayName} не активен: ${a.lastError ?? a.status}`),
          },

    channels.length === 0
      ? { state: 'bad', title: 'Каналов нет', detail: 'Добавьте каналы с открытыми комментариями' }
      : {
          state: working.length > 0 ? (paused.length ? 'warn' : 'ok') : 'bad',
          title: `Каналов работает: ${working.length} из ${channels.length}`,
          detail: [
            joining.length ? `ждут вступления аккаунта: ${joining.length}` : '',
            paused.length ? `на паузе: ${paused.length}` : '',
            off.length ? `выключены: ${off.length}` : '',
          ]
            .filter(Boolean)
            .join(' · ') || 'Все каналы подключены',
          lines: [
            ...paused.map((c) => (
              <span key={c.id}>
                <span className="font-medium text-foreground">{channelName(c)}</span> — пауза: {c.pauseReason ?? 'причина не указана'}
              </span>
            )),
            ...joining.map((c) => (
              <span key={c.id}>
                <span className="font-medium text-foreground">{channelName(c)}</span> —{' '}
                {c.lastError ?? (c.checkedAt ? 'аккаунты ещё не вступили' : 'ждёт первой проверки, вступление займёт пару минут')}
              </span>
            )),
          ],
        },

    stats.sentToday > 0
      ? { state: 'ok', title: `Сегодня отправлено: ${stats.sentToday}`, detail: pipeline(stats) }
      : stats.pending + stats.awaitingApproval > 0
        ? { state: 'wait', title: 'Комментарии готовятся', detail: pipeline(stats) }
        : { state: working.length ? 'wait' : 'bad', title: 'Сегодня комментариев нет', detail: working.length ? 'Ждём новых постов в подключённых каналах — комментируются только вышедшие после подключения' : 'Нет подключённых каналов, поэтому и постов для комментариев нет' },
  ]

  const last = [...channels].map((c) => c.checkedAt).filter(Boolean).sort().at(-1)
  return (
    <StatusChecklist
      title="Что происходит сейчас"
      description={last ? undefined : 'Каналы ещё ни разу не проверялись'}
      items={last ? [...items, { state: 'ok', title: 'Последняя проверка каналов', detail: <RelativeTime iso={last} /> }] : items}
    />
  )
}

function pipeline(s: NeurocommentView['stats']) {
  return [
    s.pending ? `в обработке: ${s.pending}` : '',
    s.awaitingApproval ? `ждут подтверждения: ${s.awaitingApproval}` : '',
    s.failedToday ? `ошибок сегодня: ${s.failedToday}` : '',
    s.rejectedToday ? `отсеяно сегодня: ${s.rejectedToday}` : '',
  ]
    .filter(Boolean)
    .join(' · ')
}
