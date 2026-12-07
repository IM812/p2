'use client'

import { useEffect } from 'react'

/**
 * Отражает состояние фильтров в адресной строке без повторного рендера страницы,
 * чтобы ссылку на отфильтрованный список можно было скопировать.
 */
export function useSyncUrl(params: Record<string, string | number | boolean | undefined | null>, enabled = true) {
  const serialized = JSON.stringify(params)
  useEffect(() => {
    if (!enabled) return
    const entries = Object.entries(JSON.parse(serialized) as Record<string, unknown>)
    const sp = new URLSearchParams()
    for (const [k, v] of entries) {
      if (v === undefined || v === null || v === '' || v === false) continue
      sp.set(k, String(v))
    }
    const qs = sp.toString()
    const next = `${window.location.pathname}${qs ? `?${qs}` : ''}`
    if (next !== `${window.location.pathname}${window.location.search}`) {
      window.history.replaceState(window.history.state, '', next)
    }
  }, [serialized, enabled])
}
