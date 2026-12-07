import { cpus, freemem, loadavg, totalmem } from 'node:os'
import { getHeapStatistics } from 'node:v8'
import type { WorkerResources } from '../lib/api/service'

const MB = 1024 * 1024
const toMb = (bytes: number) => Math.round(bytes / MB)

let lastCpu = process.cpuUsage()
let lastAt = process.hrtime.bigint()
/** RSS before any Telegram account was connected — the fixed cost of the worker itself. */
let baselineRss: number | null = null

/** Sampled on every heartbeat; CPU is the share of one core used since the previous sample. */
export function sampleResources(connectedAccounts: number): WorkerResources {
  const mem = process.memoryUsage()
  if (connectedAccounts === 0 && (baselineRss === null || mem.rss < baselineRss)) baselineRss = mem.rss

  const now = process.hrtime.bigint()
  const cpu = process.cpuUsage(lastCpu)
  const elapsedUs = Number(now - lastAt) / 1000
  lastCpu = process.cpuUsage()
  lastAt = now

  const perAccount = connectedAccounts > 0 && baselineRss !== null ? Math.max(0, mem.rss - baselineRss) / connectedAccounts : null
  return {
    sampledAt: new Date().toISOString(),
    rssMb: toMb(mem.rss),
    heapUsedMb: toMb(mem.heapUsed),
    heapLimitMb: toMb(getHeapStatistics().heap_size_limit),
    baselineRssMb: baselineRss === null ? null : toMb(baselineRss),
    perAccountMb: perAccount === null ? null : Math.round((perAccount / MB) * 10) / 10,
    cpuPercent: elapsedUs > 0 ? Math.round(((cpu.user + cpu.system) / elapsedUs) * 1000) / 10 : 0,
    hostCores: cpus().length,
    hostLoad1: Math.round(loadavg()[0] * 100) / 100,
    hostTotalMb: toMb(totalmem()),
    hostFreeMb: toMb(freemem()),
    nodeVersion: process.version,
  }
}
