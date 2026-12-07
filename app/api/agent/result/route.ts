import { completeRequest, touchAgent, verifyAgentToken } from '@/lib/server/local-agent'

export const dynamic = 'force-dynamic'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** The local agent posts the raw my.telegram.org response here. */
export async function POST(req: Request) {
  if (!verifyAgentToken(req.headers.get('authorization'))) return new Response('unauthorized', { status: 401 })
  const id = req.headers.get('x-task-id') ?? ''
  if (!UUID.test(id)) return new Response('bad task', { status: 400 })
  const status = Number.parseInt(req.headers.get('x-status') ?? '0', 10) || 0
  const setCookies = Buffer.from(req.headers.get('x-set-cookie') ?? '', 'base64')
    .toString('utf8')
    .split('\n')
    .map((line) => line.replace(/^set-cookie:\s*/i, '').trim())
    .filter(Boolean)
    .slice(0, 20)
  const body = (await req.text()).slice(0, 2_000_000)
  await completeRequest(id, status, setCookies, body)
  await touchAgent(req.headers.get('x-agent-info') ?? 'agent').catch(() => {})
  return new Response(null, { status: 204 })
}
