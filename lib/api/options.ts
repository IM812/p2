'use client'

import { useMemo } from 'react'
import { useAccounts, useCategories } from './hooks'

/** "Мониторинг 3 (Аренда)" — the work category in brackets keeps similar accounts apart. */
export function accountLabel(a: { displayName: string; workCategoryName?: string | null }) {
  return a.workCategoryName ? `${a.displayName} (${a.workCategoryName})` : a.displayName
}

export function useAccountOptions() {
  const { data } = useAccounts()
  return useMemo(() => (data ?? []).map((a) => ({ value: a.id, label: accountLabel(a) })), [data])
}

export function useCategoryOptions() {
  const { data } = useCategories()
  return useMemo(() => (data ?? []).map((c) => ({ value: c.id, label: c.name })), [data])
}
