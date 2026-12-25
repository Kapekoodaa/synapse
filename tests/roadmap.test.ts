import { execFileSync } from 'node:child_process'
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { it, expect, vi, beforeEach, afterEach } from 'vitest'
import { backupProfile, restoreProfile } from '../apps/server/src/backup'
import { Store } from '../apps/server/src/store'
import { Runs } from '../apps/server/src/runs'
import { Roadmaps, roadmapPlan } from '../apps/server/src/roadmaps'
import { runCli } from '../apps/server/src/cli'
import { readySteps, type Roadmap } from '../packages/shared/src/roadmap'

vi.mock('../apps/server/src/cli', () => ({ runCli: vi.fn() }))
const step = (text: string, after: number[] = []) => ({ text, after, tests: false, checkpoint: false })
const plan = roadmapPlan.parse({
  goal: 'Build a tool',
  steps: [step('One'), step('Two'), step('Three', [1, 2])],
  provider: 'grok',
  model: 'grok-4.7',
  capacity: 4,
  runChecks: false,
  autoApply: false,
  tokenBudget: 0,
  runtimeMinutes: 3,
  repairLimit: 0,
})
let home: string, root: string, project: string, store: Store, runs: Runs, maps: Roadmaps
function open() {
  store = new Store(join(home, 'profile'))
  runs = new Runs(store, () => {})
  maps = new Roadmaps(store, runs, () => {}, new Set())
}
async function close() {
  await maps.close()
  await runs.close()
  store.db.close()
}
async function finish() {
  await vi.waitFor(() => expect(maps.get(project)?.status).not.toBe('running'), { timeout: 40000 })
  return maps.get(project)!
}
const command = (action: 'resume' | 'pause' | 'cancel', m: Roadmap) =>
  maps.command(project, { action, id: m.id, revision: m.revision, confirm: true })
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'synapse-roadmap-'))
  root = join(home, 'source')
  await mkdir(root)
  const git = (...args: string[]) =>
    execFileSync(
      'git',
      ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', ...args],
      { cwd: root },
    )
  git('init', '-q')
  git('config', 'core.autocrlf', 'false')
  await writeFile(join(root, 'readme.txt'), 'base\n')
  git('add', '.')
  git('commit', '-qm', 'Initial')
  open()
  project = store.addProject({
    name: 'Test',
    root,
    vault: '',
    description: '',
    remote: '',
    remotePath: '',
  }).id
  vi.mocked(runCli)
    .mockReset()
    .mockImplementation(async (job) => {
      const role = job.session.team!.role
      const index = store.session(job.session.team!.leadId).team!.roadmap!.step
      job.hooks.identify(job.session.id)
      job.hooks.usage?.({ scope: 'turn', inputTokens: 3, outputTokens: 1 })
      if (role === 'Builder') {
        if (index === 3) {
          for (const n of [1, 2])
            expect(await readFile(join(job.project.root, n + '.ts'), 'utf8')).toMatch(/^done\r?\n$/)
        }
        await writeFile(join(job.project.root, index + '.ts'), 'done\n')
      }
      job.hooks.message(role === 'Reviewer' ? 'APPROVED\nRead the patch.' : 'Step ' + index)
    })
})
afterEach(async () => {
  await close()
  await rm(home, { recursive: true, force: true })
})
it('enforces explicit opt-in, acyclic dependencies and a peak provider turn limit', () => {
  expect(roadmapPlan.safeParse({ ...plan, autoApply: true }).success).toBe(false)
  expect(roadmapPlan.safeParse({ ...plan, steps: [step('Cycle', [1])] }).success).toBe(false)
  expect(roadmapPlan.safeParse({ ...plan, capacity: 13 }).success).toBe(false)
  const steps = plan.steps.map((s) => ({ ...s, state: 'pending' as const }))
  expect(readySteps(steps, 3)).toEqual([0])
  expect(readySteps(steps, 12)).toEqual([0, 1])
})
it.each(['true', 'false'])(
  'integrates parallel steps, restarts and applies the reviewed revision with core.autocrlf=%s',
  async (crlf) => {
    execFileSync('git', ['config', 'core.autocrlf', crlf], { cwd: root })
    await maps.command(project, {
      action: 'start',
      confirm: true,
      plan: { ...plan, steps: plan.steps.map((s, i) => ({ ...s, checkpoint: i === 1 })) },
    })
    const gate = await finish()
    expect(gate.message).toMatch(/Approval checkpoint/)
    expect(gate.steps.map((s) => s.state)).toEqual(['integrated', 'integrated', 'pending'])
    await close()
    open()
    await command('resume', gate)
    const ready = await finish()
    expect(ready.status, ready.message).toBe('ready')
    expect(ready.tokens).toBeGreaterThan(0)
    expect(vi.mocked(runCli).mock.calls.filter(([j]) => j.session.team?.role === 'Builder')).toHaveLength(3)
    await expect(readFile(join(root, '1.ts'))).rejects.toMatchObject({ code: 'ENOENT' })
    const copy = join(home, 'restored')
    restoreProfile(backupProfile(store), copy)
    const restored = new Store(copy)
    try {
      expect(restored.session(ready.steps[0].leadId!).team?.roadmap?.id).toBe(ready.id)
      expect(
        restored.db.prepare("SELECT name FROM sqlite_master WHERE name='roadmaps'").get(),
      ).toBeUndefined()
    } finally {
      restored.db.close()
    }
    const result = await maps.review(ready)
    const apply = {
      action: 'apply' as const,
      confirm: true as const,
      id: ready.id,
      revision: ready.revision,
      applyRevision: result.applyRevision!,
    }
    await expect(maps.command(project, { ...apply, applyRevision: 'a'.repeat(64) })).rejects.toThrow(
      /Refresh/,
    )
    await maps.command(project, apply)
    for (const n of [1, 2, 3]) expect(await readFile(join(root, n + '.ts'), 'utf8')).toMatch(/^done\r?\n$/)
    expect(maps.get(project)?.status).toBe('applied')
  },
  50000,
)
it('stops active work and rejects stale commands', async () => {
  vi.mocked(runCli).mockImplementation(
    async (job) =>
      new Promise<void>((resolve) => job.signal.addEventListener('abort', () => resolve(), { once: true })),
  )
  await maps.command(project, { action: 'start', confirm: true, plan })
  await vi.waitFor(() => expect(vi.mocked(runCli)).toHaveBeenCalled())
  const live = maps.get(project)!
  await command('pause', live)
  expect(maps.get(project)?.status).toBe('paused')
  await expect(command('resume', live)).rejects.toThrow(/changed/)
  await command('cancel', maps.get(project)!)
  expect(maps.get(project)?.status).toBe('cancelled')
})
it('stops at a reported token boundary before integrating or dispatching dependents', async () => {
  await maps.command(project, { action: 'start', confirm: true, plan: { ...plan, tokenBudget: 1 } })
  const paused = await finish()
  expect(paused.message).toMatch(/token limit/)
  expect(paused.status).toBe('paused')
  expect(paused.steps.some((s) => s.state === 'running')).toBe(false)
  expect(paused.steps[2].leadId).toBeUndefined()
  expect(paused.snapshot).toBeUndefined()
}, 20000)
it('rejects unsafe custom check syntax', () => {
  for (const custom of ['node foo;ls', 'node /etc/passwd', 'bash x', 'python3 ../test.py', 'node x | cat']) {
    expect(roadmapPlan.safeParse({ ...plan, runChecks: true, checksToRun: ['custom'], custom }).success).toBe(
      false,
    )
  }
})
it.each([true, false])(
  'requires manual Apply at a final checkpoint (%s) even with opt-in',
  async (checkpoint) => {
    const verify = await import('../apps/server/src/milestoneChecks')
    const check = vi
      .spyOn(verify, 'verifySelection')
      .mockResolvedValue({ status: 'passed', summary: 'Test check passed' })
    try {
      await maps.command(project, {
        action: 'start',
        confirm: true,
        plan: {
          ...plan,
          steps: [{ ...step('One'), checkpoint }],
          runChecks: true,
          checksToRun: ['typescript'],
          autoApply: true,
        },
      })
      const result = await finish()
      expect(result.status, result.message).toBe(checkpoint ? 'ready' : 'applied')
      expect(check.mock.calls.length).toBeGreaterThanOrEqual(2)
      if (checkpoint) await expect(readFile(join(root, '1.ts'))).rejects.toMatchObject({ code: 'ENOENT' })
      else expect(await readFile(join(root, '1.ts'), 'utf8')).toMatch(/^done\r?\n$/)
    } finally {
      check.mockRestore()
    }
  },
  30000,
)
it('holds approved patches outside the project when combined checks fail', async () => {
  const verify = await import('../apps/server/src/milestoneChecks')
  const check = vi
    .spyOn(verify, 'verifySelection')
    .mockResolvedValueOnce({ status: 'passed', summary: 'Individual check passed' })
    .mockResolvedValueOnce({ status: 'failed', summary: 'Combined regression' })
    .mockResolvedValue({ status: 'passed', summary: 'Combined check passed' })
  try {
    await maps.command(project, {
      action: 'start',
      confirm: true,
      plan: { ...plan, steps: [step('One')], runChecks: true, checksToRun: ['typescript'], autoApply: true },
    })
    const paused = await finish()
    expect(paused.status).toBe('paused')
    expect(paused.message).toMatch(/Combined regression/)
    await expect(readFile(join(root, '1.ts'))).rejects.toMatchObject({ code: 'ENOENT' })
    await command('resume', paused)
    expect((await finish()).status).toBe('applied')
    expect(vi.mocked(runCli).mock.calls.filter(([j]) => j.session.team?.role === 'Builder')).toHaveLength(1)
  } finally {
    check.mockRestore()
  }
}, 30000)

it('stops within the lead turn before workers dispatch and renews only on resume',async()=>{
  await maps.command(project,{action:'start',confirm:true,plan:{...plan,steps:[step('One')],tokenBudget:4}})
  const paused=await finish()
  expect(paused.status).toBe('paused')
  expect(paused.tokens).toBe(4)
  expect(paused.runStartTokens).toBe(0)
  expect(vi.mocked(runCli)).toHaveBeenCalledTimes(1)
  expect(vi.mocked(runCli).mock.calls[0][0].remainingTokens).toBe(4)
  await command('resume',paused)
  const next=await finish()
  expect(next.runStartTokens).toBe(4)
  expect(next.tokens).toBeGreaterThanOrEqual(8)
},30000)
