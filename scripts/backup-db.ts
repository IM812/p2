import path from 'node:path'
import { createDbBackup } from '../lib/server/backup'

function parseArgs() {
  const args = process.argv.slice(2)
  const outIndex = args.indexOf('--out')
  return {
    full: args.includes('--full'),
    outDir: path.resolve(outIndex >= 0 ? (args[outIndex + 1] ?? 'backup-out') : 'backup-out'),
  }
}

async function main() {
  const { full, outDir } = parseArgs()
  const result = await createDbBackup({ outDir, full, log: (line) => console.log(line) })
  console.log(`\nDone: ${outDir}`)
  if (result.skippedBulkTables.length > 0) console.log(`Skipped bulk tables (use --full to include): ${result.skippedBulkTables.join(', ')}`)
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
