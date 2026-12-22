import { mkdtemp, mkdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { runCli } from '../apps/server/src/cli'
import { Runs } from '../apps/server/src/runs'
import { Store } from '../apps/server/src/store'
import type { Job, Signal, Status } from '../packages/shared/src/model'

vi.mock('../apps/server/src/cli', () => ({ runCli: vi.fn(async () => {}) }))
vi.mock('../apps/server/src/codex', () => ({ runCodex: vi.fn(async () => {}) }))

const cli = vi.mocked(runCli)

const SECRET = 'synthetic-secret-live'
const TURN1 = `latest-partial-turn-1 api_key=${SECRET}`
const TURN2 = 'latest-partial-turn-2'
const LATE_TURN1 = 'late-stream-from-turn-1'

let folder = ''
let projectId = ''
let store: Store
let runs: Runs
let signals: Signal[] = []

function current(id: string) {
  return store.sessions().find(session => session.id === id)
}

async function waitForStatus(id: string, expected: Status) {
  await vi.waitFor(() => { expect(current(id)?.status).toBe(expected) })
}

function hang(job: Job) {
  return new Promise<void>(resolve => {
    if (job.signal.aborted) resolve()
    else job.signal.addEventListener('abort', () => resolve(), { once: true })
  })
}

function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>(res => { resolve = res })
  return { promise, resolve }
}

function streamTexts(sessionId: string, from = 0) {
  return signals.slice(from)
    .filter((signal): signal is Extract<Signal, { type: 'stream' }> => signal.type === 'stream' && signal.sessionId === sessionId)
    .map(signal => signal.text)
}

function replayTexts(sessionId: string) {
  const received: string[] = []
  runs.replayStreams(signal => {
    if (signal.type === 'stream' && signal.sessionId === sessionId) received.push(signal.text)
  })
  return received
}

function expectNoTurn1(texts: string[]) {
  for (const text of texts) {
    expect(text).not.toContain('latest-partial-turn-1')
    expect(text).not.toContain(LATE_TURN1)
    expect(text).not.toContain(SECRET)
  }
}

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), 'synapse-live-recovery-'))
  const root = join(folder, 'demo')
  const vault = join(root, 'Notes')
  await mkdir(vault, { recursive: true })
  store = new Store(folder)
  projectId = store.addProject({ name: 'Demo', root, vault, description: '', remote: '', remotePath: '' }).id
  signals = []
  runs = new Runs(store, signal => { signals.push(signal) })
  cli.mockReset()
  cli.mockImplementation(async () => {})
})

afterEach(async () => {
  await runs.close()
  store.db.close()
  await rm(folder, { recursive: true, force: true })
})

it('does not replay or rebroadcast a finished turn after the next turn starts', async () => {
  const first = deferred()
  const second = deferred()
  const jobs: Job[] = []
  cli.mockImplementation(async job => {
    jobs.push(job)
    job.hooks.identify('ext-recovery-1')
    if (jobs.length === 1) {
      job.hooks.stream(TURN1)
      await first.promise
      return
    }
    await second.promise
  })

  const session = runs.start(projectId, 'grok', 'Turn one', [], false, 'm')
  await vi.waitFor(() => { expect(cli).toHaveBeenCalledOnce() })
  first.resolve()
  await waitForStatus(session.id, 'complete')

  const before = signals.length
  const resumed = runs.turn(session.id, 'Turn two', [])
  expect(resumed.status).toBe('running')
  await vi.waitFor(() => { expect(cli).toHaveBeenCalledTimes(2) })

  expectNoTurn1(replayTexts(session.id))
  expectNoTurn1(replayTexts(session.id))
  expectNoTurn1(streamTexts(session.id, before))

  jobs[0]?.hooks.stream(LATE_TURN1)
  jobs[0]?.hooks.message('late-message-from-turn-1')
  expectNoTurn1(replayTexts(session.id))
  expect(store.events(session.id).some(entry => entry.text === 'late-message-from-turn-1')).toBe(false)

  jobs[1]?.hooks.stream(TURN2)
  const live = replayTexts(session.id)
  expect(live.some(text => text.includes(TURN2))).toBe(true)
  expectNoTurn1(live)

  second.resolve()
  await waitForStatus(session.id, 'complete')
})

it('resumes after stop once the interrupted turn is no longer live', async () => {
  const second = deferred()
  const jobs: Job[] = []
  cli.mockImplementation(async job => {
    jobs.push(job)
    job.hooks.identify('ext-recovery-2')
    if (jobs.length === 1) {
      job.hooks.stream(TURN1)
      await hang(job)
      return
    }
    await second.promise
  })

  const session = runs.start(projectId, 'grok', 'Stop then resume', [], false, 'm')
  await vi.waitFor(() => { expect(cli).toHaveBeenCalledOnce() })
  expect(current(session.id)?.externalId).toBe('ext-recovery-2')

  runs.stop(session.id)
  expectNoTurn1(replayTexts(session.id))

  // A follow-up may start immediately, or wait until the interrupted adapter releases.
  // Rejection is valid only while the session is still active. Once status is stopped,
  // turn() must start the identified follow-up.
  try {
    runs.turn(session.id, 'Resume immediately', [])
  } catch (error) {
    expect(error).toBeInstanceOf(Error)
    expect(current(session.id)?.status).not.toBe('stopped')
  }

  await waitForStatus(session.id, 'stopped')
  if (current(session.id)?.status === 'stopped' && cli.mock.calls.length === 1) {
    const resumed = runs.turn(session.id, 'Resume after stop', [])
    expect(resumed.status).toBe('running')
    expect(resumed.externalId).toBe('ext-recovery-2')
  }

  await vi.waitFor(() => { expect(cli).toHaveBeenCalledTimes(2) })
  expect(cli.mock.calls[1]?.[0].session.externalId).toBe('ext-recovery-2')
  expect(current(session.id)?.status).toBe('running')

  jobs[0]?.hooks.stream(LATE_TURN1)
  jobs[0]?.hooks.message('late-resume-message')
  expectNoTurn1(replayTexts(session.id))
  expect(store.events(session.id).some(entry => entry.text === 'late-resume-message')).toBe(false)

  jobs[1]?.hooks.stream(TURN2)
  const live = replayTexts(session.id)
  expect(live.some(text => text.includes(TURN2))).toBe(true)
  expectNoTurn1(live)

  second.resolve()
  await waitForStatus(session.id, 'complete')
})
