import { redirect } from 'next/navigation'
import { NeurocommentShell } from '@/components/neurocommenting/neurocomment-shell'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export default async function NeurocommentCampaignLayout({ children, params }: LayoutProps<'/neurocommenting/[campaignId]'>) {
  const { campaignId } = await params
  // Links from before projects existed (/neurocommenting/queue, /sources…) land on the project list.
  if (!UUID_RE.test(campaignId)) redirect('/neurocommenting')
  return <NeurocommentShell campaignId={campaignId}>{children}</NeurocommentShell>
}
