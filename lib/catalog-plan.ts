import type { ID } from './types'

/** Telegram lets a regular account be a member of at most 500 groups and channels. */
export const ACCOUNT_CHAT_LIMIT = 500

/** Upper bound for one upload so a whole spreadsheet column fits in a single paste. */
export const MAX_CATALOG_LINKS = 10_000

export interface AccountSeats {
  accountId: ID
  free: number
}

/**
 * Hands out chats one by one to the account with the most free seats, so accounts fill evenly
 * and nobody goes over the Telegram limit. `order[i]` is the account for the i-th chat.
 */
export function planDistribution(total: number, seats: AccountSeats[]) {
  const free = new Map(seats.map((s) => [s.accountId, Math.max(0, s.free)]))
  const counts = new Map(seats.map((s) => [s.accountId, 0]))
  const order: ID[] = []
  for (let i = 0; i < total; i++) {
    let best: ID | null = null
    let bestFree = 0
    for (const [id, f] of free) {
      if (f > bestFree) {
        best = id
        bestFree = f
      }
    }
    if (best === null) break
    free.set(best, bestFree - 1)
    counts.set(best, (counts.get(best) ?? 0) + 1)
    order.push(best)
  }
  return { order, counts, unassigned: total - order.length }
}

const CYRILLIC: Record<string, string> = {
  а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'e', ж: 'zh', з: 'z', и: 'i', й: 'y', к: 'k', л: 'l', м: 'm', н: 'n',
  о: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f', х: 'h', ц: 'ts', ч: 'ch', ш: 'sh', щ: 'sch', ъ: '', ы: 'y', ь: '',
  э: 'e', ю: 'yu', я: 'ya',
}

/** Latin identifier for a category name typed in Russian, e.g. «Аренда Москва» → arenda-moskva. */
export function categorySlug(name: string) {
  const base = [...name.trim().toLowerCase()]
    .map((ch) => CYRILLIC[ch] ?? ch)
    .join('')
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
  return base || `category-${Date.now().toString(36)}`
}
