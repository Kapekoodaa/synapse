import { execFile } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { cpus, freemem, tmpdir, totalmem, type CpuInfo } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { z } from 'zod'
import type { Provider } from '../../../packages/shared/src/model'
import type { HostResources, Quota } from '../../../packages/shared/src/resources'
import { chooseAccount, type Balancer } from './balancer'
import { resolveCli } from './cli'
import { readCodex } from './discover'

let previous: { at: number; cores: CpuInfo[]; result: HostResources } | undefined

function cpuPercent(before: CpuInfo[], after: CpuInfo[]) {
  if (before.length !== after.length) return null
  let busy = 0,
    idle = 0
  for (const [i, core] of after.entries()) {
    for (const key of ['user', 'nice', 'sys', 'irq', 'idle'] as const) {
      const ms = core.times[key] - before[i].times[key]
      if (!Number.isFinite(ms) || ms < 0) return null
      if (key === 'idle') idle += ms
      else busy += ms
    }
  }
  return busy + idle ? Math.round((100 * busy) / (busy + idle)) : null
}

// Share adjacent samples across windows. After a long gap, start a new
// baseline so time spent with the wall closed does not affect the reading.
export function resources(): HostResources {
  const at = performance.now()
  if (previous && at - previous.at < 500) return previous.result
  const cores = cpus()
  const total = totalmem(),
    free = freemem()
  const result = {
    cpuPercent: previous && at - previous.at < 15_000 ? cpuPercent(previous.cores, cores) : null,
    ramPercent: total > 0 && free >= 0 && free <= total ? Math.round((100 * (total - free)) / total) : null,
  }
  previous = { at, cores, result }
  return result
}

const execute = promisify(execFile)
const grokUsage = z.object({
  status: z.literal('ok'),
  partialFailure: z.null().optional(),
  usedPercent: z.number().min(0).max(100),
  period: z.enum(['daily', 'weekly', 'monthly']).optional().catch(undefined),
  resetsAt: z.iso.datetime({ offset: true }).optional().catch(undefined),
})

async function grokQuota(): Promise<Quota> {
  const file = resolveCli('grok')
  if (!file) return { source: 'unavailable' }
  const cwd = await mkdtemp(join(tmpdir(), 'synapse-quota-'))
  try {
    const { stdout } = await execute(file, ['usage', '--json'], {
      cwd,
      shell: false,
      windowsHide: true,
      timeout: 25_000,
      killSignal: 'SIGKILL',
      maxBuffer: 64 * 1024,
    })
    const { usedPercent, period, resetsAt } = grokUsage.parse(JSON.parse(stdout))
    return { source: 'grok', usedPercent, period, resetsAt: resetsAt ? Date.parse(resetsAt) : undefined }
  } finally {
    await rm(cwd, { force: true, recursive: true })
  }
}

async function codexQuota(): Promise<Quota> {
  const cwd = await mkdtemp(join(tmpdir(), 'synapse-quota-'))
  try {
    const data = await readCodex(cwd, 'account/rateLimits/read')
    const window = z.object({
      usedPercent: z.number().min(0).max(100),
      windowDurationMins: z.number().int().positive().nullish(),
      resetsAt: z.number().int().positive().max(8640000000000).nullish(),
    }).nullish()
    const limits = z.object({ primary: window, secondary: window })
    const response = z.object({
      rateLimitsByLimitId: z.object({ codex: limits.optional() }).nullish(),
      rateLimits: limits.optional(),
    }).parse(data)
    const row = response.rateLimitsByLimitId?.codex ?? response.rateLimits
    const windows = [row?.primary, row?.secondary].flatMap(w => w ? [{
      usedPercent: w.usedPercent, minutes: w.windowDurationMins ?? undefined, reset: w.resetsAt ?? undefined,
    }] : [])
    return windows.length ? { source: 'codex', windows } : { source: 'unavailable' }
  } finally {
    await rm(cwd, { force: true, recursive: true })
  }
}

// Only called by the explicit quota action. Never return account metadata,
// provider output or exceptions (execFile errors can include raw stderr).
export async function teamQuota(provider: Provider, balancer: Balancer): Promise<Quota> {
  try {
    if (provider === 'grok') return await grokQuota()
    if (provider !== 'codex') return { source: 'unsupported' }
    if (!balancer.configured || balancer.routing === 'direct') return await codexQuota()
    const { mode, accounts, preferred } = await balancer.list()
    if (mode === 'direct') return await codexQuota()
    const row = chooseAccount(accounts, preferred)
    const primaryRemainingPercent = row.primaryRemainingPercent ?? undefined
    const secondaryRemainingPercent = row.secondaryRemainingPercent ?? undefined
    if (primaryRemainingPercent == null && secondaryRemainingPercent == null) return { source: 'unavailable' }
    return { source: 'codex-lb', primaryRemainingPercent, secondaryRemainingPercent }
  } catch {
    return { source: 'unavailable' }
  }
}
