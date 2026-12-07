'use client'

import { useState } from 'react'
import { ArrowRightIcon, MailIcon, MessageCircleMoreIcon, MessagesSquareIcon, PlusIcon, UserPlusIcon, type LucideIcon } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { Spinner } from '@/components/ui/spinner'
import { StatusBadge } from '@/components/shared/status-badge'
import type { StatusMeta } from '@/lib/labels'
import { api, errorMessage, revalidate, useAccounts, useCategoryGrowth, useNeurocomment, useNeurocommentCampaigns } from '@/lib/api/hooks'
import type { AccountView, CategoryView } from '@/lib/api/service'
import { saveCampaignAccounts, saveCategoryInviters, saveCategoryRepliers } from '@/lib/role-assign'
import type { ID } from '@/lib/types'
import { cn } from '@/lib/utils'
import { CategoryAccountsPicker } from './category-accounts-picker'
import { CategoryRoster } from './category-roster'
import { SpammerCoverage } from './spammer-coverage'

const same = (a: ID[], b: ID[]) => a.length === b.length && a.every((x) => b.includes(x))

/** Every action an account can take for this category, one card per role, each saved on its own. */
export function CategoryRoles({ category, onOpenTab }: { category: CategoryView; onOpenTab: (tab: string) => void }) {
  const { data: accounts } = useAccounts()
  const d = category.delivery
  const [senders, setSenders] = useState(d.senderAccountIds)
  const [spammers, setSpammers] = useState(d.spammerAccountIds)
  const usesPrivate = d.replyRoute !== 'chat'
  const usesChat = d.replyRoute !== 'private'

  const replyState = (uses: boolean, ids: ID[]): StatusMeta =>
    !d.replyEnabled
      ? { label: 'Ответ автору выключен', tone: 'neutral' }
      : !uses
        ? { label: 'Не используется маршрутом', tone: 'neutral' }
        : d.replyTestMode
          ? { label: 'Тестовый режим', tone: 'warning' }
          : ids.length
            ? { label: 'Работает', tone: 'success' }
            : { label: 'Пишет аккаунт-парсер', tone: 'info' }

  return (
    <div className="flex flex-col gap-4">
      <p className="max-w-3xl text-sm text-muted-foreground text-pretty">
        Каждая роль — отдельное действие. Сендер пишет автору заявки в личку, чаттер отвечает ему прямо в чате, нейрокомментатор оставляет
        комментарии под постами каналов, инвайтер приглашает заинтересованных в ваш чат или канал. Один аккаунт может совмещать роли, кроме пары
        «сендер + чаттер» в одной категории.
      </p>
      <CategoryRoster category={category} />
      <div className="grid items-start gap-4 xl:grid-cols-2">
        <div className="flex min-w-0 flex-col gap-4">
        <RoleCard
          icon={MailIcon}
          title="Сендер"
          subtitle="Пишет автору заявки в личные сообщения"
          state={replyState(usesPrivate, d.senderAccountIds)}
          configLabel="Текст и паузы ответа в ЛС"
          onConfig={() => onOpenTab('delivery')}
          dirty={!same(senders, d.senderAccountIds)}
          onReset={() => setSenders(d.senderAccountIds)}
          onSave={() => saveCategoryRepliers(category, { senders })}
          success="Сендеры сохранены"
        >
          <CategoryAccountsPicker
            id="role-senders"
            title="Аккаунты-сендеры"
            description="Без @username у автора сендер должен состоять в том же чате, иначе Telegram не даст написать первым."
            accounts={accounts}
            value={senders}
            onChange={setSenders}
            otherRole={{ ids: spammers, label: 'чаттер' }}
            emptyHint="Не выбраны — в ЛС пишет аккаунт-парсер, который увидел сообщение."
          />
        </RoleCard>
        <NeurocommenterCard category={category} accounts={accounts} onOpenTab={onOpenTab} />
        </div>

        <div className="flex min-w-0 flex-col gap-4">
        <RoleCard
          icon={MessagesSquareIcon}
          title="Чаттер"
          subtitle="Отвечает автору заявки прямо в чате"
          state={replyState(usesChat, d.spammerAccountIds)}
          configLabel="Текст и паузы ответа в чате"
          onConfig={() => onOpenTab('delivery')}
          dirty={!same(spammers, d.spammerAccountIds)}
          onReset={() => setSpammers(d.spammerAccountIds)}
          onSave={() => saveCategoryRepliers(category, { spammers })}
          success="Чаттеры сохранены"
          footer={usesChat ? <SpammerCoverage categoryId={category.id} spammerIds={spammers} saved={same(spammers, d.spammerAccountIds)} /> : undefined}
        >
          <CategoryAccountsPicker
            id="role-spammers"
            title="Аккаунты-чаттеры"
            description="Чаттер должен состоять в чате, где написал автор. Покрытие чатов категории — под списком."
            accounts={accounts}
            value={spammers}
            onChange={setSpammers}
            otherRole={{ ids: senders, label: 'сендер' }}
            emptyHint="Не выбраны — в чат отвечает аккаунт-парсер."
          />
        </RoleCard>
        <InviterCard category={category} accounts={accounts} onOpenTab={onOpenTab} />
        </div>
      </div>
    </div>
  )
}

function RoleCard({
  icon: Icon,
  title,
  subtitle,
  state,
  configLabel,
  onConfig,
  dirty,
  onReset,
  onSave,
  success,
  footer,
  children,
}: {
  icon: LucideIcon
  title: string
  subtitle: string
  state: StatusMeta
  configLabel: string
  onConfig: () => void
  dirty: boolean
  onReset: () => void
  onSave: () => Promise<unknown>
  success: string
  footer?: React.ReactNode
  children: React.ReactNode
}) {
  const [saving, setSaving] = useState(false)
  async function save() {
    setSaving(true)
    try {
      await onSave()
      await revalidate('category', 'categories', 'category-growth', 'neurocomment', 'neurocomment-campaigns', 'accounts', 'category-changes')
      toast.success(success)
    } catch (err) {
      toast.error(errorMessage(err))
    } finally {
      setSaving(false)
    }
  }
  return (
    <section className={cn('glass flex min-w-0 flex-col overflow-hidden rounded-2xl border transition-colors', dirty && 'border-primary/40')}>
      <header className="flex items-start gap-3 border-b px-4 py-3">
        <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
          <Icon aria-hidden className="size-4" />
        </span>
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-sm font-semibold">{title}</h3>
            <StatusBadge meta={state} />
          </div>
          <p className="text-xs text-muted-foreground">{subtitle}</p>
        </div>
      </header>
      <div className="p-4">{children}</div>
      {footer}
      <footer className="flex flex-wrap items-center justify-between gap-2 border-t bg-muted/30 px-4 py-2.5">
        <Button type="button" variant="link" size="sm" className="h-auto px-0" onClick={onConfig}>
          {configLabel}
          <ArrowRightIcon data-icon="inline-end" />
        </Button>
        <div className="flex items-center gap-2">
          {dirty && (
            <Button type="button" variant="ghost" size="sm" onClick={onReset} disabled={saving}>
              Отменить
            </Button>
          )}
          <Button type="button" size="sm" onClick={save} disabled={!dirty || saving}>
            {saving && <Spinner data-icon="inline-start" />}
            Сохранить
          </Button>
        </div>
      </footer>
    </section>
  )
}

function NeurocommenterCard({ category, accounts, onOpenTab }: { category: CategoryView; accounts: AccountView[] | undefined; onOpenTab: (tab: string) => void }) {
  const { data: campaigns } = useNeurocommentCampaigns()
  const own = campaigns?.find((c) => c.categoryId === category.id)
  if (!campaigns) return <Skeleton className="h-72 w-full rounded-2xl" />
  if (!own) return <NoCampaignCard category={category} />
  return <CampaignAccountsCard key={own.id} campaignId={own.id} accounts={accounts} onOpenTab={onOpenTab} />
}

function NoCampaignCard({ category }: { category: CategoryView }) {
  const [pending, setPending] = useState(false)
  async function create() {
    setPending(true)
    try {
      await api.createNeurocommentCampaign({ name: category.name, categoryId: category.id })
      await revalidate('neurocomment-campaigns', 'neurocomment')
      toast.success('Нейрокомментинг создан — выберите аккаунты')
    } catch (err) {
      toast.error(errorMessage(err))
    } finally {
      setPending(false)
    }
  }
  return (
    <section className="glass flex min-w-0 flex-col overflow-hidden rounded-2xl border">
      <header className="flex items-start gap-3 border-b px-4 py-3">
        <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
          <MessageCircleMoreIcon aria-hidden className="size-4" />
        </span>
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-sm font-semibold">Нейрокомментатор</h3>
            <StatusBadge meta={{ label: 'Не настроен', tone: 'neutral' }} />
          </div>
          <p className="text-xs text-muted-foreground">Пишет комментарии под постами каналов</p>
        </div>
      </header>
      <div className="flex flex-col items-start gap-3 p-4">
        <p className="text-sm text-muted-foreground text-pretty">
          Аккаунты будут оставлять живые комментарии под новыми постами выбранных каналов от лица подписчиков, которым интересна тема категории.
        </p>
        <Button type="button" size="sm" onClick={create} disabled={pending}>
          {pending ? <Spinner data-icon="inline-start" /> : <PlusIcon data-icon="inline-start" />}
          Включить нейрокомментинг
        </Button>
      </div>
    </section>
  )
}

function CampaignAccountsCard({ campaignId, accounts, onOpenTab }: { campaignId: ID; accounts: AccountView[] | undefined; onOpenTab: (tab: string) => void }) {
  const { data } = useNeurocomment(campaignId)
  if (!data) return <Skeleton className="h-72 w-full rounded-2xl" />
  return <CampaignAccountsForm key={data.accountIds.join(',')} campaignId={campaignId} saved={data.accountIds} channels={data.channels.length} enabled={data.settings.enabled} accounts={accounts} onOpenTab={onOpenTab} />
}

function CampaignAccountsForm({
  campaignId,
  saved,
  channels,
  enabled,
  accounts,
  onOpenTab,
}: {
  campaignId: ID
  saved: ID[]
  channels: number
  enabled: boolean
  accounts: AccountView[] | undefined
  onOpenTab: (tab: string) => void
}) {
  const [ids, setIds] = useState(saved)
  const state: StatusMeta = !enabled
    ? { label: 'На паузе', tone: 'neutral' }
    : !saved.length
      ? { label: 'Нет аккаунтов', tone: 'warning' }
      : !channels
        ? { label: 'Нет каналов', tone: 'warning' }
        : { label: `Работает · ${channels} кан.`, tone: 'success' }
  return (
    <RoleCard
      icon={MessageCircleMoreIcon}
      title="Нейрокомментатор"
      subtitle="Пишет комментарии под постами каналов"
      state={state}
      configLabel="Каналы, стиль и правила"
      onConfig={() => onOpenTab('neurocommenting')}
      dirty={!same(ids, saved)}
      onReset={() => setIds(saved)}
      onSave={() => saveCampaignAccounts(campaignId, ids)}
      success="Нейрокомментаторы сохранены"
    >
      <CategoryAccountsPicker
        id="role-neuro"
        title="Аккаунты-комментаторы"
        description="Аккаунт должен быть подписан на канал с открытыми комментариями — подписка выполняется автоматически."
        accounts={accounts}
        value={ids}
        onChange={setIds}
        emptyHint="Не выбраны — комментарии не публикуются."
      />
    </RoleCard>
  )
}

function InviterCard({ category, accounts, onOpenTab }: { category: CategoryView; accounts: AccountView[] | undefined; onOpenTab: (tab: string) => void }) {
  const { data } = useCategoryGrowth(category.id)
  if (!data) return <Skeleton className="h-72 w-full rounded-2xl" />
  const invite = data.invite
  return (
    <InviterForm
      key={invite.accountIds.join(',')}
      categoryId={category.id}
      saved={invite.accountIds}
      enabled={invite.enabled}
      target={invite.target}
      accounts={accounts}
      onOpenTab={onOpenTab}
    />
  )
}

function InviterForm({
  categoryId,
  saved,
  enabled,
  target,
  accounts,
  onOpenTab,
}: {
  categoryId: ID
  saved: ID[]
  enabled: boolean
  target: string
  accounts: AccountView[] | undefined
  onOpenTab: (tab: string) => void
}) {
  const [ids, setIds] = useState(saved)
  return (
    <RoleCard
      icon={UserPlusIcon}
      title="Инвайтер"
      subtitle={target ? `Приглашает заинтересованных в ${target}` : 'Приглашает заинтересованных в ваш чат или канал'}
      state={enabled ? { label: 'Работает', tone: 'success' } : { label: 'Выключен', tone: 'neutral' }}
      configLabel={enabled ? 'Ссылка, лимиты, очередь' : 'Включить и указать ссылку'}
      onConfig={() => onOpenTab('invite')}
      dirty={!same(ids, saved)}
      onReset={() => setIds(saved)}
      onSave={() => saveCategoryInviters(categoryId, ids)}
      success="Инвайтеры сохранены"
    >
      <CategoryAccountsPicker
        id="role-inviters"
        title="Аккаунты-инвайтеры"
        description="Для прямого добавления инвайтер должен быть администратором целевого чата или канала."
        accounts={accounts}
        value={ids}
        onChange={setIds}
        emptyHint="Не выбраны — приглашают сендеры категории, а без них — аккаунт, который нашёл заявку."
      />
    </RoleCard>
  )
}
