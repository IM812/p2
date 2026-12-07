'use client'

import { Skeleton } from '@/components/ui/skeleton'
import { ErrorState } from '@/components/shared/data-states'
import { PageBody } from '@/components/shared/page-header'
import { revalidate, useNeurocomment } from '@/lib/api/hooks'
import { useCampaign } from './campaign-context'
import { CampaignProjectCard } from './campaign-project-card'
import { NeurocommentSettingsForm } from './neurocomment-settings-form'
import { EMBEDDED_BODY } from './neurocomment-sources'

export function NeurocommentSettingsPage({ embedded = false }: { embedded?: boolean }) {
  const { id } = useCampaign()
  const { data, error } = useNeurocomment(id)
  return (
    <PageBody className={embedded ? EMBEDDED_BODY : undefined}>
      {error && !data ? (
        <ErrorState error={error} onRetry={() => revalidate('neurocomment')} />
      ) : data ? (
        <>
          {!embedded && <CampaignProjectCard key={`${data.campaign.name}-${data.campaign.categoryId}`} view={data} />}
          {/* Re-mounts the form when saved settings change elsewhere, so the draft never shows stale values. */}
          <NeurocommentSettingsForm
            key={JSON.stringify({ ...data.settings, enabled: null, minDelaySeconds: null, maxDelaySeconds: null, dailyLimitPerAccount: null })}
            view={data}
          />
        </>
      ) : (
        <Skeleton className="h-[40rem] w-full rounded-xl" />
      )}
    </PageBody>
  )
}
