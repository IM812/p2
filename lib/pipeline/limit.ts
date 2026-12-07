import type { AiRunner } from './process'

/**
 * Caps simultaneous AI calls while the pipeline itself runs wider: almost every message stops at the keyword filter,
 * which only waits on the database, so a narrow batch kept the queue growing faster than it was processed.
 */
export function limitAi(ai: AiRunner, max: number): AiRunner {
  let active = 0
  const waiting: Array<() => void> = []
  const run = async <T>(call: () => Promise<T>): Promise<T> => {
    while (active >= max) await new Promise<void>((resolve) => waiting.push(resolve))
    active++
    try {
      return await call()
    } finally {
      active--
      waiting.shift()?.()
    }
  }
  return {
    qualify: (c) => run(() => ai.qualify(c)),
    route: (c) => run(() => ai.route(c)),
  }
}
