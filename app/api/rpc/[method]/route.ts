import { after } from 'next/server'
import { ServiceError } from '@/lib/api/service'
import { runCommandsInline } from '@/lib/runtime/tick'
import { hasLevel, methodRule } from '@/lib/permissions'
import { clientIp } from '@/lib/server/admin-auth'
import { runAsAdmin } from '@/lib/server/admin-context'
import { recordAudit } from '@/lib/server/admin-service'
import { authorizeRequest } from '@/lib/server/admin-session'
import { ConfigError } from '@/lib/server/db'
import { describeServerError } from '@/lib/server/error-message'
import { serverService } from '@/lib/server/service'
import { clearPipelineCache } from '@/lib/server/pipeline-store'

export const dynamic = 'force-dynamic'
export const maxDuration = 300

const RETURNS_ACCOUNT = new Set(['createAccount', 'startAccountAuth', 'resendAuthCode', 'submitAuthCode', 'submitAuthPassword', 'setAccountProcessing'])
const INLINE_COMMANDS = new Set([
  ...RETURNS_ACCOUNT,
  'importAccountSession',
  'syncAccountChats',
  'requestServiceMessages',
  'joinChat',
  'leaveChat',
  'adoptExtraChats',
  'leaveExtraChats',
  'startChatSearch',
  'buyLolzAccount',
  'advanceLolzPurchase',
])
// @SpamBot waits up to 15 s for a reply per account, so the check never blocks the response.
const SPAMBOT_COMMANDS = new Set(['checkSpamBot'])
// Catalog joins are paced queue work: the UI only needs the queue rows, so Telegram runs after the response is sent.
const BACKGROUND_COMMANDS = new Set(['addCatalogChats', 'updateCatalogChat', 'retryCatalogJoin', 'reconcileCatalogNow', 'joinSpammersToChats'])

function runInline() {
  return runCommandsInline().catch((err) => {
    console.error('[rpc] inline command failed', err)
    return 0
  })
}

export async function POST(req: Request, ctx: { params: Promise<{ method: string }> }) {
  const auth = await authorizeRequest()
  if (auth.denied) return auth.denied
  const admin = auth.admin
  // A JSON content type cannot be sent cross-site without a CORS preflight, which this route never answers.
  if (!req.headers.get('content-type')?.toLowerCase().startsWith('application/json')) {
    return Response.json({ error: 'Некорректный запрос' }, { status: 415 })
  }

  const { method } = await ctx.params
  const fn = Object.hasOwn(serverService, method) ? (serverService as unknown as Record<string, unknown>)[method] : undefined
  if (typeof fn !== 'function') return Response.json({ error: 'Неизвестная операция' }, { status: 404 })

  let args: unknown[] = []
  try {
    const body = await req.json()
    if (!Array.isArray(body?.args) || body.args.length > 4) throw new Error()
    args = body.args
  } catch {
    return Response.json({ error: 'Некорректный запрос' }, { status: 400 })
  }

  const rule = methodRule(method)
  if (!rule) {
    console.error(`[rpc] ${method} has no permission rule`)
    return Response.json({ error: 'Операция недоступна' }, { status: 403 })
  }
  if (rule.section && !hasLevel(admin.permissions, rule.section, rule.level)) {
    if (rule.level === 'edit') {
      await recordAudit({ admin, kind: 'denied', action: method, ok: false, error: 'Недостаточно прав', args, ip: clientIp(req) })
    }
    return Response.json({ error: 'Недостаточно прав для этого действия', code: 'forbidden' }, { status: 403 })
  }

  try {
    const result = await runAsAdmin(admin, () => execute(method, fn as (...a: unknown[]) => Promise<unknown>, args))
    // Any edit (stop words, guard, category modules…) may change what the pipeline reads for a category.
    if (rule.level === 'edit') clearPipelineCache()
    if (rule.audit) await recordAudit({ admin, kind: 'change', action: method, args, ip: clientIp(req) })
    return Response.json({ result: result ?? null })
  } catch (err) {
    if (rule.audit) {
      const message = err instanceof Error ? err.message : 'Ошибка'
      await recordAudit({ admin, kind: 'change', action: method, ok: false, error: message, args, ip: clientIp(req) })
    }
    return errorResponse(method, err)
  }
}

async function execute(method: string, fn: (...a: unknown[]) => Promise<unknown>, args: unknown[]) {
  {
    let result = await fn.apply(serverService, args)
    if (INLINE_COMMANDS.has(method)) {
      // Without a VPS worker the Telegram command runs right here, so the login code arrives immediately.
      const ran = await runInline()
      if (ran > 0 && RETURNS_ACCOUNT.has(method) && result && typeof result === 'object' && 'id' in result) {
        result = await serverService.getAccount(String((result as { id: string }).id))
      }
    } else if (BACKGROUND_COMMANDS.has(method) || SPAMBOT_COMMANDS.has(method)) {
      after(runInline)
    }
    return result
  }
}

function errorResponse(method: string, err: unknown) {
  {
    if (err instanceof ServiceError) return Response.json({ error: err.message, field: err.field }, { status: 400 })
    if (err instanceof ConfigError) return Response.json({ error: err.message, code: 'config' }, { status: 503 })
    console.error(`[rpc] ${method} failed`, err)
    const { message, status } = describeServerError(err)
    return Response.json({ error: message }, { status })
  }
}
