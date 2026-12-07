import { claimNextRequest, touchAgent, verifyAgentToken } from '@/lib/server/local-agent'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

/** Long-poll for the local agent: returns the next my.telegram.org request to perform, or 204 after ~25 s. */
export async function GET(req: Request) {
  if (!verifyAgentToken(req.headers.get('authorization'))) return new Response('unauthorized', { status: 401 })
  await touchAgent(req.headers.get('x-agent-info') ?? 'agent')
  const task = await claimNextRequest(25_000)
  await touchAgent(req.headers.get('x-agent-info') ?? 'agent')
  if (!task) return new Response(null, { status: 204 })
  return new Response(task.body ?? '', {
    status: 200,
    headers: {
      'Content-Type': 'application/octet-stream',
      'Cache-Control': 'no-store',
      'X-Task-Id': task.id,
      'X-Method': task.method,
      'X-Path': task.path,
      'X-Headers': Buffer.from(task.headers).toString('base64'),
    },
  })
}
