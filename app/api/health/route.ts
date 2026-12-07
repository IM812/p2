import { isAdminAuthConfigured } from '@/lib/server/admin-auth'
import { databaseTls, databaseUrl, q1 } from '@/lib/server/db'

export const dynamic = 'force-dynamic'

/** Readiness probe. Reports configuration state only — never values. */
export async function GET() {
  const checks: Record<string, { ok: boolean; message?: string }> = {
    adminAuth: isAdminAuthConfigured() ? { ok: true } : { ok: false, message: 'ADMIN_PASSWORD не задан' },
  }
  if (!databaseUrl()) {
    checks.database = { ok: false, message: 'DATABASE_URL не задан' }
  } else {
    try {
      await q1('select 1 from app_settings where id = 1')
      checks.database = { ok: true, message: `TLS: ${databaseTls()?.detail ?? 'неизвестно'}` }
    } catch (err) {
      checks.database = { ok: false, message: err instanceof Error ? err.message : 'Ошибка подключения' }
    }
  }
  if (checks.database.ok) {
    const hb = await q1<{ vps: boolean; serverless_at: Date | null }>(
      `select bool_or(worker_id <> 'vercel-serverless' and last_seen_at > now() - interval '45 seconds') as vps,
              max(last_seen_at) filter (where worker_id = 'vercel-serverless') as serverless_at
       from worker_heartbeats`,
    ).catch(() => null)
    if (hb?.vps) checks.worker = { ok: true, message: 'Постоянный Worker (VPS) онлайн' }
    else if (hb?.serverless_at) {
      const ago = Math.round((Date.now() - new Date(hb.serverless_at).getTime()) / 1000)
      checks.worker = ago < 300
        ? { ok: true, message: `Встроенный режим Vercel: последний цикл ${ago} с назад` }
        : { ok: false, message: `Встроенный режим Vercel: последний цикл ${Math.round(ago / 60)} мин назад — откройте панель или настройте cron на /api/cron/tick` }
    } else {
      checks.worker = { ok: false, message: 'Обработка ещё не запускалась: откройте панель или вызовите /api/cron/tick' }
    }
  }
  const ok = Object.values(checks).every((c) => c.ok)
  return Response.json({ ok, checks }, { status: ok ? 200 : 503 })
}
