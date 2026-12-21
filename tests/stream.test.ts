import { mkdtemp, mkdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { runCli } from '../apps/server/src/cli'
import { runCodex } from '../apps/server/src/codex'
import { redact } from '../apps/server/src/redact'
import { Runs } from '../apps/server/src/runs'
import { Store } from '../apps/server/src/store'
import type { Job, Signal, Status } from '../packages/shared/src/model'

vi.mock('../apps/server/src/cli', () => ({ runCli: vi.fn(async () => {}) }))
vi.mock('../apps/server/src/codex', () => ({ runCodex: vi.fn(async () => {}) }))

const cli = vi.mocked(runCli)
const codex = vi.mocked(runCodex)

const SESSION_COUNT = 12
const CHUNK_COUNT = 55
const WINDOW_MS = 200
const SECRET = 'synthetic-secret'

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
  const session = current(id)
  if (!session) throw new Error('session missing')
  return session
}

function hang(job: Job) {
  return new Promise<void>(resolve => {
    if (job.signal.aborted) resolve()
    else job.signal.addEventListener('abort', () => resolve(), { once: true })
  })
}

function delay(ms: number) {
  return new Promise<void>(resolve => { setTimeout(resolve, ms) })
}

function streamSignals(sessionId?: string) {
  return signals.filter((signal): signal is Extract<Signal, { type: 'stream' }> =>
    signal.type === 'stream' && (sessionId === undefined || signal.sessionId === sessionId))
}

function lastSlice(text: string) {
  return redact(text.slice(-120000))
}

function oversizedCrossingSecret(secret: string) {
  const credential = `api_key=${secret}`
  const head = 'h'.repeat(50)
  const tail = 't'.repeat(119980)
  const text = head + credential + tail
  return text
}

function burstText(sessionId: string, chunk: number) {
  return `${sessionId}:chunk:${chunk}:api_key=${SECRET}`
}

function emitBurst(job: Job, chunks: number) {
  let text = ''
  job.hooks.message(`agent-${job.session.id}`)
  for (let i = 1; i <= chunks; i++) {
    text = burstText(job.session.id, i)
    job.hooks.stream(text)
  }
  job.hooks.event('info', `streamed-${job.session.id}`)
  return text
}

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), 'synapse-stream-'))
  const root = join(folder, 'demo')
  const vault = join(root, 'Notes')
  await mkdir(vault, { recursive: true })
  store = new Store(folder)
  projectId = store.addProject({ name: 'Demo', root, vault, description: '', remote: '', remotePath: '' }).id
  signals = []
  runs = new Runs(store, signal => { signals.push(signal) })
  cli.mockReset()
  codex.mockReset()
  cli.mockImplementation(async () => {})
  codex.mockImplementation(async () => {})
})

afterEach(async () => {
  await runs.close()
  store.db.close()
  await rm(folder, { recursive: true, force: true })
})

it('coalesces twelve concurrent sessions with 50+ stream chunks into one flush per window', async () => {
  const lastBySession = new Map<string, string>()
  cli.mockImplementation(async job => {
    lastBySession.set(job.session.id, emitBurst(job, CHUNK_COUNT))
    await hang(job)
  })

  const sessions = Array.from({ length: SESSION_COUNT }, (_, index) =>
    runs.start(projectId, 'grok', `Burst ${index}`, [], false, 'm'))

  await vi.waitFor(() => { expect(cli).toHaveBeenCalledTimes(SESSION_COUNT) })
  expect(codex).not.toHaveBeenCalled()

  for (const session of sessions) {
    expect(signals.some(signal => signal.type === 'update')).toBe(true)
    expect(signals.some(signal => signal.type === 'event' && signal.entry.sessionId === session.id && signal.entry.type === 'user')).toBe(true)
    expect(signals.some(signal => signal.type === 'event' && signal.entry.sessionId === session.id && signal.entry.type === 'agent' && signal.entry.text === `agent-${session.id}`)).toBe(true)
    expect(signals.some(signal => signal.type === 'event' && signal.entry.sessionId === session.id && signal.entry.type === 'info' && signal.entry.text === `streamed-${session.id}`)).toBe(true)
    expect(store.events(session.id).some(entry => entry.type === 'user' && entry.text === session.title.replace('Burst ', 'Burst '))).toBe(true)
    expect(store.events(session.id).some(entry => entry.type === 'agent' && entry.text === `agent-${session.id}`)).toBe(true)
    expect(store.events(session.id).some(entry => entry.type === 'info' && entry.text === `streamed-${session.id}`)).toBe(true)
  }

  await delay(WINDOW_MS + 50)

  expect(streamSignals().length).toBeLessThanOrEqual(SESSION_COUNT)
  for (const session of sessions) {
    const mine = streamSignals(session.id)
    const last = lastBySession.get(session.id)
    if (!last) throw new Error('missing last slice')
    expect(mine.length).toBeLessThanOrEqual(1)
    expect(mine.length).toBe(1)
    expect(mine[0]?.text).toBe(lastSlice(last))
    expect(mine[0]?.text).not.toContain(SECRET)
    expect(JSON.stringify(store.events(session.id))).not.toContain(SECRET)
  }
})

it('flushes the trailing redacted slice when the run finishes', async () => {
  let last = ''
  cli.mockImplementation(async job => {
    last = emitBurst(job, CHUNK_COUNT)
  })

  const session = runs.start(projectId, 'grok', 'Finish flush', [], false, 'm')
  await waitForStatus(session.id, 'complete')

  const mine = streamSignals(session.id)
  expect(mine.length).toBeGreaterThan(0)
  expect(mine.length).toBeLessThanOrEqual(2)
  expect(mine.at(-1)?.text).toBe(lastSlice(last))
  expect(mine.at(-1)?.text).not.toContain(SECRET)
  expect(store.events(session.id).some(entry => entry.type === 'agent' && entry.text === `agent-${session.id}`)).toBe(true)
  expect(store.events(session.id).some(entry => entry.type === 'info' && entry.text === `streamed-${session.id}`)).toBe(true)
  expect(signals.some(signal => signal.type === 'update')).toBe(true)
  expect(signals.some(signal => signal.type === 'event' && signal.entry.sessionId === session.id)).toBe(true)
})

it('redacts stream text and keeps the last slice only', async () => {
  const chunks = [
    `Authorization: Bearer ${SECRET}`,
    `api_key=${SECRET}`,
    `final api_key=${SECRET} tail`,
  ]
  cli.mockImplementation(async job => {
    for (const chunk of chunks) job.hooks.stream(chunk)
  })

  const session = runs.start(projectId, 'grok', 'Redact stream', [], false, 'm')
  await waitForStatus(session.id, 'complete')

  const mine = streamSignals(session.id)
  expect(mine.length).toBeGreaterThan(0)
  expect(mine.at(-1)?.text).toBe(lastSlice(chunks[chunks.length - 1] ?? ''))
  expect(mine.every(signal => !signal.text.includes(SECRET))).toBe(true)
  expect(JSON.stringify(store.events(session.id))).not.toContain(SECRET)
})

it('redacts an oversized stream before truncating when the run finishes', async () => {
  const text = oversizedCrossingSecret(SECRET)
  expect(text.length).toBeGreaterThan(120000)
  expect(text.slice(-120000)).toContain(SECRET)
  expect(redact(text.slice(-120000))).toContain(SECRET)
  expect(redact(text).slice(-120000)).not.toContain(SECRET)

  cli.mockImplementation(async job => {
    job.hooks.stream(text)
  })

  const session = runs.start(projectId, 'grok', 'Oversized finish', [], false, 'm')
  await waitForStatus(session.id, 'complete')

  const mine = streamSignals(session.id)
  expect(mine.length).toBeGreaterThan(0)
  expect(mine.at(-1)?.text).toBe(redact(text).slice(-120000))
  expect(mine.at(-1)?.text).not.toBe(lastSlice(text))
  expect(mine.every(signal => !signal.text.includes(SECRET))).toBe(true)
})

it('replays an oversized pending stream after redact-then-slice', async () => {
  const text = oversizedCrossingSecret(SECRET)
  cli.mockImplementation(async job => {
    job.hooks.stream(text)
    await hang(job)
  })

  const session = runs.start(projectId, 'grok', 'Oversized replay', [], false, 'm')
  await vi.waitFor(() => { expect(cli).toHaveBeenCalledTimes(1) })

  const replayed: string[] = []
  runs.replayStreams(signal => {
    if (signal.type === 'stream' && signal.sessionId === session.id) replayed.push(signal.text)
  })
  expect(replayed.at(-1)).toBe(redact(text).slice(-120000))
  expect(replayed.at(-1)).not.toContain(SECRET)

  await delay(WINDOW_MS + 50)
  const mine = streamSignals(session.id)
  expect(mine.at(-1)?.text).toBe(redact(text).slice(-120000))
  expect(mine.every(signal => !signal.text.includes(SECRET))).toBe(true)

  runs.stop(session.id)
  await waitForStatus(session.id, 'stopped')
})

it('emits no stream signal after abort and retains stored events', async () => {
  const captured = new Map<string, Job>()
  cli.mockImplementation(async job => {
    captured.set(job.session.id, job)
    emitBurst(job, CHUNK_COUNT)
    await hang(job)
  })

  const sessions = Array.from({ length: SESSION_COUNT }, (_, index) =>
    runs.start(projectId, 'grok', `Abort ${index}`, [], false, 'm'))

  await vi.waitFor(() => { expect(cli).toHaveBeenCalledTimes(SESSION_COUNT) })

  for (const session of sessions) {
    expect(store.events(session.id).some(entry => entry.type === 'user')).toBe(true)
    expect(store.events(session.id).some(entry => entry.type === 'agent' && entry.text === `agent-${session.id}`)).toBe(true)
    runs.stop(session.id)
  }

  for (const session of sessions) {
    captured.get(session.id)?.hooks.stream(`after-abort api_key=${SECRET}`)
    captured.get(session.id)?.hooks.message('after-abort-message')
    captured.get(session.id)?.hooks.event('info', 'after-abort-event')
  }

  await delay(WINDOW_MS + 50)
  await runs.close()

  expect(streamSignals()).toEqual([])
  for (const session of sessions) {
    expect(current(session.id)?.status).toBe('stopped')
    expect(store.events(session.id).some(entry => entry.type === 'user' && entry.text.startsWith('Abort '))).toBe(true)
    expect(store.events(session.id).some(entry => entry.type === 'agent' && entry.text === `agent-${session.id}`)).toBe(true)
    expect(store.events(session.id).some(entry => entry.type === 'info' && entry.text === `streamed-${session.id}`)).toBe(true)
    expect(store.events(session.id).some(entry => entry.text === 'after-abort-message')).toBe(false)
    expect(store.events(session.id).some(entry => entry.text === 'after-abort-event')).toBe(false)
    expect(JSON.stringify(store.events(session.id))).not.toContain(SECRET)
  }
})
