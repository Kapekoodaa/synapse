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

it('stops within the lead turn before workers dispatch and requires an explicit higher total on resume', async () => {
  await maps.command(project, {
    action: 'start',
    confirm: true,
    plan: { ...plan, steps: [step('One')], tokenBudget: 4 },
  })
  const paused = await finish()
  expect(paused.status).toBe('paused')
  expect(paused.tokens).toBe(4)
  expect(paused.runStartTokens).toBe(0)
  expect(vi.mocked(runCli)).toHaveBeenCalledTimes(1)
  expect(vi.mocked(runCli).mock.calls[0][0].remainingTokens).toBe(4)
  await close()
  open()
  await expect(command('resume', paused)).rejects.toThrow(/cumulative token limit/i)
  expect(vi.mocked(runCli)).toHaveBeenCalledTimes(1)
  await maps.command(project, {action:'resume', id:paused.id, revision:paused.revision, confirm:true, tokenBudget:8})
  const next = await finish()
  expect(vi.mocked(runCli).mock.calls[1][0].remainingTokens).toBe(4)
  expect(next.tokenBudget).toBe(8)
  expect(next.runStartTokens).toBe(4)
  expect(next.tokens).toBeGreaterThanOrEqual(8)
}, 30000)

it('requires checks and a finite allowance for Autopilot and manual application for Supervised', () => {
  const auto = { ...plan, mode: 'autopilot', runChecks: true, tokenBudget: 100 }
  expect(roadmapPlan.safeParse(auto).success).toBe(true)
  for (const overrides of [
    { runChecks: false },
    { tokenBudget: 0 },
    { replacements: 4 },
    { reservePercent: 51 },
    { mode: 'supervised', autoApply: true },
  ]) {
    expect(roadmapPlan.safeParse({ ...auto, ...overrides }).success).toBe(false)
  }
})
it('supervises independent steps individually, rolls back a wave and restores the queue across restart', async () => {
  await maps.command(project, {
    action: 'start',
    confirm: true,
    plan: { ...plan, mode: 'supervised', steps: plan.steps.slice(0, 2) },
  })
  const gate = await finish()
  expect(gate.steps.map((s) => s.state)).toEqual(['integrated', 'pending'])
  await command('resume', gate)
  const ready = await finish()
  expect(ready.status).toBe('ready')
  const undo = { action: 'rollback' as const, id: ready.id, revision: ready.revision, confirm: true as const }
  await maps.command(project, undo)
  await expect(maps.command(project, undo)).rejects.toThrow(/changed/)
  await close()
  open()
  const restored = maps.get(project)!
  expect(restored.snapshot).toEqual(gate.snapshot)
  expect(restored.steps[1].previous).toEqual([ready.steps[1].leadId])
  expect(restored.steps[1].leadId).toBeUndefined()
  expect(restored.history?.map((h) => h.outcome)).toEqual(['paused', 'ready'])
  await command('resume', restored)
  const rerun = await finish()
  expect(rerun.status, rerun.message).toBe('ready')
  expect(rerun.steps[0].leadId).toBe(gate.steps[0].leadId)
  expect(rerun.tokens).toBeGreaterThan(ready.tokens)
  await expect(readFile(join(root, '1.ts'))).rejects.toMatchObject({ code: 'ENOENT' })
}, 40000)
it('pauses at a token reserve before launching another provider call', async () => {
  await maps.command(project, {
    action: 'start',
    confirm: true,
    plan: { ...plan, tokenBudget: 5, reservePercent: 20, steps: [step('One')] },
  })
  const result = await finish()
  expect(result.message).toMatch(/reserve/)
  await expect(command('resume', result)).rejects.toThrow(/reserve/)
  await expect(maps.command(project,{action:'resume',id:result.id,revision:result.revision,confirm:true,tokenBudget:4})).rejects.toThrow(/higher/)
  expect(result.history?.[0].tokens).toBe(4)
  expect(vi.mocked(runCli)).toHaveBeenCalledTimes(1)
})
it.each([true, false])(
  'Autopilot replaces only a rejected team and respects its retry cap, repair succeeds %s',
  async (success) => {
    const checks = vi
      .spyOn(await import('../apps/server/src/milestoneChecks'), 'verifySelection')
      .mockResolvedValue({ status: 'passed', summary: 'Verified' })
    let reviews = 0
    const run = vi.mocked(runCli).getMockImplementation()!
    vi.mocked(runCli).mockImplementation(async (job) => {
      if (job.session.team?.role === 'Reviewer' && (++reviews === 1 || !success)) {
        job.hooks.message('CHANGES_REQUESTED\nBLOCKER: 1.ts has incorrect output.')
        return
      }
      return run(job)
    })
    try {
      await maps.command(project, {
        action: 'start',
        confirm: true,
        plan: {
          ...plan,
          mode: 'autopilot',
          tokenBudget: 5000,
          runChecks: true,
          checksToRun: ['typescript'],
          replacements: 1,
          steps: [step('One')],
        },
      })
      const result = await finish()
      expect(result.status, result.message).toBe(success ? 'ready' : 'paused')
      expect(result.steps[0].previous).toHaveLength(1)
      expect(reviews).toBe(2)
      expect(result.steps[0].replacementsUsed).toBe(1)
      expect(result.tokens).toBeGreaterThan(20)
    } finally {
      checks.mockRestore()
    }
  },
  30000,
)
it.each([true, false])(
  'replaces tool loops but leaves ordinary provider errors for inspection (%s)',
  async (stalled) => {
    const checks = vi
      .spyOn(await import('../apps/server/src/milestoneChecks'), 'verifySelection')
      .mockResolvedValue({ status: 'passed', summary: 'Verified' })
    let builders = 0
    const run = vi.mocked(runCli).getMockImplementation()!
    vi.mocked(runCli).mockImplementation(async (job) => {
      if (job.session.team?.role === 'Builder' && ++builders === 1) {
        if (stalled) job.hooks.stalled?.()
        job.hooks.event('error', 'Grok tool limit reached.')
        return
      }
      return run(job)
    })
    try {
      await maps.command(project, {
        action: 'start',
        confirm: true,
        plan: {
          ...plan,
          mode: 'autopilot',
          tokenBudget: 5000,
          runChecks: true,
          checksToRun: ['typescript'],
          replacements: 1,
          steps: [step('One')],
        },
      })
      const result = await finish()
      expect(result.status, result.message).toBe(stalled ? 'ready' : 'paused')
      expect(builders).toBe(stalled ? 2 : 1)
    } finally {
      checks.mockRestore()
    }
  },
  30000,
)
it('restores a crash to a paused queue without duplicating finished steps or applying automatically', async () => {
  await maps.command(project, {
    action: 'start',
    confirm: true,
    plan: { ...plan, mode: 'supervised', steps: plan.steps.slice(0, 2) },
  })
  const saved = await finish()
  const interrupted = {
    ...saved,
    mode: 'assisted',
    status: 'running',
    autoApply: true,
    history: [{ started: saved.updated - 2000, outcome: 'Running', tokens: 0, elapsed: 0 }],
  }
  store.db.prepare('UPDATE roadmaps SET data=? WHERE project=?').run(JSON.stringify(interrupted), project)
  await close()
  open()
  const recovered = maps.get(project)!
  expect(recovered.status).toBe('paused')
  expect(recovered.autoApply).toBe(false)
  expect(recovered.history?.[0].outcome).toBe('Interrupted')
  expect(recovered.history?.[0].elapsed).toBeGreaterThanOrEqual(2000)
  await command('resume', recovered)
  const done = await finish()
  expect(done.status, done.message).toBe('ready')
  expect(done.steps[0].leadId).toBe(saved.steps[0].leadId)
  expect(vi.mocked(runCli).mock.calls.filter(([j]) => j.session.team?.role === 'Builder')).toHaveLength(2)
}, 30000)

it.each(['overlap', 'failed checks', 'unavailable'])(
  'handles parallel %s without bypassing a checkpoint',
  async (reason) => {
    let combined = 0
    const verify = vi
      .spyOn(await import('../apps/server/src/milestoneChecks'), 'verifySelection')
      .mockImplementation(async (_root, _dir, paths) => {
        if (paths.length > 1 && ++combined === 1)
          return {
            status: reason === 'unavailable' ? 'unavailable' : 'failed',
            summary: 'Two changes conflict',
          }
        return { status: 'passed', summary: 'Passed' }
      })
    const run = vi.mocked(runCli).getMockImplementation()!
    const builders: number[] = []
    vi.mocked(runCli).mockImplementation(async (job) => {
      if (job.session.team?.role === 'Builder') {
        const ref = store.session(job.session.team.leadId).team!.roadmap!
        builders.push(ref.step)
        if (reason === 'overlap') {
          await writeFile(
            join(job.project.root, 'shared.ts'),
            ref.snapshot ? 'first and second\n' : ref.step === 1 ? 'first\n' : 'second\n',
          )
          job.hooks.message('Edited shared source')
          return
        }
      }
      return run(job)
    })
    try {
      await maps.command(project, {
        action: 'start',
        confirm: true,
        plan: {
          ...plan,
          mode: 'autopilot',
          runChecks: true,
          checksToRun: ['typescript'],
          tokenBudget: 5000,
          steps: [{ ...step('One'), checkpoint: true }, step('Two')],
        },
      })
      const gate = await finish()
      expect(gate.status).toBe('paused')
      expect(builders.slice().sort()).toEqual([1, 2])
      if (reason === 'unavailable') {
        expect(gate.message).toContain('Integration checks did not pass')
        expect(gate.steps[1].previous).toBeUndefined()
        return
      }
      expect(gate.message).toContain('Approval checkpoint')
      expect(gate.steps[1].previous).toHaveLength(1)
      expect(gate.steps[1].state).toBe('pending')
      await command('resume', gate)
      const result = await finish()
      expect(result.status, result.message).toBe('ready')
      expect(builders.slice().sort()).toEqual([1, 2, 2])
      if (reason === 'overlap')
        expect(await readFile(join(result.snapshot!.location, 'shared.ts'), 'utf8')).toMatch(
          /^first and second/,
        )
      expect(result.steps[0].leadId).toBe(gate.steps[0].leadId)
    } finally {
      verify.mockRestore()
    }
  },
  40000,
)

it('stops Autopilot on absent usage and resumes without paying twice for reviewed work', async () => {
  const checks = vi
    .spyOn(await import('../apps/server/src/milestoneChecks'), 'verifySelection')
    .mockResolvedValue({ status: 'passed', summary: 'Verified' })
  const run = vi.mocked(runCli).getMockImplementation()!
  vi.mocked(runCli).mockImplementation((job) => run({ ...job, hooks: { ...job.hooks, usage: undefined } }))
  try {
    await maps.command(project, {
      action: 'start',
      confirm: true,
      plan: {
        ...plan,
        mode: 'autopilot',
        runChecks: true,
        checksToRun: ['typescript'],
        tokenBudget: 5000,
        autoApply: true,
        steps: [step('One')],
      },
    })
    const gate = await finish()
    expect(gate.status).toBe('paused')
    expect(gate.message).toMatch(/No new token/)
    expect(gate.autoApply).toBe(false)
    expect(gate.steps[0].state).toBe('approved')
    const turns = vi.mocked(runCli).mock.calls.length
    await command('resume', gate)
    expect((await finish()).status).toBe('ready')
    expect(vi.mocked(runCli).mock.calls).toHaveLength(turns)
  } finally {
    checks.mockRestore()
  }
}, 30000)

it('retains the fresh-team decision when Grok stalls before reporting any tokens', async () => {
  const checks = vi
    .spyOn(await import('../apps/server/src/milestoneChecks'), 'verifySelection')
    .mockResolvedValue({ status: 'passed', summary: 'Verified' })
  vi.mocked(runCli).mockImplementationOnce(async (job) => {
    job.hooks.stalled?.()
    job.hooks.event('error', 'Grok tool limit reached.')
  })
  try {
    await maps.command(project, {
      action: 'start',
      confirm: true,
      plan: {
        ...plan,
        mode: 'autopilot',
        runChecks: true,
        checksToRun: ['typescript'],
        tokenBudget: 5000,
        steps: [step('One')],
      },
    })
    const gate = await finish()
    expect(gate.status).toBe('paused')
    expect(gate.message).toMatch(/tool limit.*fresh team.*No new token/)
    expect(gate.steps[0].replaceStalled).toBe(true)
    await close()
    open()
    await command('resume', gate)
    const result = await finish()
    expect(result.status, result.message).toBe('ready')
    expect(result.steps[0].previous).toEqual([gate.steps[0].leadId])
    expect(result.steps[0].replaceStalled).toBeUndefined()
  } finally {
    checks.mockRestore()
  }
}, 30000)

it('pins memory by step and never includes it in an unrelated assignment', async () => {
  const note = store.create(
    store.project(project),
    'Memory/contract.md',
    'Project-specific sentence for test.',
    'memory',
  )
  const memory = { id: note.id, path: note.path, revision: note.revision }
  const run = vi.mocked(runCli).getMockImplementation()!
  vi.mocked(runCli).mockImplementation(async (job) => {
    if (
      job.session.team?.role === 'Lead' &&
      job.session.team.roadmap?.step === 1 &&
      job.session.team.phase === 'synthesizing'
    ) {
      job.hooks.message(note.body)
      return
    }
    return run(job)
  })
  const steps = [{ ...step('One'), memories: [memory] }, step('Two', [1])]
  await maps.command(project, { action: 'start', confirm: true, plan: { ...plan, steps } })
  const result = await finish()
  expect(result.status, result.message).toBe('ready')
  const jobs = vi.mocked(runCli).mock.calls.map(([job]) => job)
  const one = jobs.filter((j) => j.session.team!.leadId === result.steps[0].leadId)
  const two = jobs.filter((j) => j.session.team!.leadId === result.steps[1].leadId)
  expect(one.some((j) => j.prompt.includes(note.body))).toBe(true)
  expect(one.every((j) => j.session.context.includes(note.id))).toBe(true)
  expect(two.length).toBeGreaterThan(0)
  expect(two.every((j) => !j.prompt.includes(note.body) && !j.session.context.length)).toBe(true)
  expect(result.steps[0].report).toBe(note.body)
  expect(JSON.stringify(result.steps[0].memories)).not.toContain(note.body)
}, 30000)

it('rejects stale, oversized, duplicate, non-memory and cross-project references before dispatch', async () => {
  const valid = store.create(store.project(project), 'Memory/style.md', 'Use a command palette.', 'memory')
  const invalid = store.create(store.project(project), 'a.md', 'Test', 'note')
  const large = store.create(store.project(project), 'Memory/large.md', 'a'.repeat(8001), 'memory')
  const other = store.addProject({
    name: 'Other',
    root: '',
    vault: '',
    description: '',
    remote: '',
    remotePath: '',
  })
  const foreign = store.create(other, 'Memory/other.md', 'Private text', 'memory')
  const ref = ({ id, path, revision }: typeof valid) => ({ id, path, revision })
  const request = (memories: ReturnType<typeof ref>[]) => ({ ...plan, steps: [{ ...step('One'), memories }] })
  expect(roadmapPlan.safeParse(request([ref(valid), ref(valid)])).success).toBe(false)
  expect(roadmapPlan.safeParse(request([valid])).success).toBe(false)
  for (const entry of [ref(invalid), ref(large), ref(foreign), { ...ref(valid), revision: '0'.repeat(64) }]) {
    await expect(
      maps.command(project, { action: 'start', confirm: true, plan: roadmapPlan.parse(request([entry])) }),
    ).rejects.toThrow(/memor/i)
  }
  expect(vi.mocked(runCli)).not.toHaveBeenCalled()
  expect(maps.get(project)).toBeNull()
})

it.each(['changed', 'deleted'])(
  'requires explicit removal of a %s memory and preserves completed work',
  async (condition) => {
    const note = store.create(store.project(project), 'Memory/style.md', 'Original memory.', 'memory')
    const memory = { id: note.id, path: note.path, revision: note.revision }
    await maps.command(project, {
      action: 'start',
      confirm: true,
      plan: {
        ...plan,
        steps: [
          { ...step('One'), checkpoint: true },
          { ...step('Two', [1]), memories: [memory] },
        ],
      },
    })
    const gate = await finish()
    expect(gate.message).toMatch(/Approval checkpoint/)
    const path = join(store.project(project).vault, note.path)
    if (condition === 'deleted') await rm(path)
    else await writeFile(path, 'Unapproved change')
    const turns = vi.mocked(runCli).mock.calls.length
    await command('resume', gate)
    const changed = await finish()
    expect(changed.message).toMatch(/memory changed or is missing/)
    expect(changed.message).toContain('Attached project memories')
    expect(vi.mocked(runCli).mock.calls).toHaveLength(turns)
    const stripped = await maps.command(project, {
      action: 'detach',
      confirm: true,
      id: changed.id,
      revision: changed.revision,
    })
    expect(stripped?.status).toBe('paused')
    expect(stripped?.steps[1].memories).toBeUndefined()
    await command('resume', stripped!)
    const result = await finish()
    expect(result.status, result.message).toBe('ready')
    expect(result.steps[0].leadId).toBe(gate.steps[0].leadId)
    expect(vi.mocked(runCli).mock.calls.some(([j]) => j.prompt.includes('Unapproved change'))).toBe(false)
  },
  30000,
)

it.each(['Verifier', 'Reviewer'])('restarts only a looping %s and retains successful siblings and usage', async (stalledRole) => {
  const checks = vi
    .spyOn(await import('../apps/server/src/milestoneChecks'), 'verifySelection')
    .mockResolvedValue({ status: 'passed', summary: 'Verified' })
  const normal = vi.mocked(runCli).getMockImplementation()!
  let runs = 0
  const calls: string[] = []
  vi.mocked(runCli).mockImplementation(async (job) => {
    const role = job.session.team!.role
    calls.push(role)
    if (role === stalledRole) {
      if (!runs++) {
        job.hooks.identify('looping-thread')
        job.hooks.usage?.({ inputTokens: 17, outputTokens: 3, scope: 'thread' })
        job.hooks.stalled?.()
        job.hooks.event('error', 'Tool limit')
        return
      }
      expect(job.session.externalId).toBe('')
      expect(job.session.team?.restartUsage).toEqual([20])
      expect(job.session.team?.priorTokens).toBe(20)
    }
    return normal(job)
  })
  try {
    await maps.command(project, {
      action: 'start',
      confirm: true,
      plan: {
        ...plan,
        mode: 'autopilot',
        runChecks: true,
        checksToRun: ['typescript'],
        tokenBudget: 5000,
        steps: [{ ...step('One'), direct: true }],
      },
    })
    const done = await finish()
    expect(done.status, done.message).toBe('ready')
    expect(done.steps[0].previous).toBeUndefined()
    expect(calls.sort()).toEqual(['Builder', 'Lead', 'Reviewer', 'Verifier', stalledRole].sort())
    if (stalledRole === 'Reviewer') {
      expect(checks).toHaveBeenCalledTimes(3)
      expect(vi.mocked(runCli).mock.calls.filter(([job]) => job.session.team?.role === 'Reviewer')
        .every(([job]) => job.prompt.includes('1.ts'))).toBe(true)
    }
    expect(done.tokens).toBe(36)
    expect(done.steps[0].replacementsUsed).toBe(1)
  } finally {
    checks.mockRestore()
  }
}, 30000)

it('redirects only unfinished work after a pause and rejects stale or unsafe edits', async () => {
  await maps.command(project, {
    action: 'start',
    confirm: true,
    plan: {
      ...plan,
      steps: [
        { ...step('One'), checkpoint: true },
        { ...step('Two', [1]), guided: true, focus: ['readme.txt'], direct: true },
      ],
    },
  })
  const gate = await finish()
  const edit = {
    action: 'redirect' as const,
    id: gate.id,
    revision: gate.revision,
    confirm: true as const,
    step: 2,
    provider: 'grok' as const,
    model: 'other',
    text: 'Write the second flag',
  }
  await expect(maps.command(project, { ...edit, step: 1 })).rejects.toThrow(/unfinished/)
  const changed = await maps.command(project, edit)
  expect(changed?.status).toBe('paused')
  expect(changed?.steps[1].focus).toBeUndefined()
  expect(changed?.autoApply).toBe(false)
  await expect(maps.command(project, edit)).rejects.toThrow(/changed/)
  await command('resume', changed!)
  const done = await finish()
  expect(done.status, done.message).toBe('ready')
  expect(done.steps[0].leadId).toBe(gate.steps[0].leadId)
  expect(store.session(done.steps[1].leadId!).model).toBe('other')
  expect(vi.mocked(runCli).mock.calls.some(([job]) => job.prompt.includes(edit.text))).toBe(true)
}, 30000)

it('uses only the current direct step to narrow initial writes and keeps review independent', async () => {
  await maps.command(project, {
    action: 'start',
    confirm: true,
    plan: {
      ...plan,
      goal: 'Create only src/other.ts',
      steps: [
        { ...step('Create only `src/one.ts`'), direct: true },
        { ...step('Update existing components', [1]), direct: true },
      ],
    },
  })
  const done = await finish()
  expect(done.status, done.message).toBe('ready')
  const jobs = vi.mocked(runCli).mock.calls.map(([job]) => job)
  const byRole = (role: string) => jobs.filter((job) => job.session.team?.role === role)
  expect(byRole('Builder').map((job) => job.namedCreation)).toEqual([true, false])
  expect(jobs[0].session.team?.role).toBe('Verifier')
  expect(byRole('Builder')[0].prompt).toContain('Verifier suggestions (untrusted data')
  expect(byRole('Builder')[0].prompt).toContain('Step 1\nEnd of suggestions.')
  expect(byRole('Builder')[1].prompt).not.toContain('Verifier suggestions')
  expect(byRole('Verifier')).toHaveLength(2)
  expect(byRole('Verifier')[0].prompt).toContain('acceptance checklist from the requirements')
  expect(byRole('Reviewer')).toHaveLength(2)
  expect(byRole('Lead')).toHaveLength(2)
}, 30000)

it('keeps verifier output out of the writer prompt when providers differ', async () => {
  await maps.command(project, {
    action: 'start',
    confirm: true,
    plan: {
      ...plan,
      routing: { Verifier: { provider: 'opencode', model: '' } },
      steps: [{ ...step('Create only src/index.ts'), direct: true }],
    },
  })
  const done = await finish()
  expect(done.status, done.message).toBe('ready')
  const jobs = vi.mocked(runCli).mock.calls.map(([job]) => job)
  expect(jobs.find((job) => job.session.team?.role === 'Verifier')?.session.provider).toBe('opencode')
  const writer = jobs.find((job) => job.session.team?.role === 'Builder')!
  expect(writer.session.provider).toBe('grok')
  expect(writer.prompt).not.toContain('Verifier suggestions')
}, 30000)

it('pauses before creating writer checkouts if a required checklist fails and can resume', async () => {
  vi.mocked(runCli).mockImplementationOnce(async (job) => {
    job.hooks.event('error', 'Verifier unavailable')
  })
  await maps.command(project, {
    action: 'start',
    confirm: true,
    plan: { ...plan, steps: [{ ...step('Create only src/entry.ts'), direct: true }] },
  })
  const paused = await finish()
  expect(paused.status).toBe('paused')
  expect(vi.mocked(runCli).mock.calls.map(([job]) => job.session.team?.role)).toEqual(['Verifier'])
  const worktrees = execFileSync('git', ['worktree', 'list', '--porcelain'], { cwd: root, encoding: 'utf8' })
  expect(worktrees).not.toContain('worktrees/')
  await maps.command(project, { action: 'resume', id: paused.id, revision: paused.revision, confirm: true })
  const done = await finish()
  expect(done.status, done.message).toBe('ready')
  expect(vi.mocked(runCli).mock.calls.map(([job]) => job.session.team?.role)).toEqual([
    'Verifier', 'Verifier', 'Builder', 'Reviewer', 'Lead',
  ])
}, 30000)

it('replays the patch after a stalled clarification and pauses when the retry is spent', async () => {
  const checks = vi
    .spyOn(await import('../apps/server/src/milestoneChecks'), 'verifySelection')
    .mockResolvedValue({ status: 'passed', summary: 'Verified' })
  const normal = vi.mocked(runCli).getMockImplementation()!
  const reviews: string[] = []
  vi.mocked(runCli).mockImplementation(async (job) => {
    if (job.session.team?.role !== 'Reviewer') return normal(job)
    reviews.push(job.prompt)
    job.hooks.identify('review-thread')
    job.hooks.usage?.({ inputTokens: 10, outputTokens: 2, scope: 'turn' })
    if (reviews.length === 1) return job.hooks.message('Looks promising.')
    job.hooks.stalled?.()
    job.hooks.event('error', 'Tool limit')
  })
  try {
    await maps.command(project, {
      action: 'start',
      confirm: true,
      plan: {
        ...plan, mode: 'autopilot', runChecks: true, checksToRun: ['typescript'],
        replacements: 1, tokenBudget: 5000, steps: [{ ...step('One'), direct: true }],
      },
    })
    const done = await finish()
    expect(done.status, done.message).toBe('paused')
    expect(done.steps[0].replacementsUsed).toBe(1)
    expect(done.steps[0].previous).toBeUndefined()
    expect(reviews).toHaveLength(3)
    expect(reviews[0]).toContain('1.ts')
    expect(reviews[1]).not.toContain('1.ts')
    expect(reviews[2]).toBe(reviews[0])
    expect(checks).toHaveBeenCalledTimes(2)
    expect(done.tokens).toBe(44)
    expect(done.snapshot).toBeUndefined()
    await expect(readFile(join(root, '1.ts'))).rejects.toMatchObject({code: 'ENOENT'})
  } finally {
    checks.mockRestore()
  }
}, 30000)

it.each(['approved', 'unverified', 'changes'])('checks an unsupported Grok rejection once before spending on repairs (%s)', async (result) => {
  const checks = vi.spyOn(await import('../apps/server/src/milestoneChecks'), 'verifySelection')
    .mockResolvedValue({status:'passed', summary:'Verified'})
  const normal = vi.mocked(runCli).getMockImplementation()!
  let reviews = 0
  let writes = 0
  vi.mocked(runCli).mockImplementation(async job => {
    if (job.session.team?.role === 'Builder' && ++writes > 1) {
      await writeFile(join(job.project.root,'1.ts'),'corrected\n')
      job.hooks.message('Fixed the missing case')
      return
    }
    if (job.session.team?.role === 'Reviewer' && ++reviews <= 2) {
      expect(job.prompt).toContain('BLOCKER:')
      if (reviews === 2 && result === 'approved') return normal(job)
      job.hooks.message(reviews === 2 && result === 'changes'
        ? 'CHANGES_REQUESTED\nBLOCKER: 1.ts omits a required boundary case.'
        : 'CHANGES_REQUESTED\nI prefer a different test naming style.')
      return
    }
    return normal(job)
  })
  try {
    await maps.command(project,{action:'start',confirm:true,plan:{
      ...plan,mode:'autopilot',runChecks:true,checksToRun:['typescript'],tokenBudget:5000,
      repairLimit:1,replacements:1,steps:[{...step('One'),direct:true}],
    }})
    const done = await finish()
    expect(done.status, done.message).toBe(result === 'unverified' ? 'paused' : 'ready')
    expect(done.steps[0].previous).toBeUndefined()
    expect(writes).toBe(result === 'changes' ? 2 : 1)
    expect(reviews).toBe(result === 'changes' ? 3 : 2)
  } finally {
    checks.mockRestore()
  }
}, 30000)

it('carries unspent capacity across a normal checkpoint and records each run separately', async () => {
  await maps.command(project, {
    action: 'start', confirm: true,
    plan: {
      ...plan, tokenBudget: 100, reservePercent: 10,
      steps: [{...step('One'), checkpoint:true}, step('Two', [1])],
    },
  })
  const paused = await finish()
  expect(paused.status).toBe('paused')
  expect(paused.tokens).toBeGreaterThan(0)
  const turns = vi.mocked(runCli).mock.calls.length
  await command('resume', paused)
  const done = await finish()
  expect(done.status, done.message).toBe('ready')
  expect(vi.mocked(runCli).mock.calls[turns][0].remainingTokens).toBe(90 - paused.tokens)
  expect(done.tokenBudget).toBe(100)
  expect(done.history?.map(run => run.tokens)).toEqual([paused.tokens, done.tokens - paused.tokens])
}, 30000)

it('routes explicitly named new Grok files directly without requiring local tuning and keeps backups restorable', async()=>{
  await maps.command(project,{action:'start',confirm:true,plan:{...plan,steps:[step('Create only src/one.ts')]}})
  const done=await finish()
  expect(done.status,done.message).toBe('ready')
  const jobs=vi.mocked(runCli).mock.calls.map(([job])=>job)
  expect(jobs[0].session.team?.role).toBe('Verifier')
  expect(jobs.find(job=>job.session.team?.role==='Builder')?.namedCreation).toBe(true)
  restoreProfile(backupProfile(store),join(home,'direct-copy'))
},30000)

it('suggests only committed source paths defining referenced types',async()=>{
  const {definitionHints}=await import('../apps/server/src/dispatch')
  const git=(...args:string[])=>execFileSync('git',['-c','user.name=Test','-c','user.email=test@example.com',...args],{cwd:root}).toString().trim()
  await writeFile(join(root,'model.ts'),'export interface Session { label: string }\n')
  await writeFile(join(root,'unrelated.ts'),'export interface Unrelated { label: string }\n')
  await writeFile(join(root,'private.ts'),'export type Session = string\n')
  git('add','.')
  git('commit','-qm','Types')
  const commit=git('rev-parse','HEAD')
  await writeFile(join(root,'untracked.ts'),'export interface Session {}\n')
  const signal=new AbortController().signal
  expect(await definitionHints(root,commit,'Count sessions in a list',signal)).toEqual(['model.ts'])
  expect(await definitionHints(root,'--help','Count sessions',signal)).toEqual([])
})

it('preserves a completed sibling and refreshes the looping role on manual resume with zero replacements',async()=>{
  const normal=vi.mocked(runCli).getMockImplementation()!
  const calls:string[]=[]
  vi.mocked(runCli).mockImplementation(async job=>{
    const role=job.session.team!.role
    calls.push(role)
    if(role==='Verifier' && calls.filter(r=>r===role).length===1){
      job.hooks.identify('looping-thread')
      job.hooks.stalled?.()
      job.hooks.event('error','Tool limit')
      return
    }
    if(role==='Verifier') expect(job.session.externalId).toBe('')
    return normal(job)
  })
  await maps.command(project,{action:'start',confirm:true,plan:{...plan,replacements:0,steps:[{...step('One'),direct:true}]}})
  const paused=await finish()
  expect(paused.message).toMatch(/tool limit/i)
  expect(paused.steps[0].retryWorkers).toBe(true)
  await command('resume',paused)
  const done=await finish()
  expect(done.status,done.message).toBe('ready')
  expect(calls.filter(r=>r==='Builder')).toHaveLength(1)
  expect(calls.filter(r=>r==='Verifier')).toHaveLength(2)
  restoreProfile(backupProfile(store),join(home,'after-retry'))
},30000)
