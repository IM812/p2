'use client'

import { useState } from 'react'
import { UsersIcon, XIcon } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { StatusBadge } from '@/components/shared/status-badge'
import { FilterSelect } from '@/components/shared/table-controls'
import { accountStatusMeta } from '@/lib/labels'
import { api, errorMessage, revalidate, useAccounts, useNeurocomment, useNeurocommentCampaigns } from '@/lib/api/hooks'
import type { AccountView, CategoryView } from '@/lib/api/service'
import type { ID } from '@/lib/types'

interface RosterEntry {
  account: AccountView
  assigned: boolean
  roles: string[]
}

function buildRoster(categoryId: ID, accounts: AccountView[], neuroIds: ID[]): RosterEntry[] {
  const inCategory = (list: { id: ID }[]) => list.some((r) => r.id === categoryId)
  return accounts
    .map((account) => {
      const roles = [
        inCategory(account.roles.spammerIn) && 'комментатор',
        inCategory(account.roles.senderIn) && 'отправитель',
        inCategory(account.roles.inviterIn) && 'инвайтер',
        neuroIds.includes(account.id) && 'нейрокомментатор',
      ].filter((r): r is string => !!r)
      return { account, assigned: account.workCategoryId === categoryId, roles }
    })
    .filter((e) => e.assigned || e.roles.length > 0)
    .sort((a, b) => a.account.displayName.localeCompare(b.account.displayName, 'ru'))
}

/** Everyone who works for the category: assigned to it in the account settings or holding a role in it. */
export function CategoryRoster({ category }: { category: CategoryView }) {
  const { data: accounts } = useAccounts()
  const { data: campaigns } = useNeurocommentCampaigns()
  const own = campaigns?.find((c) => c.categoryId === category.id)
  if (!accounts || !campaigns) return <Skeleton className="h-40 w-full rounded-2xl" />
  return own ? <RosterWithCampaign category={category} accounts={accounts} campaignId={own.id} /> : <RosterCard category={category} accounts={accounts} neuroIds={[]} />
}

function RosterWithCampaign({ category, accounts, campaignId }: { category: CategoryView; accounts: AccountView[]; campaignId: ID }) {
  const { data } = useNeurocomment(campaignId)
  return <RosterCard category={category} accounts={accounts} neuroIds={data?.accountIds ?? []} />
}

function RosterCard({ category, accounts, neuroIds }: { category: CategoryView; accounts: AccountView[]; neuroIds: ID[] }) {
  const [pending, setPending] = useState<ID | null>(null)
  const roster = buildRoster(category.id, accounts, neuroIds)
  const free = accounts.filter((a) => a.workCategoryId !== category.id)

  async function assign(accountId: ID, categoryId: ID | null) {
    setPending(accountId)
    try {
      await api.updateAccount(accountId, { workCategoryId: categoryId })
      await revalidate('accounts', 'category', 'categories', 'category-changes')
      toast.success(categoryId ? 'Аккаунт назначен на категорию' : 'Аккаунт снят с категории')
    } catch (err) {
      toast.error(errorMessage(err))
    } finally {
      setPending(null)
    }
  }

  return (
    <section className="glass flex min-w-0 flex-col overflow-hidden rounded-2xl border">
      <header className="flex flex-wrap items-start gap-3 border-b px-4 py-3">
        <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
          <UsersIcon aria-hidden className="size-4" />
        </span>
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <h3 className="text-sm font-semibold">Состав категории · {roster.length}</h3>
          <p className="text-xs text-muted-foreground text-pretty">
            Аккаунты, назначенные на «{category.name}», и те, у кого здесь есть роль. Отчёты и тревоги считаются по этому списку.
          </p>
        </div>
        <FilterSelect
          label="Назначить аккаунт на категорию"
          value={undefined}
          onChange={(id) => id && assign(id, category.id)}
          options={free.map((a) => ({ value: a.id, label: a.workCategoryName ? `${a.displayName} (${a.workCategoryName})` : a.displayName }))}
          allLabel="Назначить аккаунт…"
          className="w-56"
        />
      </header>
      {roster.length === 0 ? (
        <p className="p-4 text-sm text-muted-foreground">Пока никого. Назначьте аккаунты справа вверху или в настройках аккаунта.</p>
      ) : (
        <ul className="flex flex-col divide-y">
          {roster.map(({ account, assigned, roles }) => (
            <li key={account.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2.5">
              <span className="min-w-0 flex-1 truncate text-sm font-medium">{account.displayName}</span>
              <span className="flex flex-wrap items-center gap-1.5">
                {assigned && <span className="rounded-sm border bg-muted/50 px-1.5 text-xs text-muted-foreground">назначен</span>}
                {roles.map((r) => (
                  <span key={r} className="rounded-sm border border-primary/30 bg-primary/10 px-1.5 text-xs text-primary">
                    {r}
                  </span>
                ))}
                {account.chatsCount > 0 && <span className="text-xs tabular-nums text-muted-foreground">чатов {account.activeChatsCount}</span>}
              </span>
              <StatusBadge meta={accountStatusMeta[account.status]} />
              {assigned && (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label={`Снять ${account.displayName} с категории`}
                  disabled={pending === account.id}
                  onClick={() => assign(account.id, null)}
                >
                  <XIcon />
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
