import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { cpus, freemem, tmpdir, totalmem } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { readCodex } from '../apps/server/src/discover'
import { Balancer } from '../apps/server/src/balancer'
import { resolveCli } from '../apps/server/src/cli'
import { resources, teamQuota } from '../apps/server/src/resources'
import { reportedCosts, reportedTokens } from '../packages/shared/src/resources'

vi.mock('../apps/server/src/discover', () => ({ readCodex:vi.fn() }))
vi.mock('../apps/server/src/cli', () => ({ resolveCli: vi.fn() }))
vi.mock('node:os', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:os')>()),
  cpus: vi.fn(),
  freemem: vi.fn(),
  totalmem: vi.fn(),
}))

it('samples all cores by elapsed busy time, reuses rapid reads and resets after sleep or counter changes', () => {
  const core = (user: number, idle: number, irq = 0) => ({
    model: 'test',
    speed: 0,
    times: { user, idle, irq, nice: 0, sys: 0 },
  })
  const clock = vi.spyOn(performance, 'now').mockReturnValue(0)
  try {
    vi.mocked(totalmem).mockReturnValue(400)
    vi.mocked(freemem).mockReturnValue(100)
    vi.mocked(cpus).mockReturnValue([core(10, 90), core(40, 60)])
    expect(resources()).toEqual({ cpuPercent: null, ramPercent: 75 })
    vi.mocked(cpus).mockReturnValue([core(20, 120), core(50, 95, 15)])
    clock.mockReturnValue(100)
    expect(resources().cpuPercent).toBeNull()
    clock.mockReturnValue(1000)
    expect(resources().cpuPercent).toBe(35)
    clock.mockReturnValue(2000)
    expect(resources().cpuPercent).toBeNull()
    vi.mocked(cpus).mockReturnValue([core(0, 130), core(60, 105, 15)])
    clock.mockReturnValue(3000)
    expect(resources().cpuPercent).toBeNull()
    vi.mocked(cpus).mockReturnValue([core(80, 140), core(70, 145, 15)])
    clock.mockReturnValue(30000)
    expect(resources().cpuPercent).toBeNull()
    expect(resolveCli).not.toHaveBeenCalled()
  } finally {
    clock.mockRestore()
  }
})

it('counts prior team passes once, preserving zero reports, missing usage and distinct thread totals', () => {
  const team = { leadId: 'lead', role: 'Lead', brief: '', index: 0, priorTokens: 7 }
  expect(
    reportedTokens([
      { team, usage: { scope: 'thread', inputTokens: 80, outputTokens: 20 } },
      { team, usage: { scope: 'turn', inputTokens: 10, outputTokens: 3 } },
      { team },
      { usage: { scope: 'turn', inputTokens: 0, outputTokens: 0 } },
      {},
    ]),
  ).toEqual({
    tokens: { thread: 100n, turn: 27n },
    reports: { thread: 1, turn: 3 },
    missing: 2,
    earlier: 14n,
  })
})

it('sums only finite reported costs by scope and never treats missing costs as zero', () => {
  const team = { leadId: 'lead', role: 'Lead', brief: '', index: 0, priorTokens: 7 }
  expect(
    reportedCosts([
      { team, usage: { scope: 'thread', inputTokens: 80, outputTokens: 20, costUsd: 1.25 } },
      { team, usage: { scope: 'turn', inputTokens: 10, outputTokens: 3, costUsd: 0.02 } },
      { team, usage: { scope: 'turn', inputTokens: 4, outputTokens: 1 } },
      { usage: { scope: 'turn', inputTokens: 2, outputTokens: 2, costUsd: 0 } },
      { usage: { scope: 'thread', inputTokens: 5, outputTokens: 5, costUsd: -1 } },
      { usage: { scope: 'turn', inputTokens: 1, outputTokens: 1, costUsd: Number.NaN } },
      { usage: { scope: 'turn', inputTokens: 1, outputTokens: 1, costUsd: Number.POSITIVE_INFINITY } },
      { team },
      {},
    ]),
  ).toEqual({
    costs: { thread: 1.25, turn: 0.02 },
    reports: { thread: 1, turn: 1 },
    missing: 7,
    discarded: 3,
  })
  expect(
    reportedCosts([
      { usage: { scope: 'turn', inputTokens: 1, outputTokens: 1 } },
      { usage: { scope: 'thread', inputTokens: 8, outputTokens: 2, costUsd: 0 } },
      {},
    ]),
  ).toEqual({
    costs: {},
    reports: { thread: 0, turn: 0 },
    missing: 3,
    discarded: 0,
  })
})

it('only exposes reported quota windows and never consults the pool in direct mode', async () => {
  const pool = new Balancer('mock')
  const list = vi.spyOn(pool, 'list').mockResolvedValue({
    server: 'private',
    mode: 'auto',
    preferred: null,
    accounts: [
      {
        accountId: 'a',
        displayName: 'secret',
        planType: 'secret',
        status: 'active',
        primaryRemainingPercent: 25,
      },
      {
        accountId: 'b',
        displayName: 'secret',
        planType: 'secret',
        status: 'paused',
        primaryRemainingPercent: 95,
      },
    ],
  })
  vi.mocked(readCodex).mockResolvedValueOnce({rateLimitsByLimitId:{codex:{primary:{usedPercent:42, windowDurationMins:300}, planType:'private'}}})
  expect(await teamQuota('codex', pool)).toEqual({source:'codex', windows:[{usedPercent:42, minutes:300}]})
  expect(readCodex).toHaveBeenCalledWith(expect.any(String),'account/rateLimits/read')
  vi.mocked(readCodex).mockRejectedValueOnce(new Error('private'))
  expect(await teamQuota('codex', pool)).toEqual({source:'unavailable'})
  expect(await teamQuota('opencode', pool)).toEqual({ source: 'unsupported' })
  expect(list).not.toHaveBeenCalled()
  await pool.select('auto', null)
  expect(await teamQuota('codex', pool)).toEqual({ source: 'codex-lb', primaryRemainingPercent: 25 })
  list.mockRejectedValue(new Error('private'))
  expect(await teamQuota('codex', pool)).toEqual({ source: 'unavailable' })
})

it.skipIf(process.platform === 'win32')(
  'accepts only valid plan usage from a bounded Grok check in an isolated directory',
  async () => {
    const folder = await mkdtemp(join(tmpdir(), 'synapse-quota-test-'))
    const file = join(folder, 'grok test')
    const pool = new Balancer('')
    vi.mocked(resolveCli).mockReturnValue(file)
    const check = async (body: string) => {
      await writeFile(
        file,
        `#!/usr/bin/env node
if (process.argv.slice(2).join(' ') !== 'usage --json' || !require('node:path').basename(process.cwd()).startsWith('synapse-quota-')) process.exit(1)
${body}
`,
        { mode: 0o700 },
      )
      return teamQuota('grok', pool)
    }
    try {
      const resetsAt = '2026-03-16T21:15:00Z'
      const result = await check(
        `console.log(JSON.stringify({ status:'ok', usedPercent:14.5, period:'weekly', resetsAt:'${resetsAt}', plan:'private', payAsYouGo:{key:'secret'} }))`,
      )
      expect(result).toEqual({
        source: 'grok',
        usedPercent: 14.5,
        period: 'weekly',
        resetsAt: Date.parse(resetsAt),
      })
      expect(resolveCli).toHaveBeenCalledWith('grok')
      for (const body of [
        `console.log(JSON.stringify({status:'ok', usedPercent:101}))`,
        `console.log(JSON.stringify({status:'ok', usedPercent:22, partialFailure:'private'}))`,
        "console.error('private'); process.exit(1)",
        "console.log('private')",
        "console.log(JSON.stringify({status:'ok',usedPercent:7,data:'x'.repeat(70000)}))",
      ]) {
        expect(await check(body)).toEqual({ source: 'unavailable' })
      }
    } finally {
      vi.mocked(resolveCli).mockReset()
      await rm(folder, { recursive: true, force: true })
    }
  },
)
