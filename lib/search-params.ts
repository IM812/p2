export type SP = Record<string, string | string[] | undefined>

export const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) || undefined
