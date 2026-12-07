import { api } from '@/lib/api/hooks'
import type { CategoryView } from '@/lib/api/service'
import type { ID } from '@/lib/types'

export type AssignableRole = 'sender' | 'spammer' | 'neurocommenter' | 'inviter'

/**
 * The delivery patch replaces the whole block on the server, so role edits resend the saved
 * delivery settings and change only the account lists. One account is never both sender and spammer.
 */
export async function saveCategoryRepliers(category: CategoryView, next: { senders?: ID[]; spammers?: ID[] }) {
  let senders = next.senders ?? category.delivery.senderAccountIds
  let spammers = next.spammers ?? category.delivery.spammerAccountIds
  if (next.senders) spammers = spammers.filter((id) => !senders.includes(id))
  else if (next.spammers) senders = senders.filter((id) => !spammers.includes(id))
  await api.updateCategory(category.id, { delivery: { ...category.delivery, senderAccountIds: senders, spammerAccountIds: spammers } })
}

export async function saveCategoryInviters(categoryId: ID, accountIds: ID[]) {
  const growth = await api.getCategoryGrowth(categoryId)
  await api.updateCategoryGrowth(categoryId, { invite: { ...growth.invite, accountIds } })
}

export async function saveCampaignAccounts(campaignId: ID, accountIds: ID[]) {
  await api.updateNeurocomment(campaignId, { accountIds })
}

const toggle = (ids: ID[], id: ID, on: boolean) => (on ? [...new Set([...ids, id])] : ids.filter((x) => x !== id))
const toggleMany = (ids: ID[], many: ID[], on: boolean) => (on ? [...new Set([...ids, ...many])] : ids.filter((x) => !many.includes(x)))

/** One save per category for many accounts at once — used by bulk selection in the accounts list. */
export async function setAccountsRole(category: CategoryView, accountIds: ID[], role: AssignableRole, on: boolean, campaignId?: ID | null) {
  switch (role) {
    case 'sender':
      return saveCategoryRepliers(category, { senders: toggleMany(category.delivery.senderAccountIds, accountIds, on) })
    case 'spammer':
      return saveCategoryRepliers(category, { spammers: toggleMany(category.delivery.spammerAccountIds, accountIds, on) })
    case 'inviter': {
      const growth = await api.getCategoryGrowth(category.id)
      return saveCategoryInviters(category.id, toggleMany(growth.invite.accountIds, accountIds, on))
    }
    case 'neurocommenter': {
      if (!campaignId) throw new Error('У категории ещё нет нейрокомментинга — создайте его на вкладке категории')
      const view = await api.getNeurocomment(campaignId)
      return saveCampaignAccounts(campaignId, toggleMany(view.accountIds, accountIds, on))
    }
  }
}

/** Turns one role on or off for one account in one category — used by the account card. */
export async function setAccountRole(category: CategoryView, accountId: ID, role: AssignableRole, on: boolean, campaignId?: ID | null) {
  switch (role) {
    case 'sender':
      return saveCategoryRepliers(category, { senders: toggle(category.delivery.senderAccountIds, accountId, on) })
    case 'spammer':
      return saveCategoryRepliers(category, { spammers: toggle(category.delivery.spammerAccountIds, accountId, on) })
    case 'inviter': {
      const growth = await api.getCategoryGrowth(category.id)
      return api.updateCategoryGrowth(category.id, { invite: { ...growth.invite, accountIds: toggle(growth.invite.accountIds, accountId, on) } })
    }
    case 'neurocommenter': {
      if (!campaignId) throw new Error('У категории ещё нет нейрокомментинга — создайте его на вкладке категории')
      const view = await api.getNeurocomment(campaignId)
      return saveCampaignAccounts(campaignId, toggle(view.accountIds, accountId, on))
    }
  }
}
