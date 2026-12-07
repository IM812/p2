import { type DataService, ServiceError } from './service'

/** Backend reachable but misconfigured (no database, no ADMIN_PASSWORD…). */
export class ConfigurationError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ConfigurationError'
  }
}

async function call(method: string, args: unknown[]) {
  let res: Response
  try {
    res = await fetch(`/api/rpc/${method}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({ args }),
    })
  } catch {
    throw new Error('Нет связи с сервером панели. Проверьте подключение к сети.')
  }
  const json = await res.json().catch(() => ({ error: `Сервер вернул ошибку ${res.status}` }))
  if (res.ok) return json.result
  if (res.status === 401 && typeof window !== 'undefined') {
    window.location.href = `/login?next=${encodeURIComponent(window.location.pathname + window.location.search)}`
  }
  if (json.code === 'config') throw new ConfigurationError(json.error)
  throw new ServiceError(json.error ?? `Ошибка ${res.status}`, json.field)
}

/** Every DataService method is forwarded to POST /api/rpc/<method> on the backend. */
export const httpService = new Proxy({} as DataService, {
  get: (_target, method) => (typeof method === 'string' ? (...args: unknown[]) => call(method, args) : undefined),
})
