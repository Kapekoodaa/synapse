import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { runCli } from '../apps/server/src/cli'
import { runCodex } from '../apps/server/src/codex'
import { Runs } from '../apps/server/src/runs'
import { Store } from '../apps/server/src/store'
import type { Job, Session, Status } from '../packages/shared/src/model'

vi.mock('../apps/server/src/cli', () => ({ runCli: vi.fn(async () => {}) }))
vi.mock('../apps/server/src/codex', () => ({ runCodex: vi.fn(async () => {}) }))

const cli = vi.mocked(runCli)
const codex = vi.mocked(runCodex)

let folder = ''
let root = ''
let projectId = ''
let store: Store
let runs: Runs

function current(id: string) {
  return store.sessions().find((session) => session.id === id)
}

async function waitForStatus(id: string, expected: Status) {
  await vi.waitFor(() => { expect(current(id)?.status).toBe(expected) })
  const session = current(id)
  if (!session) throw new Error('session missing')
  return session
}

function session(overrides: Partial<Session> = {}): Session {
  return {
    id: 'sess-paths',
    projectId,
    title: 'Paths',
    provider: 'codex',
    model: 'test',
    externalId: 'ext-1',
    status: 'complete',
    context: [],
    updated: 1,
    writable: true,
    location: root,
    ...overrides,
  }
}

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), 'synapse-session-paths-'))
  root = join(folder, 'demo')
  const vault = join(root, 'Notes')
  await mkdir(join(root, 'src', 'nested'), { recursive: true })
  await mkdir(vault, { recursive: true })
  await writeFile(join(root, 'src', 'nested', 'app.ts'), 'export const n = 1\n')
  store = new Store(folder)
  projectId = store.addProject({ name: 'Demo', root, vault, description: '', remote: '', remotePath: '' }).id
  root = store.project(projectId).root
  runs = new Runs(store, () => {})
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

it('records nested provider paths with portable slashes', async () => {
  const outside = await mkdtemp(join(tmpdir(), 'synapse-session-outside-'))
  try {
    await writeFile(join(outside, 'leak.ts'), 'no\n')
    codex.mockImplementation(async (job: Job) => {
      job.hooks.changed?.(join(root, 'src', 'nested', 'app.ts'))
      job.hooks.changed?.('src/nested/app.ts')
      job.hooks.changed?.(join(outside, 'leak.ts'))
      job.hooks.changed?.('../leak.ts')
      if (process.platform === 'win32') {
        job.hooks.changed?.('src\\nested\\app.ts')
        const other = root.toUpperCase().startsWith('C:') ? 'D:\\outside\\file.ts' : 'C:\\outside\\file.ts'
        job.hooks.changed?.(other)
      }
    })
    const started = runs.start(projectId, 'codex', 'Edit nested', [], true, 'm')
    const done = await waitForStatus(started.id, 'complete')
    expect(done.changedFiles).toEqual(['src/nested/app.ts'])
    expect(done.location).toBe(root)
    expect(done.provider).toBe('codex')
  } finally {
    await rm(outside, { recursive: true, force: true })
  }
})

it('normalizes stored Windows session paths on read and write without changing identity', () => {
  const nested = process.platform === 'win32' ? 'src\\nested\\app.ts' : 'src/nested/app.ts'
  store.saveSession(session({ changedFiles: [nested, 'src/nested/extra.ts'] }))
  expect(current('sess-paths')).toMatchObject({
    id: 'sess-paths',
    projectId,
    provider: 'codex',
    externalId: 'ext-1',
    location: root,
    changedFiles: ['src/nested/app.ts', 'src/nested/extra.ts'],
  })

  store.db.prepare('UPDATE sessions SET data=? WHERE id=?').run(JSON.stringify({
    ...session({ changedFiles: [nested] }),
    pinned: true,
    archived: false,
  }), 'sess-paths')
  expect(store.sessions().find((item) => item.id === 'sess-paths')).toMatchObject({
    pinned: true,
    archived: false,
    changedFiles: ['src/nested/app.ts'],
    location: root,
  })

  store.db.close()
  store = new Store(folder)
  expect(store.sessions().find((item) => item.id === 'sess-paths')?.changedFiles).toEqual(['src/nested/app.ts'])
})

it('drops traversal and outside stored paths while keeping nested portable history', () => {
  const other = process.platform === 'win32'
    ? (root.toUpperCase().startsWith('C:') ? 'D:\\outside\\file.ts' : 'C:\\outside\\file.ts')
    : '/outside/file.ts'
  store.saveSession(session({
    changedFiles: ['src/nested/app.ts', '../leak.ts', other, 'src/nested/app.ts'],
  }))
  expect(current('sess-paths')?.changedFiles).toEqual(['src/nested/app.ts'])
})
