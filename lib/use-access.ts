'use client'

import { useMe } from '@/lib/api/hooks'
import { hasLevel, type Section } from '@/lib/permissions'

/** Права текущего администратора. Пока профиль грузится, ничего не скрываем, чтобы меню не мигало. */
export function useAccess() {
  const { data: me, isLoading } = useMe()
  return {
    me,
    loading: isLoading && !me,
    can: (section: Section | null, need: 'view' | 'edit' = 'view') => {
      if (!section || !me) return true
      return hasLevel(me.permissions, section, need)
    },
  }
}
