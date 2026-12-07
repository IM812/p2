import { timingSafeEqual } from 'node:crypto'
import { requireAdmin } from '@/lib/server/admin-session'
import { runTick } from '@/lib/runtime/tick'

export const dynamic = 'force-dynamic'
export const maxDuration = 300

function cronAuthorized(req: Request) {
  const secret = process.env.CRON_SECRET?.trim()
  if (!secret) return false
  const url = new URL(req.url)
  const given = req.headers.get('authorization')?.replace(/^Bearer\s+/i, '') ?? url.searchParams.get('secret') ?? ''
  const a = Buffer.from(given)
  const b = Buffer.from(secret)
  return a.length === b.length && timingSafeEqual(a, b)
}

/**
 * One processing cycle: commands → read new messages → filters/AI → delivery.
 * Called by Vercel Cron / an external cron (CRON_SECRET) or by the open admin panel.
 */
export async function GET(req: Request) {
  const fromScheduler = cronAuthorized(req)
  if (!fromScheduler) {
    const denied = await requireAdmin()
    if (denied) return denied
  }
  try {
    const result = await runTick(240_000, fromScheduler ? 'cron' : 'panel')
    return Response.json(result)
  } catch (err) {
    console.error('[cron] tick failed', err)
    return Response.json({ error: err instanceof Error ? err.message : 'Ошибка цикла' }, { status: 500 })
  }
}
