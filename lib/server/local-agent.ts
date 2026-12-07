import { createHmac, timingSafeEqual } from 'node:crypto'
import { q, q1 } from './db'

/**
 * The local agent is a small bash + curl loop running on the user's own computer. my.telegram.org only lets home
 * (ISP) IPs create applications, so the server queues each HTTP request here, the agent performs it from the user's
 * IP against the pinned Telegram address and posts the raw response back. All parsing logic stays on the server.
 */

const ONLINE_WINDOW_S = 35
const POLL_MS = 400

export function agentToken() {
  const secret = process.env.SESSION_ENCRYPTION_KEY || process.env.ADMIN_PASSWORD || ''
  if (!secret) throw new Error('SESSION_ENCRYPTION_KEY не задан')
  return createHmac('sha256', secret).update('parser-local-agent:v1').digest('base64url').slice(0, 40)
}

export function verifyAgentToken(value: string | null | undefined) {
  if (!value) return false
  const expected = Buffer.from(agentToken())
  const got = Buffer.from(value.replace(/^Bearer\s+/i, '').trim())
  return got.length === expected.length && timingSafeEqual(got, expected)
}

export async function touchAgent(info: string) {
  await q(
    `insert into local_agent_heartbeat (id, last_seen_at, info) values (1, now(), $1)
     on conflict (id) do update set last_seen_at = now(), info = excluded.info`,
    [info.slice(0, 200)],
  )
}

export async function agentStatus() {
  const row = await q1<{ last_seen_at: Date; online: boolean; info: string | null }>(
    `select last_seen_at, last_seen_at > now() - make_interval(secs => $1) as online, info from local_agent_heartbeat where id = 1`,
    [ONLINE_WINDOW_S],
  )
  return { online: !!row?.online, lastSeenAt: row?.last_seen_at ? new Date(row.last_seen_at).toISOString() : null, info: row?.info ?? null }
}

export async function agentOnline() {
  return (await agentStatus()).online
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

export interface RelayResponse {
  status: number
  setCookies: string[]
  text: string
}

/** Queues one request for the agent and waits for its answer; throws on timeout or when the agent could not connect. */
export async function relayRequest(req: { method: string; path: string; headers: Record<string, string>; body?: string }, timeoutMs: number): Promise<RelayResponse> {
  const headerLines = Object.entries(req.headers).map(([k, v]) => `${k}: ${v.replace(/[\r\n]/g, '')}`).join('\n') + '\n'
  const row = await q1<{ id: string }>(
    `insert into local_agent_requests (method, path, headers, body) values ($1, $2, $3, $4) returning id`,
    [req.method, req.path, headerLines, req.body ?? null],
  )
  const id = row!.id
  const deadline = Date.now() + timeoutMs
  try {
    while (Date.now() < deadline) {
      await sleep(POLL_MS)
      const done = await q1<{ status: number; set_cookies: string[] | null; response_body: string | null }>(
        `select status, set_cookies, response_body from local_agent_requests where id = $1 and done_at is not null`,
        [id],
      )
      if (done) {
        if (!done.status) throw new Error('агент не смог подключиться к my.telegram.org')
        return { status: done.status, setCookies: done.set_cookies ?? [], text: (done.response_body ?? '').trim() }
      }
    }
    throw new Error('агент не ответил вовремя')
  } finally {
    void q(`delete from local_agent_requests where id = $1 or created_at < now() - interval '1 hour'`, [id]).catch(() => {})
  }
}

/** Long-poll for the agent: claims the oldest fresh request, or returns null after `waitMs`. */
export async function claimNextRequest(waitMs: number) {
  const deadline = Date.now() + waitMs
  for (;;) {
    const row = await q1<{ id: string; method: string; path: string; headers: string; body: string | null }>(
      `update local_agent_requests set claimed_at = now()
       where id = (
         select id from local_agent_requests
         where claimed_at is null and created_at > now() - interval '60 seconds'
         order by created_at limit 1 for update skip locked
       )
       returning id, method, path, headers, body`,
    )
    if (row) return row
    if (Date.now() + POLL_MS >= deadline) return null
    await sleep(POLL_MS)
  }
}

export async function completeRequest(id: string, status: number, setCookies: string[], body: string) {
  await q(
    `update local_agent_requests set status = $2, set_cookies = $3, response_body = $4, done_at = now() where id = $1 and done_at is null`,
    [id, status, setCookies, body],
  )
}
