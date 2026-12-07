const numberFmt = new Intl.NumberFormat('ru-RU')
const dateTimeFmt = new Intl.DateTimeFormat('ru-RU', {
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
})
const shortDateTimeFmt = new Intl.DateTimeFormat('ru-RU', {
  day: '2-digit',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit',
})
const timeFmt = new Intl.DateTimeFormat('ru-RU', {
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
})
const dayFmt = new Intl.DateTimeFormat('ru-RU', { day: '2-digit', month: 'short' })

export const formatNumber = (n: number) => numberFmt.format(n)

export const formatDateTime = (iso: string) => dateTimeFmt.format(new Date(iso))
export const formatShortDateTime = (iso: string) => shortDateTimeFmt.format(new Date(iso))
export const formatTime = (iso: string) => timeFmt.format(new Date(iso))
export const formatDay = (d: Date) => dayFmt.format(d)

export function formatPercent(part: number, total: number) {
  if (total === 0) return '—'
  const value = (part / total) * 100
  return `${value < 10 ? value.toFixed(1) : Math.round(value)}%`
}

function plural(n: number, forms: [string, string, string]) {
  const mod10 = n % 10
  const mod100 = n % 100
  if (mod10 === 1 && mod100 !== 11) return forms[0]
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return forms[1]
  return forms[2]
}

export function pluralize(n: number, forms: [string, string, string]) {
  return `${formatNumber(n)} ${plural(n, forms)}`
}

const clockFmt = new Intl.DateTimeFormat('ru-RU', { hour: '2-digit', minute: '2-digit' })
/** "19:40" — for forecasts where seconds are noise. */
export const formatClock = (iso: string) => clockFmt.format(new Date(iso))

/** Human duration: "45 с", "5 мин", "2 ч 10 мин", "3 д 4 ч". */
export function formatDuration(seconds: number) {
  const s = Math.max(0, Math.round(seconds))
  if (s < 60) return `${s} с`
  const min = Math.round(s / 60)
  if (min < 60) return `${min} мин`
  const h = Math.floor(min / 60)
  if (h < 24) return min % 60 ? `${h} ч ${min % 60} мин` : `${h} ч`
  const d = Math.floor(h / 24)
  return h % 24 ? `${d} д ${h % 24} ч` : `${d} д`
}

/** Ticking countdown: "04:59", "1:02:03". */
export function formatCountdown(ms: number) {
  const total = Math.max(0, Math.ceil(ms / 1000))
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = total % 60
  const pad = (n: number) => String(n).padStart(2, '0')
  return h ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`
}

export function formatRelative(iso: string | null, now = Date.now()) {
  if (!iso) return 'нет данных'
  const diff = Math.max(0, now - new Date(iso).getTime())
  const min = Math.floor(diff / 60000)
  if (min < 1) return 'только что'
  if (min < 60) return `${min} мин назад`
  const h = Math.floor(min / 60)
  if (h < 24) return `${h} ч назад`
  const d = Math.floor(h / 24)
  if (d < 30) return `${pluralize(d, ['день', 'дня', 'дней'])} назад`
  return formatShortDateTime(iso)
}
