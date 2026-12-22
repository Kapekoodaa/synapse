import { DatabaseSync } from 'node:sqlite'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { runCli } from '../apps/server/src/cli'
import { runCodex } from '../apps/server/src/codex'
import { serve } from '../apps/server/src/server'
import type { GitInfo } from '../apps/server/src/git'
import type { Assignment, Job, Project, Session, Snapshot, Status } from '../packages/shared/src/model'
import { initialWorkers } from '../packages/shared/src/team'
import { commitAll, gitOut, initRepo } from './git-fixture'

const fx = vi.hoisted(() => ({
  impl: async (_job: Job): Promise<void> => {},
}))

vi.mock('../apps/server/src/cli', async importOriginal => {
  const actual = await importOriginal<typeof import('../apps/server/src/cli')>()
  return {
    ...actual,
    available: () => true,
    runCli: vi.fn(async (job: Job) => { await fx.impl(job) }),
  }
})

vi.mock('../apps/server/src/codex', () => ({
  runCodex: vi.fn(async (job: Job) => { await fx.impl(job) }),
}))

const cli = vi.mocked(runCli)
const codex = vi.mocked(runCodex)

const WAIT_MS = 25_000
const TEST_MS = 60_000
const MARKER = 'WORKER_HTTP_EDIT'
const DIRTY = 'DIRTY_MAIN_ONLY'
const COMMITTED = 'committed-base\n'

type Live = Awaited<ReturnType<typeof serve>>
type CallResult = { status: number; data: unknown }

const temps: string[] = []

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function errorText(data: unknown): string {
  return isRecord(data) && typeof data.error === 'string' ? data.error : ''
}

function samePath(left: string, right: string): boolean {
  const a = resolve(left)
  const b = resolve(right)
  return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b
}

async function tempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  temps.push(dir)
  return dir
}

function workers(writableFirst = false): Assignment[] {
  return initialWorkers().map((worker, index) => ({
    ...worker,
    writable: writableFirst && index === 0,
  }))
}

function teamBody(projectId: string, extra: Record<string, unknown> = {}) {
  return {
    projectId,
    provider: 'grok',
    model: 'grok-4',
    prompt: 'Review the isolated writer change',
    context: [] as string[],
    workers: workers(true),
    ...extra,
  }
}

function sessionOf(data: unknown): Session {
  if (!isRecord(data) || typeof data.id !== 'string') throw new Error('session response missing')
  return data as unknown as Session
}

function gitOf(data: unknown): GitInfo {
  if (!isRecord(data) || !isRecord(data.git)) throw new Error('changes response missing git')
  const git = data.git
  if (typeof git.branch !== 'string' || !Array.isArray(git.files) || typeof git.diff !== 'string' || typeof git.truncated !== 'boolean') {
    throw new Error('changes git payload was not readable')
  }
  return git as GitInfo
}

function hang(job: Job, gate: Promise<void>): Promise<void> {
  return new Promise(resolvePromise => {
    const finish = () => resolvePromise()
    void gate.then(finish)
    if (job.signal.aborted) finish()
    else job.signal.addEventListener('abort', finish, { once: true })
  })
}

describe('team HTTP', { timeout: TEST_MS }, () => {
  let home = ''
  let profile = ''
  let repo = ''
  let vault = ''
  let live: Live | undefined
  let project: Project
  let originalHead = ''

  beforeEach(async () => {
    home = await tempDir('synapse team http 项目-')
    profile = join(home, 'profile space')
    vault = join(home, 'vault space')
    await mkdir(profile)
    await mkdir(vault)
    repo = await initRepo(home, 'repo space')
    await writeFile(join(repo, 'tracked.txt'), COMMITTED)
    await commitAll(repo, 'init')
    originalHead = await gitOut(repo, ['rev-parse', 'HEAD'])
    live = await serve(profile, '', 0)
    const created = await call('/api/projects', { name: 'Team HTTP', root: repo, vault })
    expect(created.status).toBe(200)
    project = created.data as Project
    cli.mockClear()
    codex.mockClear()
    fx.impl = async job => {
      job.hooks.identify('ext-' + job.session.id)
      job.hooks.message('ANSWER_' + (job.session.team?.role ?? 'session'))
    }
  }, TEST_MS)

  afterEach(async () => {
    const current = live
    live = undefined
    if (current) await current.close()
    await Promise.all(temps.splice(0).map(dir => rm(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 75 })))
  }, TEST_MS)

  function server(): Live {
    if (!live) throw new Error('server closed')
    return live
  }

  async function call(path: string, body?: unknown, token?: string, origin?: string): Promise<CallResult> {
    const current = server()
    const res = await fetch(current.origin + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        ...(token === '' ? {} : { authorization: 'Bearer ' + (token ?? current.token) }),
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        ...(origin ? { origin } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    return { status: res.status, data: await res.json() as unknown }
  }

  async function workspace(): Promise<Snapshot> {
    const result = await call('/api/workspace')
    expect(result.status).toBe(200)
    return result.data as Snapshot
  }

  function projectSessions(snap: Snapshot): Session[] {
    return snap.sessions.filter(session => session.projectId === project.id)
  }

  async function waitFor(check: () => Promise<void>): Promise<void> {
    await vi.waitFor(check, { timeout: WAIT_MS, interval: 150 })
  }

  async function waitForStatus(id: string, expected: Status): Promise<Session> {
    let found: Session | undefined
    await waitFor(async () => {
      found = (await workspace()).sessions.find(session => session.id === id)
      expect(found?.status).toBe(expected)
    })
    if (!found) throw new Error('session missing')
    return found
  }

  async function waitForTeam(leadId: string, count: number): Promise<Session[]> {
    let members: Session[] = []
    await waitFor(async () => {
      members = (await workspace()).sessions
        .filter(session => session.team?.leadId === leadId)
        .sort((a, b) => (a.team?.index ?? 0) - (b.team?.index ?? 0))
      expect(members).toHaveLength(count)
    })
    return members
  }

  function expectDenied(result: CallResult, leaked: string[]): void {
    expect(result.status).toBeGreaterThanOrEqual(400)
    expect(errorText(result.data).length).toBeGreaterThan(0)
    const blob = JSON.stringify(result.data)
    for (const value of leaked) {
      expect(errorText(result.data)).not.toContain(value)
      expect(blob).not.toContain(value)
    }
    expect(blob).not.toContain(MARKER)
    expect(blob).not.toContain(DIRTY)
  }

  it('requires auth and rejects client location, writable, remote, and invalid assignments', async () => {
    expect((await call('/api/teams', teamBody(project.id), '')).status).toBe(401)
    expect((await call('/api/teams', teamBody(project.id), server().token, 'http://evil.test')).status).toBe(403)

    const injections = [
      teamBody(project.id, { writable: true }),
      teamBody(project.id, { location: repo }),
      teamBody(project.id, { location: join(profile, 'worktrees', 'forged') }),
      {
        ...teamBody(project.id),
        workers: [
          { role: 'Implementation', brief: 'Edit in a forged folder.', writable: true, location: repo },
          { role: 'Verification', brief: 'Verify the change.', writable: false },
        ],
      },
    ]
    for (const body of injections) {
      const result = await call('/api/teams', body)
      expect(result.status).toBe(400)
      expect(errorText(result.data).length).toBeGreaterThan(0)
    }

    expect((await call('/api/teams', teamBody(project.id, {
      workers: [{ role: 'Implementation', brief: 'Only one worker.', writable: false }],
    }))).status).toBe(400)
    expect((await call('/api/teams', teamBody(project.id, {
      workers: [
        { role: 'Lead', brief: 'Reserved role.', writable: false },
        { role: 'Verification', brief: 'Verify the change.', writable: false },
      ],
    }))).status).toBe(400)
    expect((await call('/api/teams', teamBody(project.id, {
      workers: [
        { role: 'Implementation', brief: 'First.', writable: false },
        { role: 'implementation', brief: 'Duplicate.', writable: false },
      ],
    }))).status).toBe(400)
    expect((await call('/api/teams', teamBody(project.id, {
      workers: [
        { role: 'Implementation', brief: '   ', writable: false },
        { role: 'Verification', brief: 'Verify the change.', writable: false },
      ],
    }))).status).toBe(400)

    const remote = await call('/api/projects', {
      name: 'Remote',
      remote: 'user@host',
      remotePath: '/srv/demo',
    })
    expect(remote.status).toBe(200)
    const remoteProject = remote.data as Project
    const remoteStart = await call('/api/teams', teamBody(remoteProject.id))
    expect(remoteStart.status).toBe(400)
    expect(errorText(remoteStart.data)).toMatch(/local project/i)

    expect(projectSessions(await workspace())).toEqual([])
    expect(cli).not.toHaveBeenCalled()
    expect(codex).not.toHaveBeenCalled()
  })

  it('runs a writer in a detached worktree, leaves the dirty checkout alone, and reviews the real diff', async () => {
    await writeFile(join(repo, 'tracked.txt'), DIRTY + '\n')
    await writeFile(join(repo, 'main-only.txt'), DIRTY + '\n')
    const mainBefore = {
      head: await gitOut(repo, ['rev-parse', 'HEAD']),
      tracked: await readFile(join(repo, 'tracked.txt'), 'utf8'),
      extra: await readFile(join(repo, 'main-only.txt'), 'utf8'),
    }

    let release!: () => void
    const gate = new Promise<void>(resolvePromise => { release = resolvePromise })
    const roots = new Map<string, string>()
    fx.impl = async job => {
      const role = job.session.team?.role ?? 'session'
      roots.set(role, job.project.root)
      if (job.session.writable) {
        expect(samePath(job.project.root, job.session.location)).toBe(true)
        expect(samePath(job.project.root, project.root)).toBe(false)
        expect(await gitOut(job.project.root, ['rev-parse', 'HEAD'])).toBe(originalHead)
        expect(await readFile(join(job.project.root, 'tracked.txt'), 'utf8')).toBe(COMMITTED)
        expect(existsSync(join(job.project.root, 'main-only.txt'))).toBe(false)
        await expect(gitOut(job.project.root, ['symbolic-ref', '-q', 'HEAD'])).rejects.toThrow()
        await writeFile(join(job.project.root, 'worker-change.ts'), 'export const mark = "' + MARKER + '"\n')
        // Deliberately omit changed() so Git is the only evidence of this edit.
      } else {
        expect(samePath(job.project.root, project.root)).toBe(true)
      }
      await hang(job, gate)
      job.hooks.identify('ext-' + job.session.id)
      job.hooks.message('ANSWER_' + role)
    }

    const started = await call('/api/teams', teamBody(project.id))
    expect(started.status).toBe(200)
    const lead = sessionOf(started.data)
    expect(lead.writable).toBe(false)
    expect(lead.team).toMatchObject({ leadId: lead.id, index: 0 })
    expect(samePath(lead.location, project.root)).toBe(true)

    const members = await waitForTeam(lead.id, 3)
    const writer = members.find(session => session.writable)
    const reader = members.find(session => session.team?.index !== 0 && !session.writable)
    if (!writer || !reader) throw new Error('team members missing')
    expect(writer.team?.base).toBe(originalHead)
    expect(samePath(writer.location, join(await realpath(profile), 'worktrees', writer.id))).toBe(true)
    expect(samePath(reader.location, project.root)).toBe(true)
    expect(samePath((await workspace()).sessions.find(session => session.id === lead.id)?.location ?? '', project.root)).toBe(true)

    await waitFor(async () => {
      expect(cli.mock.calls.length).toBeGreaterThanOrEqual(2)
    })
    expectDenied(await call('/api/sessions/' + writer.id + '/changes'), [writer.location, repo])
    expect(errorText((await call('/api/sessions/' + writer.id + '/changes')).data)).toMatch(/finish/i)

    release()
    await waitForStatus(lead.id, 'complete')
    expect(cli).toHaveBeenCalledTimes(3)
    expect(codex).not.toHaveBeenCalled()
    expect(samePath(roots.get('Implementation') ?? '', writer.location)).toBe(true)
    expect(samePath(roots.get('Verification') ?? '', project.root)).toBe(true)
    expect(samePath(roots.get('Lead') ?? '', project.root)).toBe(true)
    const summary = cli.mock.calls.find(([job]) => job.session.id === lead.id)?.[0]
    expect(summary?.prompt.includes(originalHead)).toBe(true)
    expect(summary?.prompt.includes('worker-change.ts')).toBe(true)
    expect(summary?.prompt.includes(MARKER)).toBe(false)
    expect((await workspace()).sessions.find(s => s.id === writer.id)?.changedFiles).toEqual(['worker-change.ts'])

    const finishedWriter = await waitForStatus(writer.id, 'complete')
    expect(finishedWriter.changedFiles).toEqual(['worker-change.ts'])
    expect(await gitOut(repo, ['rev-parse', 'HEAD'])).toBe(mainBefore.head)
    expect(await readFile(join(repo, 'tracked.txt'), 'utf8')).toBe(mainBefore.tracked)
    expect(await readFile(join(repo, 'main-only.txt'), 'utf8')).toBe(mainBefore.extra)
    expect(existsSync(join(repo, 'worker-change.ts'))).toBe(false)

    expect((await call('/api/sessions/' + writer.id + '/changes', undefined, '')).status).toBe(401)
    const review = await call('/api/sessions/' + writer.id + '/changes?location=' + encodeURIComponent(repo))
    expect(review.status).toBe(200)
    const git = gitOf(review.data)
    expect(git.files).toEqual(expect.arrayContaining([{ path: 'worker-change.ts', status: '??' }]))
    expect(git.diff).toContain(MARKER)
    expect(git.diff).not.toContain(DIRTY)
    expect(git.truncated).toBe(false)

    const ordinary = await call('/api/sessions', {
      projectId: project.id,
      provider: 'grok',
      model: 'grok-4',
      writable: false,
      prompt: 'Ordinary session',
      context: [],
    })
    expect(ordinary.status).toBe(200)
    const ordinarySession = sessionOf(ordinary.data)
    await waitForStatus(ordinarySession.id, 'complete')

    for (const id of [lead.id, reader.id, ordinarySession.id, 'missing-session']) {
      expectDenied(await call('/api/sessions/' + id + '/changes'), [writer.location, MARKER])
    }
  })

  it('rejects review when the saved location is forged or the worktree is missing', async () => {
    fx.impl = async job => {
      if (job.session.writable) {
        await writeFile(join(job.project.root, 'worker-change.ts'), 'export const mark = "' + MARKER + '"\n')
      }
      job.hooks.identify('ext-' + job.session.id)
      job.hooks.message('ANSWER_' + (job.session.team?.role ?? 'session'))
    }
    const started = await call('/api/teams', teamBody(project.id))
    expect(started.status).toBe(200)
    const lead = sessionOf(started.data)
    await waitForStatus(lead.id, 'complete')
    const writer = (await waitForTeam(lead.id, 3)).find(session => session.writable)
    if (!writer) throw new Error('writer missing')
    expect((await call('/api/sessions/' + writer.id + '/changes')).status).toBe(200)

    const current = live
    live = undefined
    if (current) await current.close()

    const db = new DatabaseSync(join(profile, 'synapse.db'))
    try {
      const row = db.prepare('SELECT data FROM sessions WHERE id=?').get(writer.id) as { data: string } | undefined
      if (!row) throw new Error('stored writer missing')
      const stored = JSON.parse(row.data) as Session
      stored.location = project.root
      db.prepare('UPDATE sessions SET data=? WHERE id=?').run(JSON.stringify(stored), writer.id)
    } finally {
      db.close()
    }

    live = await serve(profile, '', 0)
    expectDenied(await call('/api/sessions/' + writer.id + '/changes'), [writer.location, MARKER, repo])
    expect(errorText((await call('/api/sessions/' + writer.id + '/changes')).data)).toMatch(/location|worktree/i)

    const restored = live
    live = undefined
    if (restored) await restored.close()
    const restoreDb = new DatabaseSync(join(profile, 'synapse.db'))
    try {
      const row = restoreDb.prepare('SELECT data FROM sessions WHERE id=?').get(writer.id) as { data: string } | undefined
      if (!row) throw new Error('stored writer missing')
      const stored = JSON.parse(row.data) as Session
      stored.location = writer.location
      restoreDb.prepare('UPDATE sessions SET data=? WHERE id=?').run(JSON.stringify(stored), writer.id)
    } finally {
      restoreDb.close()
    }

    await rm(writer.location, { recursive: true, force: true, maxRetries: 8, retryDelay: 75 })
    live = await serve(profile, '', 0)
    expectDenied(await call('/api/sessions/' + writer.id + '/changes'), [MARKER, repo])
  })

  it('errors a non-Git writer setup without calling a provider', async () => {
    const plain = join(home, 'plain project')
    const plainVault = join(home, 'plain vault')
    await mkdir(plain)
    await mkdir(plainVault)
    const created = await call('/api/projects', { name: 'Plain', root: plain, vault: plainVault })
    expect(created.status).toBe(200)
    const plainProject = created.data as Project
    expect(existsSync(join(plainProject.root, '.git'))).toBe(false)

    const started = await call('/api/teams', teamBody(plainProject.id))
    expect(started.status).toBe(200)
    const lead = sessionOf(started.data)
    await waitForStatus(lead.id, 'error')
    expect(cli).not.toHaveBeenCalled()
    expect(codex).not.toHaveBeenCalled()
    const members = (await workspace()).sessions.filter(session => session.team?.leadId === lead.id)
    expect(members.every(session => session.status === 'error' || session.id === lead.id)).toBe(true)
    expect(members.find(s => s.id === lead.id)?.team?.pendingAssignments)
      .toEqual(workers(true).map(({role, brief}) => ({role, brief})))
    expect(members.some(session => session.writable && session.location !== plainProject.root)).toBe(false)
  })
})
