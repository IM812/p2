'use client'

import { createContext, useContext } from 'react'
import type { ID } from '@/lib/types'

interface CampaignContextValue {
  id: ID
  /** Root of the project's pages, e.g. `/neurocommenting/<id>`. */
  base: string
}

const CampaignContext = createContext<CampaignContextValue | null>(null)

export const campaignBase = (id: ID) => `/neurocommenting/${id}`

export function CampaignProvider({ id, children }: { id: ID; children: React.ReactNode }) {
  return <CampaignContext.Provider value={{ id, base: campaignBase(id) }}>{children}</CampaignContext.Provider>
}

export function useCampaign() {
  const ctx = useContext(CampaignContext)
  if (!ctx) throw new Error('useCampaign must be used inside <CampaignProvider>')
  return ctx
}
