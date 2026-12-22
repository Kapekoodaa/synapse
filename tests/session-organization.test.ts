import { afterEach, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Store } from '../apps/server/src/store'
import type { Session } from '../packages/shared/src/model'

const dirs: string[] = []
const stores: Store[] = []

afterEach(() => {
  for (const store of stores.splice(0)) {
    try { store.db.close() } catch { /* already closed */ }
  }
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function open(folder?: string): { store: Store; folder: string } {
  const path = folder ?? mkdtempSync(join(tmpdir(), 'synapse-session-org-'))
  if (!folder) dirs.push(path)
  const store = new Store(path)
  stores.push(store)
  return { store, folder: path }
}

function close(store: Store): void {
  store.db.close()
  const index = stores.indexOf(store)
  if (index >= 0) stores.splice(index, 1)
}

function session(overrides: Partial<Session> = {}): Session {
  return {
    id: 'sess-org',
    projectId: 'welcome',
    title: 'Original title',
    provider: 'codex',
    model: 'test',
    externalId: 'ext-1',
    status: 'complete',
    context: ['note-1'],
    updated: 42,
    writable: true,
    location: 'C:\\project',
    changedFiles: ['app.ts'],
    ...overrides,
  }
}

function saved(store: Store, id = 'sess-org'): Session {
  const found = store.sessions().find((item) => item.id === id)
  if (!found) throw new Error(`missing session ${id}`)
  return found
}

it('renames, pins and archives a session without changing identity or history', () => {
  const { store } = open()
  const original = session()
  store.saveSession(original)
  store.append(original.id, 'user', 'keep this turn')
  const events = store.events(original.id)

  const renamed = store.organizeSession(original.id, { title: '  Review notes  ' })
  expect(renamed).toMatchObject({
    id: original.id,
    projectId: original.projectId,
    title: 'Review notes',
    provider: original.provider,
    model: original.model,
    externalId: original.externalId,
    status: original.status,
    context: original.context,
    updated: original.updated,
    writable: original.writable,
    location: original.location,
    changedFiles: original.changedFiles,
  })

  const pinned = store.organizeSession(original.id, { pinned: true })
  expect(pinned).toMatchObject({ title: 'Review notes', pinned: true, archived: false, updated: 42 })

  const archived = store.organizeSession(original.id, { archived: true })
  expect(archived).toMatchObject({ title: 'Review notes', pinned: false, archived: true, updated: 42 })
  expect(store.events(original.id)).toEqual(events)
  expect(saved(store)).toEqual(archived)
})

it('unarchives when pinning and unpins when archiving', () => {
  const { store } = open()
  store.saveSession(session())
  store.organizeSession('sess-org', { archived: true })
  expect(saved(store)).toMatchObject({ pinned: false, archived: true })

  const pinned = store.organizeSession('sess-org', { pinned: true })
  expect(pinned).toMatchObject({ pinned: true, archived: false })

  const archived = store.organizeSession('sess-org', { archived: true })
  expect(archived).toMatchObject({ pinned: false, archived: true })
})

it('persists organizer state across reopen', () => {
  const { store, folder } = open()
  store.saveSession(session())
  store.organizeSession('sess-org', { title: 'Pinned work', pinned: true })
  close(store)

  const reopened = open(folder).store
  expect(saved(reopened)).toMatchObject({
    title: 'Pinned work',
    pinned: true,
    archived: false,
    updated: 42,
    provider: 'codex',
    writable: true,
    externalId: 'ext-1',
  })

  reopened.organizeSession('sess-org', { archived: true })
  close(reopened)
  expect(saved(open(folder).store)).toMatchObject({
    title: 'Pinned work',
    pinned: false,
    archived: true,
    updated: 42,
  })
})

it('keeps organizer state when a stale provider write updates run fields', () => {
  const { store } = open()
  const original = session({ status: 'running', updated: 10 })
  store.saveSession(original)
  const stale = { ...saved(store) }
  store.organizeSession(original.id, { title: 'User title', pinned: true })

  store.saveSession({
    ...stale,
    title: 'Provider title',
    status: 'waiting',
    updated: 99,
    context: ['note-2'],
    changedFiles: ['app.ts', 'lib.ts'],
    externalId: 'ext-1',
  })

  expect(saved(store)).toMatchObject({
    title: 'User title',
    pinned: true,
    archived: false,
    status: 'waiting',
    updated: 99,
    context: ['note-2'],
    changedFiles: ['app.ts', 'lib.ts'],
    provider: 'codex',
    writable: true,
    id: original.id,
    projectId: original.projectId,
  })
})

it('unarchives when an archived session becomes active', () => {
  const { store } = open()
  store.saveSession(session({ status: 'complete' }))
  store.organizeSession('sess-org', { title: 'Later follow-up', archived: true })
  const stale = { ...saved(store), archived: true, pinned: false }

  store.saveSession({ ...stale, status: 'running', updated: 77, title: 'stale' })
  expect(saved(store)).toMatchObject({
    title: 'Later follow-up',
    archived: false,
    pinned: false,
    status: 'running',
    updated: 77,
  })

  store.saveSession({ ...saved(store), status: 'complete', updated: 88 })
  store.organizeSession('sess-org', { archived: true })
  store.saveSession({ ...saved(store), status: 'waiting', updated: 90, title: 'stale wait' })
  expect(saved(store)).toMatchObject({
    title: 'Later follow-up',
    archived: false,
    status: 'waiting',
    updated: 90,
  })

  store.saveSession({ ...saved(store), status: 'complete', updated: 95 })
  store.organizeSession('sess-org', { archived: true })
  store.saveSession({ ...saved(store), status: 'complete', updated: 99, title: 'stale again' })
  expect(saved(store)).toMatchObject({
    title: 'Later follow-up',
    archived: true,
    pinned: false,
    status: 'complete',
    updated: 99,
  })
})

it('rejects invalid edits, contradictory flags, active archives and unknown IDs', () => {
  const { store } = open()
  store.saveSession(session())
  store.saveSession(session({ id: 'sess-run', status: 'running', title: 'Live' }))
  store.saveSession(session({ id: 'sess-wait', status: 'waiting', title: 'Wait' }))
  const before = saved(store)

  expect(() => store.organizeSession('sess-org', { title: '   ' })).toThrow(/title/i)
  expect(() => store.organizeSession('sess-org', { title: '' })).toThrow(/title/i)
  expect(() => store.organizeSession('sess-org', { title: 'two\nlines' })).toThrow(/single line/i)
  expect(() => store.organizeSession('sess-org', { title: 'x'.repeat(101) })).toThrow(/100/)
  expect(() => store.organizeSession('sess-org', { pinned: 'yes' as unknown as boolean })).toThrow(/Invalid session organization/)
  expect(() => store.organizeSession('sess-org', { archived: 1 as unknown as boolean })).toThrow(/Invalid session organization/)
  expect(() => store.organizeSession('sess-org', { pinned: true, archived: true })).toThrow(/pinned and archived/)
  expect(() => store.organizeSession('sess-org', {})).toThrow(/Invalid session organization/)
  expect(() => store.organizeSession('missing', { pinned: true })).toThrow('Unknown session')
  expect(() => store.organizeSession('', { pinned: true })).toThrow(/Invalid session id/)
  expect(() => store.organizeSession('bad\nid', { title: 'Nope' })).toThrow(/Invalid session id/)
  expect(() => store.organizeSession('sess-run', { archived: true })).toThrow(/Stop the session/)
  expect(() => store.organizeSession('sess-wait', { archived: true })).toThrow(/Stop the session/)

  expect(saved(store)).toEqual(before)
  expect(saved(store, 'sess-run').archived).toBeUndefined()
  expect(saved(store, 'sess-wait').status).toBe('waiting')

  const allowed = store.organizeSession('sess-run', { title: 'x'.repeat(100), pinned: true })
  expect(allowed).toMatchObject({ title: 'x'.repeat(100), pinned: true, status: 'running', updated: 42 })
})
