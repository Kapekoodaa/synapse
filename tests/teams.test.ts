import { existsSync } from 'node:fs'
import { mkdtemp, mkdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { runCli } from '../apps/server/src/cli'
import { runCodex } from '../apps/server/src/codex'
import { Runs } from '../apps/server/src/runs'
import { Store } from '../apps/server/src/store'
import type { Reference } from '../packages/shared/src/context'
import type { Assignment, Job, Provider, Session, Status } from '../packages/shared/src/model'
import { initialWorkers, MAX_TEAM_INPUT } from '../packages/shared/src/team'

vi.mock('../apps/server/src/cli', () => ({ runCli: vi.fn(async () => {}) }))
vi.mock('../apps/server/src/codex', () => ({ runCodex: vi.fn(async () => {}) }))

const cli = vi.mocked(runCli)
const codex = vi.mocked(runCodex)

type TeamStart = {
  projectId: string
  provider: Provider
  model: string
  prompt: string
  context: string[]
  expected?: Reference[]
  workers: Assignment[]
}

type TeamRuns = Runs & {
  startTeam(input: TeamStart): Session
}

let folder = ''
let projectId = ''
let store: Store
let runs: TeamRuns

function current(id: string) {
  return store.sessions().find(session => session.id === id)
}

function teamOf(leadId: string) {
  return store.sessions()
    .filter(session => session.team?.leadId === leadId)
    .sort((a, b) => (a.team?.index ?? 0) - (b.team?.index ?? 0))
}

function workersOf(leadId: string) {
  return teamOf(leadId).filter(session => session.team?.index !== 0)
}

function isLeadJob(job: Job, leadId: string) {
  return job.session.id === leadId || job.session.team?.index === 0
}

function adapterCalls(provider: Provider) {
  return provider === 'codex' ? codex.mock.calls : cli.mock.calls
}

function jobsFor(provider: Provider, leadId: string) {
  return adapterCalls(provider).map(call => call[0]).filter(job => job.session.team?.leadId === leadId || job.session.id === leadId)
}

async function waitForStatus(id: string, expected: Status) {
  await vi.waitFor(() => { expect(current(id)?.status).toBe(expected) })
  const session = current(id)
  if (!session) throw new Error('session missing')
  return session
}

async function waitForTeam(leadId: string, count: number) {
  await vi.waitFor(() => { expect(teamOf(leadId)).toHaveLength(count) })
  return teamOf(leadId)
}

function hang(job: Job) {
  return new Promise<void>(resolve => {
    if (job.signal.aborted) resolve()
    else job.signal.addEventListener('abort', () => resolve(), { once: true })
  })
}

function workers(extra: Assignment[] = []): Assignment[] {
  return extra.length ? extra : initialWorkers().map(worker => ({ ...worker, writable: false }))
}

function startTeam(overrides: Partial<TeamStart> = {}) {
  return runs.startTeam({
    projectId,
    provider: 'grok',
    model: 'grok-4',
    prompt: 'Ship the team change',
    context: [],
    workers: workers(),
    ...overrides,
  })
}

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), 'synapse-teams-'))
  const root = join(folder, 'demo')
  const vault = join(root, 'Notes')
  await mkdir(vault, { recursive: true })
  store = new Store(folder)
  projectId = store.addProject({ name: 'Demo', root, vault, description: '', remote: '', remotePath: '' }).id
  runs = new Runs(store, () => {}) as TeamRuns
  cli.mockReset()
  codex.mockReset()
  cli.mockImplementation(async job => { job.hooks.message('Worker or lead answer') })
  codex.mockImplementation(async job => { job.hooks.message('Worker or lead answer') })
})

afterEach(async () => {
  try { await runs.close() } catch { /* The store may already be closed after a restart check. */ }
  try { store.db.close() } catch { /* Already closed. */ }
  await rm(folder, { recursive: true, force: true })
})

it('routes mixed workers through their own adapters and combines both reports at the lead', async () => {
  codex.mockImplementation(async job => { job.hooks.message('Codex parser review') })
  cli.mockImplementation(async job => { job.hooks.message(job.session.team?.index ? 'Grok test review' : 'Combined') })
  const lead = startTeam({provider:'opencode', model:'custom/model',
    workers:workers().map((w,i)=>({...w,provider:i ? 'grok' : 'codex'}))})
  await waitForStatus(lead.id,'complete')
  expect(teamOf(lead.id).map(s=>[s.provider,s.model,s.writable])).toEqual([
    ['opencode','custom/model',false],['codex','',false],['grok','grok-4.7',false],
  ])
  expect(codex).toHaveBeenCalledOnce()
  const summary = cli.mock.calls.find(([job])=>job.session.id===lead.id)?.[0]
  expect(summary?.prompt).toContain('Codex parser review')
  expect(summary?.prompt).toContain('Grok test review')
})

it('starts a read-only team without Git and links members by lead id', async () => {
  const root = store.project(projectId).root
  expect(existsSync(join(root, '.git'))).toBe(false)
  const lead = startTeam()
  expect(lead).not.toBeInstanceOf(Promise)
  expect(lead.writable).toBe(false)
  expect(lead.provider).toBe('grok')
  expect(lead.model).toBe('grok-4')
  expect(lead.location).toBe(root)
  expect(lead.team).toMatchObject({ leadId: lead.id, index: 0 })
  const members = await waitForTeam(lead.id, 3)
  expect(members[0]?.id).toBe(lead.id)
  expect(members.map(member => member.team?.index)).toEqual([0, 1, 2])
  expect(members[1]?.team?.role).toBe('Implementation')
  expect(members[2]?.team?.role).toBe('Verification')
  for (const member of members) {
    expect(member.team?.leadId).toBe(lead.id)
    expect(member.provider).toBe('grok')
    expect(member.model).toBe('grok-4')
    expect(member.location).toBe(root)
    expect(member.projectId).toBe(projectId)
  }
  expect(members[1]?.writable).toBe(false)
  expect(members[2]?.writable).toBe(false)
  expect(members[1]?.team?.brief).toBe(initialWorkers()[0]?.brief)
  expect(members[2]?.team?.brief).toBe(initialWorkers()[1]?.brief)
  await waitForStatus(lead.id, 'complete')
  expect(current(lead.id)?.team?.phase).toBeUndefined()
  expect(cli).toHaveBeenCalledTimes(3)
  expect(codex).not.toHaveBeenCalled()
})

it('runs same-provider workers in parallel, then one read-only lead synthesis', async () => {
  const note = store.create(store.project(projectId), 'plan.md', 'Keep the change small.', 'note')
  let leadId = ''
  let entered = 0
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  const leadPrompts: string[] = []
  cli.mockImplementation(async job => {
    if (isLeadJob(job, leadId)) {
      expect(job.session.writable).toBe(false)
      leadPrompts.push(job.prompt)
      job.hooks.identify('lead-ext')
      job.hooks.message('Lead summary')
      return
    }
    entered += 1
    job.hooks.stream('STREAM_ONLY_' + (job.session.team?.role ?? 'worker'))
    job.hooks.event('tool', 'FULL_TOOL_PAYLOAD')
    await gate
    job.hooks.identify('worker-' + job.session.id)
    job.hooks.message('Earlier draft')
    job.hooks.message('FINAL_' + (job.session.team?.role ?? 'worker'))
  })
  const lead = startTeam({ context: [note.id], expected: [{ path: note.path, revision: note.revision }] })
  leadId = lead.id
  await vi.waitFor(() => { expect(entered).toBe(2) })
  expect(jobsFor('grok', lead.id).every(job => job.session.id !== lead.id)).toBe(true)
  expect(current(lead.id)?.status === 'running' || current(lead.id)?.status === 'waiting').toBe(true)
  expect(workersOf(lead.id).every(worker => worker.status === 'running' || worker.status === 'waiting')).toBe(true)
  release()
  await waitForStatus(lead.id, 'complete')
  expect(workersOf(lead.id).every(worker => worker.status === 'complete')).toBe(true)
  expect(cli).toHaveBeenCalledTimes(3)
  expect(leadPrompts).toHaveLength(1)
  const prompt = leadPrompts[0] ?? ''
  expect(prompt).toContain('FINAL_Implementation')
  expect(prompt).toContain('FINAL_Verification')
  expect(prompt).toContain('Keep the change small.')
  expect(prompt).not.toContain('STREAM_ONLY_')
  expect(prompt).not.toContain('FULL_TOOL_PAYLOAD')
  expect((await waitForStatus(lead.id, 'complete')).externalId).toBe('lead-ext')
  expect(current(lead.id)?.writable).toBe(false)
})

it('starts four local workers together before the lead turn', async () => {
  let leadId = ''
  let entered = 0
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  cli.mockImplementation(async job => {
    if (isLeadJob(job, leadId)) {
      job.hooks.message('Four worker summary')
      return
    }
    entered += 1
    await gate
    job.hooks.message('Done ' + (job.session.team?.role ?? ''))
  })
  const lead = startTeam({
    workers: [
      { role: 'Implementation', brief: 'Implement the change.', writable: false },
      { role: 'Verification', brief: 'Verify the change.', writable: false },
      { role: 'Research', brief: 'Gather the constraints.', writable: false },
      { role: 'Review', brief: 'Review the approach.', writable: false },
    ],
  })
  leadId = lead.id
  await waitForTeam(lead.id, 5)
  await vi.waitFor(() => { expect(entered).toBe(4) })
  expect(cli.mock.calls.some(call => call[0].session.id === lead.id)).toBe(false)
  release()
  await waitForStatus(lead.id, 'complete')
  expect(cli).toHaveBeenCalledTimes(5)
  expect(workersOf(lead.id).map(worker => worker.team?.role)).toEqual(['Implementation', 'Verification', 'Research', 'Review'])
})

it('routes a Codex team through the Codex adapter only', async () => {
  const lead = startTeam({ provider: 'codex', model: 'gpt-5' })
  await waitForStatus(lead.id, 'complete')
  expect(codex).toHaveBeenCalledTimes(3)
  expect(cli).not.toHaveBeenCalled()
  expect(teamOf(lead.id).every(member => member.provider === 'codex' && member.model === 'gpt-5')).toBe(true)
})

it('lets the lead synthesize completed answers after a partial worker failure', async () => {
  let leadPrompt = ''
  cli.mockImplementation(async job => {
    if (job.session.team?.index === 0) {
      leadPrompt = job.prompt
      job.hooks.message('Partial summary')
      return
    }
    if (job.session.team?.role === 'Implementation') {
      job.hooks.message('FAILED_WORKER_ANSWER')
      throw new Error('worker failed')
    }
    job.hooks.message('Verification finished cleanly')
  })
  const lead = startTeam()
  await waitForStatus(lead.id, 'complete')
  expect(workersOf(lead.id).find(worker => worker.team?.role === 'Implementation')?.status).toBe('error')
  expect(workersOf(lead.id).find(worker => worker.team?.role === 'Verification')?.status).toBe('complete')
  expect(cli.mock.calls.some(call => call[0].session.id === lead.id)).toBe(true)
  expect(leadPrompt).toContain('Verification finished cleanly')
  expect(leadPrompt).not.toContain('FAILED_WORKER_ANSWER')
  expect(leadPrompt).not.toContain('worker failed')
})

it('errors the lead without a provider call when no worker supplied an answer', async () => {
  cli.mockImplementation(async job => {
    if (job.session.team?.index === 0) {
      job.hooks.message('Should not run')
      return
    }
    job.hooks.stream('STREAM_WITHOUT_FINAL')
    throw new Error('no answer')
  })
  const lead = startTeam()
  await waitForStatus(lead.id, 'error')
  expect(workersOf(lead.id).every(worker => worker.status === 'error')).toBe(true)
  expect(cli.mock.calls.filter(call => call[0].session.id === lead.id)).toHaveLength(0)
  expect(cli).toHaveBeenCalledTimes(2)
  expect(codex).not.toHaveBeenCalled()
})

it('does not count a clean exit with only a streaming preview as a final answer', async () => {
  cli.mockImplementation(async job => {
    job.hooks.stream('Incomplete')
  })
  const lead = startTeam()
  await waitForStatus(lead.id, 'error')
  expect(workersOf(lead.id).map(s => s.status)).toEqual(['error', 'error'])
  expect(cli).toHaveBeenCalledTimes(2)
})

it('redacts completed worker answers in storage and in the lead prompt', async () => {
  const secret = 'sk-abcdefghijklmnopqrstuvwxyz'
  let leadPrompt = ''
  cli.mockImplementation(async job => {
    if (job.session.team?.index === 0) {
      leadPrompt = job.prompt
      job.hooks.message('Authorization: Bearer ' + secret)
      return
    }
    job.hooks.message('Use ' + secret + ' after the fix.')
  })
  const lead = startTeam({ prompt: 'api_key=synthetic-secret' })
  await waitForStatus(lead.id, 'complete')
  expect(leadPrompt).toContain('[redacted]')
  expect(leadPrompt).not.toContain(secret)
  for (const member of teamOf(lead.id)) {
    expect(JSON.stringify(store.events(member.id))).not.toContain(secret)
    expect(JSON.stringify(store.events(member.id))).not.toContain('synthetic-secret')
  }
  expect(current(lead.id)?.title.includes('synthetic-secret')).toBe(false)
})

it('rejects stale context before any provider call', async () => {
  expect(typeof runs.startTeam).toBe('function')
  const note = store.create(store.project(projectId), 'brief.md', 'First', 'note')
  const expected = [{ path: note.path, revision: note.revision }]
  await store.update(note.id, note.revision, 'Updated', 'note', false)
  expect(() => startTeam({ context: [note.id], expected })).toThrow()
  expect(cli).not.toHaveBeenCalled()
  expect(codex).not.toHaveBeenCalled()
})

it('rejects empty prompts, invalid worker counts, and oversized team input', () => {
  expect(typeof runs.startTeam).toBe('function')
  expect(() => startTeam({ prompt: '  ' })).toThrow()
  expect(() => startTeam({ workers: [{ role: 'Implementation', brief: 'Only one.', writable: false }] })).toThrow()
  expect(() => startTeam({
    workers: [
      { role: 'One', brief: 'A', writable: false },
      { role: 'Two', brief: 'B', writable: false },
      { role: 'Three', brief: 'C', writable: false },
      { role: 'Four', brief: 'D', writable: false },
      { role: 'Five', brief: 'E', writable: false },
    ],
  })).toThrow()
  expect(() => startTeam({ prompt: 'a'.repeat(MAX_TEAM_INPUT + 1) })).toThrow()
  expect(cli).not.toHaveBeenCalled()
})

it('cascades a lead stop to workers and does not launch the lead afterwards', async () => {
  cli.mockImplementation(hang)
  const lead = startTeam()
  await waitForTeam(lead.id, 3)
  await vi.waitFor(() => {
    expect(workersOf(lead.id).every(worker => worker.status === 'running')).toBe(true)
  })
  runs.stop(lead.id)
  await waitForStatus(lead.id, 'stopped')
  await vi.waitFor(() => {
    expect(workersOf(lead.id).every(worker => worker.status === 'stopped')).toBe(true)
  })
  await runs.close()
  expect(cli.mock.calls.filter(call => call[0].session.id === lead.id)).toHaveLength(0)
  expect(current(lead.id)?.status).toBe('stopped')
})

it('treats individually stopping every worker as a stopped team without a lead call', async () => {
  cli.mockImplementation(hang)
  const lead = startTeam()
  await waitForTeam(lead.id, 3)
  for (const worker of workersOf(lead.id)) {
    runs.stop(worker.id)
    await waitForStatus(worker.id, 'stopped')
  }
  await waitForStatus(lead.id, 'stopped')
  expect(current(lead.id)?.team?.phase).toBeUndefined()
  expect(current(lead.id)?.team?.pendingAssignments).toBeUndefined()
  expect(cli.mock.calls.some(([job]) => job.session.id === lead.id)).toBe(false)
})

it('stops one worker without cancelling the rest of the team', async () => {
  let leadId = ''
  const release = new Map<string, () => void>()
  let leadPrompt = ''
  cli.mockImplementation(async job => {
    if (isLeadJob(job, leadId)) {
      leadPrompt = job.prompt
      job.hooks.message('Remaining worker summary')
      return
    }
    await new Promise<void>(resolve => {
      release.set(job.session.id, resolve)
      if (job.signal.aborted) resolve()
      else job.signal.addEventListener('abort', () => resolve(), { once: true })
    })
    if (!job.signal.aborted) job.hooks.message('ANSWER_' + (job.session.team?.role ?? ''))
  })
  const lead = startTeam()
  leadId = lead.id
  const members = await waitForTeam(lead.id, 3)
  const stopped = members[1]
  const remaining = members[2]
  if (!stopped || !remaining) throw new Error('workers missing')
  await vi.waitFor(() => { expect(release.size).toBe(2) })
  runs.stop(stopped.id)
  await waitForStatus(stopped.id, 'stopped')
  expect(current(remaining.id)?.status).toBe('running')
  expect(current(lead.id)?.status === 'running' || current(lead.id)?.status === 'waiting').toBe(true)
  release.get(remaining.id)?.()
  await waitForStatus(lead.id, 'complete')
  expect(current(stopped.id)?.status).toBe('stopped')
  expect(current(remaining.id)?.status).toBe('complete')
  expect(leadPrompt).toContain('ANSWER_Verification')
  expect(leadPrompt).not.toContain('ANSWER_Implementation')
})

it('stops the lead during synthesis and leaves completed workers intact', async () => {
  let leadId = ''
  cli.mockImplementation(async job => {
    if (isLeadJob(job, leadId)) {
      await hang(job)
      return
    }
    job.hooks.message('WORKER_DONE_' + (job.session.team?.role ?? ''))
  })
  const lead = startTeam()
  leadId = lead.id
  await vi.waitFor(() => {
    expect(cli.mock.calls.some(call => call[0].session.id === lead.id)).toBe(true)
  })
  expect(workersOf(lead.id).every(worker => worker.status === 'complete')).toBe(true)
  expect(current(lead.id)?.team?.phase).toBe('synthesizing')
  runs.stop(lead.id)
  await waitForStatus(lead.id, 'stopped')
  await runs.close()
  expect(workersOf(lead.id).every(worker => worker.status === 'complete')).toBe(true)
  expect(current(lead.id)?.status).toBe('stopped')
})

it('closes by draining every live team member', async () => {
  cli.mockImplementation(hang)
  const lead = startTeam()
  await waitForTeam(lead.id, 3)
  await vi.waitFor(() => {
    expect(teamOf(lead.id).every(member => member.status === 'running')).toBe(true)
  })
  await runs.close()
  expect(teamOf(lead.id).every(member => member.status === 'stopped')).toBe(true)
})

it('denies a waiting worker approval and still synthesizes completed answers', async () => {
  let allowed: boolean | undefined
  let leadPrompt = ''
  codex.mockImplementation(async job => {
    if (job.session.team?.index === 0) {
      leadPrompt = job.prompt
      job.hooks.message('Lead after denial')
      return
    }
    if (job.session.team?.role === 'Implementation') {
      allowed = await job.hooks.permission('Need access')
      job.hooks.message('Continued after denial')
      return
    }
    job.hooks.message('Verification finished cleanly')
  })
  const lead = startTeam({ provider: 'codex', model: 'gpt-5' })
  const worker = await vi.waitFor(() => {
    const match = workersOf(lead.id).find(session => session.team?.role === 'Implementation')
    expect(match?.status).toBe('waiting')
    if (!match) throw new Error('worker missing')
    return match
  })
  const approval = store.events(worker.id).find(entry => entry.type === 'approval')
  if (!approval) throw new Error('approval missing')
  runs.approve(worker.id, approval.id, false)
  await waitForStatus(lead.id, 'complete')
  expect(allowed).toBe(false)
  expect(current(worker.id)?.status).toBe('complete')
  expect(leadPrompt).toContain('Continued after denial')
  expect(leadPrompt).toContain('Verification finished cleanly')
})

it('blocks worker follow-up during synthesis and allows a regular lead follow-up afterwards', async () => {
  let leadId = ''
  let releaseLead!: () => void
  const leadGate = new Promise<void>(resolve => { releaseLead = resolve })
  cli.mockImplementation(async job => {
    job.hooks.identify(isLeadJob(job, leadId) ? 'lead-ext' : 'worker-' + job.session.id)
    if (isLeadJob(job, leadId)) {
      if (job.session.externalId === 'lead-ext' && job.prompt === 'Follow up') {
        job.hooks.message('continued')
        return
      }
      await leadGate
      job.hooks.message('Lead summary')
      return
    }
    job.hooks.message('FINAL_' + (job.session.team?.role ?? ''))
  })
  const lead = startTeam()
  leadId = lead.id
  await vi.waitFor(() => {
    expect(cli.mock.calls.some(call => call[0].session.id === lead.id)).toBe(true)
  })
  const worker = workersOf(lead.id)[0]
  if (!worker) throw new Error('worker missing')
  expect(current(worker.id)?.status).toBe('complete')
  expect(current(worker.id)?.externalId).toBe('worker-' + worker.id)
  expect(() => runs.turn(worker.id, 'Continue worker', [])).toThrow()
  expect(() => runs.turn(lead.id, 'Too soon', [])).toThrow()
  releaseLead()
  expect((await waitForStatus(lead.id, 'complete')).externalId).toBe('lead-ext')
  const workerCalls = cli.mock.calls.length
  const resumed = runs.turn(lead.id, 'Follow up', [])
  expect(resumed.status).toBe('running')
  await waitForStatus(lead.id, 'complete')
  expect(cli.mock.calls.length).toBe(workerCalls + 1)
  expect(cli.mock.calls.at(-1)?.[0].session.externalId).toBe('lead-ext')
  expect(store.events(lead.id).some(entry => entry.type === 'agent' && entry.text === 'continued')).toBe(true)
  expect(workersOf(lead.id).every(member => member.status === 'complete')).toBe(true)
})

it('keeps an empty team context separate from successive lead-only note selections', async () => {
  cli.mockImplementation(async job => {
    job.hooks.identify('thread-' + job.session.id)
    job.hooks.message('Done')
  })
  const note = store.create(store.project(projectId), 'later.md', 'For the lead only.', 'note')
  const lead = startTeam()
  await waitForStatus(lead.id, 'complete')
  for (const context of [[note.id], []]) {
    runs.turn(lead.id, 'Follow up', context)
    const saved = await waitForStatus(lead.id, 'complete')
    expect(saved.context).toEqual(context)
    expect(saved.team?.initialContext).toEqual([])
  }
})

it('marks interrupted team sessions disconnected after restart and keeps the team link', async () => {
  cli.mockImplementation(async job => {
    job.hooks.identify('ext-' + job.session.id)
    await hang(job)
  })
  const lead = startTeam()
  await waitForTeam(lead.id, 3)
  await vi.waitFor(() => {
    expect(teamOf(lead.id).every(member => member.status === 'running')).toBe(true)
  })
  const ids = teamOf(lead.id).map(member => member.id)
  store.db.close()
  store = new Store(folder)
  for (const id of ids) {
    const session = current(id)
    expect(session?.status).toBe('disconnected')
    expect(session?.team?.leadId).toBe(lead.id)
    expect(session?.team?.phase).toBeUndefined()
  }
  expect(current(lead.id)?.team?.index).toBe(0)
})
