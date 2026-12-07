/**
 * Manual run of the view statistics of the posts in the neurocommenters' own channels.
 *
 *   pnpm exec tsx --env-file-if-exists=.env scripts/nc-views.ts <phase>
 *
 * Phases:
 *   collect – take one snapshot of the view counters and print how many posts were measured
 *   report  – take a snapshot and send the report to the feed group right now
 *   channels – send the overview of the listened channels to the feed group right now
 */
import { q1 } from '../lib/server/db'
import type { AppSettings } from '../lib/types'
import { collectPostViews, sendNcChannelsNow, sendNcViewsNow } from '../lib/runtime/nc-monitor'
import { errorText } from '../lib/runtime/events'

async function collect() {
  const { saved, failed, accounts } = await collectPostViews()
  console.log(`замерено постов в своих каналах: ${saved} (аккаунтов: ${accounts}, с ошибкой: ${failed})`)
}

async function report() {
  const s = (await q1<{ data: AppSettings }>('select data from app_settings where id = 1'))?.data
  if (!s) throw new Error('Нет настроек приложения')
  await sendNcViewsNow(s)
  console.log('отчёт отправлен')
}

async function channels() {
  const s = (await q1<{ data: AppSettings }>('select data from app_settings where id = 1'))?.data
  if (!s) throw new Error('Нет настроек приложения')
  await sendNcChannelsNow(s)
  console.log('обзор каналов отправлен')
}

const phases: Record<string, () => Promise<void>> = { collect, report, channels }
const phase = process.argv[2]
if (!phases[phase]) {
  console.error(`Фаза: ${Object.keys(phases).join(' | ')}`)
  process.exit(1)
}
phases[phase]()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('ERR', errorText(err))
    process.exit(1)
  })
