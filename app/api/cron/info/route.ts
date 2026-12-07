import { requireAdmin } from '@/lib/server/admin-session'
import { q1 } from '@/lib/server/db'

export const dynamic = 'force-dynamic'

/** Ready-to-paste URL for an external cron plus the age of the last serverless cycle. */
export async function GET(req: Request) {
  const denied = await requireAdmin()
  if (denied) return denied

  const secret = process.env.CRON_SECRET?.trim()
  const origin = process.env.NEXT_PUBLIC_APP_URL?.trim() || new URL(req.url).origin
  const [hb, queue] = await Promise.all([
    q1<{ vps: boolean; serverless_at: Date | null; cron_at: string | null }>(
      `select bool_or(worker_id <> 'vercel-serverless' and last_seen_at > now() - interval '45 seconds') as vps,
              max(last_seen_at) filter (where worker_id = 'vercel-serverless') as serverless_at,
              max(info->>'lastCronAt') filter (where worker_id = 'vercel-serverless') as cron_at
       from worker_heartbeats`,
    ).catch(() => null),
    q1<{ pending: number; oldest: Date | null }>(
      `select count(*)::int as pending, min(updated_at) as oldest from processing_results where status = 'pending'`,
    ).catch(() => null),
  ])

  return Response.json({
    secretConfigured: !!secret,
    url: secret ? `${origin}/api/cron/tick?secret=${encodeURIComponent(secret)}` : null,
    vpsOnline: !!hb?.vps,
    lastCycleAt: hb?.serverless_at ? new Date(hb.serverless_at).toISOString() : null,
    lastCronAt: hb?.cron_at ?? null,
    queuePending: queue?.pending ?? 0,
    queueOldestAt: queue?.oldest ? new Date(queue.oldest).toISOString() : null,
  })
}
