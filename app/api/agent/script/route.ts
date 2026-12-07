import { verifyAgentToken } from '@/lib/server/local-agent'
import { MY_TELEGRAM_IP } from '@/lib/runtime/telegram-connect'
import { agentScript, installScript } from '@/lib/server/local-agent-script'

export const dynamic = 'force-dynamic'

/** Serves the agent (or its macOS autostart installer with ?install=1) with the server URL and token baked in. */
export async function GET(req: Request) {
  const url = new URL(req.url)
  const token = url.searchParams.get('t') ?? ''
  if (!verifyAgentToken(token)) return new Response('echo "Токен не подходит — скопируйте команду в панели заново."; exit 1\n', { status: 401 })
  const proto = req.headers.get('x-forwarded-proto') ?? url.protocol.replace(':', '')
  const host = req.headers.get('x-forwarded-host') ?? req.headers.get('host') ?? url.host
  const server = `${proto}://${host}`
  const script = url.searchParams.get('install') === '1' ? installScript(server, token) : agentScript(server, token, MY_TELEGRAM_IP)
  return new Response(script, { headers: { 'Content-Type': 'text/x-shellscript; charset=utf-8', 'Cache-Control': 'no-store' } })
}
