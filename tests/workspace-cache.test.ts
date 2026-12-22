import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { serve } from '../apps/server/src/server'
import type { Note, Project, Session, WorkspaceResponse } from '../packages/shared/src/model'

vi.mock('../apps/server/src/cli', () => ({
  available: () => false,
  runCli: async () => undefined,
}))

vi.mock('../apps/server/src/codex', () => ({
  runCodex: async () => undefined,
}))

const VERSION_HEADER = 'x-synapse-notes-version'

type Live = Awaited<ReturnType<typeof serve>>
type Workspace = WorkspaceResponse & { notes: Note[] }
type CachedWorkspace = Omit<WorkspaceResponse, 'notes'>

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function notesVersionOf(data: unknown): string {
  if (!isRecord(data) || typeof data.notesVersion !== 'string' || !data.notesVersion) {
    throw new Error('workspace response missing notesVersion')
  }
  return data.notesVersion
}

function fullSnapshot(data: unknown): Workspace {
  const version = notesVersionOf(data)
  if (!isRecord(data) || !Array.isArray(data.notes)) throw new Error('full workspace snapshot missing notes')
  return { ...(data as WorkspaceResponse), notes: data.notes as Note[], notesVersion: version }
}

function cachedSnapshot(data: unknown): CachedWorkspace {
  const version = notesVersionOf(data)
  if (!isRecord(data)) throw new Error('cached workspace response missing metadata')
  if (Object.hasOwn(data, 'notes')) throw new Error('cached workspace response included notes')
  return { ...(data as WorkspaceResponse), notesVersion: version }
}

describe('workspace notes cache', () => {
  let folder = ''
  let live: Live | undefined
  let project: Project

  beforeEach(async () => {
    folder = await mkdtemp(join(tmpdir(), 'synapse-cache-'))
    live = await serve(folder, '', 0)
    const created = await call('/api/projects', { name: 'Cache' })
    expect(created.status).toBe(200)
    project = created.data as Project
  })

  afterEach(async () => {
    const current = live
    live = undefined
    if (current) await current.close()
    if (folder) await rm(folder, { recursive: true, force: true })
  })

  function server(): Live {
    if (!live) throw new Error('server closed')
    return live
  }

  async function call(path: string, body?: unknown, extra?: Record<string, string>) {
    const current = server()
    const res = await fetch(current.origin + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        authorization: 'Bearer ' + current.token,
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        ...extra,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    return { status: res.status, data: await res.json() as unknown }
  }

  async function workspace(version?: string) {
    const result = await call('/api/workspace', undefined, version ? { [VERSION_HEADER]: version } : undefined)
    const detail = isRecord(result.data) && typeof result.data.error === 'string' ? result.data.error : 'workspace request failed'
    expect(result.status, detail).toBe(200)
    return result.data
  }

  async function createNote(path: string, body: string, kind: Note['kind'] = 'note') {
    const created = await call('/api/notes', { projectId: project.id, kind, path, body })
    expect(created.status).toBe(200)
    return created.data as Note
  }

  async function expectCached(version: string) {
    const cached = cachedSnapshot(await workspace(version))
    expect(cached.notesVersion).toBe(version)
    expect(cached.projects.some(item => item.id === project.id)).toBe(true)
    expect(cached.sessions).toEqual(expect.any(Array))
    expect(cached.positions).toEqual(expect.any(Object))
    expect(cached.warnings).toEqual(expect.any(Array))
    expect(cached.providers).toEqual({
      codex: expect.any(Boolean),
      grok: expect.any(Boolean),
      opencode: expect.any(Boolean),
    })
    return cached
  }

  async function expectInvalidated(previous: string, check: (notes: Note[]) => void) {
    const fresh = fullSnapshot(await workspace())
    expect(fresh.notesVersion).not.toBe(previous)
    check(fresh.notes)
    const stale = fullSnapshot(await workspace(previous))
    expect(stale.notesVersion).toBe(fresh.notesVersion)
    check(stale.notes)
    await expectCached(fresh.notesVersion)
    return fresh
  }

  it('returns a full snapshot without a version header and omits notes when the version matches', async () => {
    const note = await createNote('inbox/hello.md', 'cache-body')
    const full = fullSnapshot(await workspace())
    expect(full.notes.some(item => item.id === note.id && item.body === 'cache-body')).toBe(true)
    const again = fullSnapshot(await workspace())
    expect(again.notesVersion).toBe(full.notesVersion)
    expect(again.notes.some(item => item.id === note.id)).toBe(true)
    await expectCached(full.notesVersion)
  })

  it('returns a full snapshot when the notes version does not match', async () => {
    const note = await createNote('inbox/hello.md', 'cache-body')
    const full = fullSnapshot(await workspace())
    const mismatched = fullSnapshot(await workspace(full.notesVersion + '-stale'))
    expect(mismatched.notesVersion).toBe(full.notesVersion)
    expect(mismatched.notes.some(item => item.id === note.id && item.body === 'cache-body')).toBe(true)
  })

  it('keeps the notes version across position and session changes', async () => {
    const note = await createNote('inbox/hello.md', 'cache-body')
    const before = fullSnapshot(await workspace())
    expect((await call('/api/position/' + note.id, { x: 40, y: 80 })).status).toBe(200)
    const moved = await expectCached(before.notesVersion)
    expect(moved.positions[note.id]).toEqual({ x: 40, y: 80 })
    expect(fullSnapshot(await workspace()).notesVersion).toBe(before.notesVersion)

    const started = await call('/api/sessions', {
      projectId: project.id,
      provider: 'grok',
      model: 'synthetic',
      writable: false,
      prompt: 'cache-session',
      context: [],
    })
    expect(started.status).toBe(200)
    const session = started.data as Session
    await vi.waitFor(async () => {
      const current = fullSnapshot(await workspace()).sessions.find(item => item.id === session.id)
      expect(current && current.status !== 'running' && current.status !== 'waiting').toBe(true)
    })
    const afterSession = await expectCached(before.notesVersion)
    expect(afterSession.sessions.some(item => item.id === session.id)).toBe(true)
    expect(fullSnapshot(await workspace()).notes.some(item => item.id === note.id)).toBe(true)
  })

  it('invalidates the notes version after note edits, task completion, rename, and refresh', async () => {
    const note = await createNote('inbox/hello.md', 'cache-body')
    const task = await createNote('tasks/todo.md', 'do-this', 'task')
    let version = fullSnapshot(await workspace()).notesVersion

    expect((await call('/api/notes/' + note.id, {
      revision: note.revision, body: 'cache-body-updated', kind: 'note', done: false,
    })).status).toBe(200)
    version = (await expectInvalidated(version, notes => {
      expect(notes.find(item => item.id === note.id)?.body).toBe('cache-body-updated')
    })).notesVersion

    const currentTask = fullSnapshot(await workspace()).notes.find(item => item.id === task.id)
    if (!currentTask) throw new Error('task missing')
    expect((await call('/api/notes/' + task.id, {
      revision: currentTask.revision, body: currentTask.body, kind: 'task', done: true,
    })).status).toBe(200)
    version = (await expectInvalidated(version, notes => {
      const done = notes.find(item => item.id === task.id)
      expect(done?.done).toBe(true)
      expect(done?.body).toBe('do-this')
    })).notesVersion

    const currentNote = fullSnapshot(await workspace()).notes.find(item => item.id === note.id)
    if (!currentNote) throw new Error('note missing')
    expect((await call('/api/notes/' + note.id + '/rename', {
      revision: currentNote.revision, path: 'archive/renamed.md',
    })).status).toBe(200)
    version = (await expectInvalidated(version, notes => {
      const renamed = notes.find(item => item.id === note.id)
      expect(renamed?.path).toBe('archive/renamed.md')
      expect(renamed?.title).toBe('renamed')
    })).notesVersion

    await writeFile(join(project.vault, 'external.md'), 'from-disk')
    expect((await call('/api/projects/' + project.id + '/refresh', {})).status).toBe(200)
    await expectInvalidated(version, notes => {
      expect(notes.some(item => item.path === 'external.md' && item.body === 'from-disk')).toBe(true)
    })
  })
})
