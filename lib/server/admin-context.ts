import { AsyncLocalStorage } from 'node:async_hooks'
import type { AdminIdentity } from '../api/admins'

const store = new AsyncLocalStorage<{ admin: AdminIdentity }>()

/** Runs a service call on behalf of an administrator so services can attribute changes without extra arguments. */
export function runAsAdmin<T>(admin: AdminIdentity, fn: () => Promise<T>) {
  return store.run({ admin }, fn)
}

export function currentAdmin(): AdminIdentity | null {
  return store.getStore()?.admin ?? null
}

/** Author name stored with changes (history of categories, prompts…). */
export function currentAdminName() {
  return currentAdmin()?.name ?? 'Администратор'
}
