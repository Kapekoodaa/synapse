import { afterEach, expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { Conflict } from '../apps/server/src/files'
import * as files from '../apps/server/src/files'
import { Store } from '../apps/server/src/store'
import type { Note, Project } from '../packages/shared/src/model'

vi.mock('node:timers/promises', {spy:true})

const flags = { codex: false, grok: false, opencode: false }
const dirs: string[] = []
const stores: Store[] = []

afterEach(() => {
  vi.restoreAllMocks()
  vi.mocked(delay).mockReset()
  for (const store of stores.splice(0)) {
    try { store.db.close() } catch { /* already closed */ }
  }
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function temp(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  dirs.push(dir)
  return dir
}

function open(folder: string): Store {
  const store = new Store(folder)
  stores.push(store)
  return store
}

function close(store: Store): void {
  store.db.close()
  const index = stores.indexOf(store)
  if (index >= 0) stores.splice(index, 1)
}

function setup(): { store: Store; project: Project; vault: string; folder: string } {
  const folder = temp('synapse-consistency-')
  const vault = join(folder, 'vault')
  mkdirSync(vault)
  const store = open(join(folder, 'profile'))
  const project = store.addProject({
    name: 'Consistency', root: folder, vault, description: '', remote: '', remotePath: '',
  })
  return { store, project, vault, folder }
}

function noteAt(store: Store, projectId: string, path: string): Note {
  const note = store.snapshot(flags).notes.find((item) => item.projectId === projectId && item.path === path)
  if (!note) throw new Error(`missing note ${path}`)
  return note
}

it('upgrades a matching legacy draft on restart but preserves genuine file and task conflicts', async () => {
  const { store, project, folder, vault } = setup()
  const task = store.create(project, 'Todo.md', 'original', 'task')
  const legacy = files.bodyHash(task.body)
  const record = store.setDraft(task.id, {version:'', draft:{revision:legacy, body:'unsaved', kind:'task', done:false}})
  close(store)
  const reopened = open(join(folder, 'profile'))
  expect(reopened.draft(task.id)).toEqual({...record, draft:{...record.draft, revision:task.revision}})
  await expect(reopened.update(task.id, legacy, 'stale client', 'task', false)).rejects.toThrow(Conflict)
  const done = await reopened.update(task.id, task.revision, task.body, 'task', true)
  expect(reopened.draft(task.id)).toEqual(record)
  await reopened.update(task.id, done.revision, task.body, 'task', false)
  writeFileSync(join(vault, 'Todo.md'), 'external')
  reopened.refresh(project)
  expect(reopened.draft(task.id)).toEqual(record)
})

it('checks watcher changes against disk even for a path Synapse just saved', async () => {
  const {store, project, vault} = setup()
  const task = store.create(project, 'Todo.md', 'before', 'task')
  await store.update(task.id, task.revision, 'after', 'task', true)
  const changed = new Set([task.path])
  expect(store.matchesDisk(project, changed)).toBe(true)
  expect(store.matchesDisk(project, new Set(['other.md']))).toBe(false)
  writeFileSync(join(vault, task.path), 'other')
  expect(store.matchesDisk(project, changed)).toBe(false)
  store.rescan(project)
  expect(store.note(task.id).body).toBe('other')
})

it('checks the draft version before saving or trashing a note and consumes only the reviewed draft', async () => {
  const {store, project, vault} = setup()
  const note = store.create(project, 'Concurrent.md', 'original', 'task')
  const draft = {body:'unsaved', revision:note.revision, kind:note.kind, done:true}
  const first = store.setDraft(note.id, {version:'', draft})
  const latest = store.setDraft(note.id, {version:first.version, draft:{...draft,body:'another window'}})
  await expect(store.update(note.id, note.revision, 'stale', note.kind, false, first.version)).rejects.toThrow(Conflict)
  expect(() => store.trash(note.id, note.revision, first.version)).toThrow(Conflict)
  expect(readFileSync(join(vault, note.path), 'utf8')).toBe('original')
  expect(store.draft(note.id)).toEqual(latest)
  const saved = await store.update(note.id, note.revision, 'reviewed', note.kind, true, latest.version)
  expect(store.draft(note.id)).toEqual({version:'', draft:null})
  expect(saved.done).toBe(true)
  const last = store.setDraft(note.id, {version:'', draft:{...draft,revision:saved.revision}})
  store.trash(note.id, saved.revision, last.version)
  expect(store.draft(note.id).draft).toBeNull()
  expect(() => store.note(note.id)).toThrow(Conflict)
})

it('changes the public revision when a task is completed or a note kind changes', async () => {
  const { store, project } = setup()
  const task = store.create(project, 'Todo.md', 'ship it\n', 'task')
  const file = join(project.vault, task.path)
  utimesSync(file, 1700000000, 1700000000)
  const completed = await store.update(task.id, task.revision, task.body, 'task', true)
  expect(statSync(file).mtimeMs).toBe(1700000000000)
  expect(completed.done).toBe(true)
  expect(completed.body).toBe(task.body)
  expect(completed.revision).not.toBe(task.revision)

  const note = store.create(project, 'Memo.md', 'remember this\n', 'note')
  const retasked = await store.update(note.id, note.revision, note.body, 'task', false)
  expect(retasked.kind).toBe('task')
  expect(retasked.body).toBe(note.body)
  expect(retasked.revision).not.toBe(note.revision)
})

it('rejects stale metadata, body, rename, and trash attempts after a revision change', async () => {
  const { store, project, vault } = setup()
  const task = store.create(project, 'Todo.md', 'ship it\n', 'task')
  const stale = task.revision
  const completed = await store.update(task.id, task.revision, task.body, 'task', true)

  await expect(store.update(task.id, stale, task.body, 'note', false)).rejects.toThrow(Conflict)
  await expect(store.update(task.id, stale, 'rewritten\n', 'task', true)).rejects.toThrow(Conflict)
  await expect(store.rename(task.id, stale, 'Done.md')).rejects.toThrow(Conflict)
  expect(() => store.trash(task.id, stale)).toThrow(Conflict)

  const current = store.note(task.id)
  expect(current).toMatchObject({ path: 'Todo.md', kind: 'task', done: true, body: 'ship it\n', revision: completed.revision })
  expect(readFileSync(join(vault, 'Todo.md'), 'utf8')).toBe('ship it\n')

  const note = store.create(project, 'Memo.md', 'remember this\n', 'note')
  const previous = note.revision
  await store.update(note.id, note.revision, note.body, 'memory', false)
  await expect(store.update(note.id, previous, 'changed\n', 'memory', false)).rejects.toThrow(Conflict)
  await expect(store.rename(note.id, previous, 'Memory.md')).rejects.toThrow(Conflict)
  expect(() => store.trash(note.id, previous)).toThrow(Conflict)
  expect(store.note(note.id)).toMatchObject({ path: 'Memo.md', kind: 'memory', body: 'remember this\n' })
})

it('lets a matching token reopen a completed task and save a later body edit', async () => {
  const { store, project } = setup()
  const task = store.create(project, 'Todo.md', 'ship it\n', 'task')
  const completed = await store.update(task.id, task.revision, task.body, 'task', true)
  const reopened = await store.update(completed.id, completed.revision, completed.body, 'task', false)
  expect(reopened.done).toBe(false)
  expect(reopened.kind).toBe('task')
  expect(reopened.body).toBe(completed.body)

  const edited = await store.update(reopened.id, reopened.revision, 'ship it now\n', 'task', false)
  expect(edited.body).toBe('ship it now\n')
  expect(store.note(task.id).body).toBe('ship it now\n')
})

it('persists kind, completion, and the public revision across store restart', async () => {
  const { store, project, folder } = setup()
  const task = store.create(project, 'Todo.md', 'ship it\n', 'task')
  const completed = await store.update(task.id, task.revision, task.body, 'task', true)
  const memory = store.create(project, 'Memo.md', 'remember this\n', 'note')
  const retasked = await store.update(memory.id, memory.revision, memory.body, 'memory', false)
  close(store)

  const restored = open(join(folder, 'profile'))
  const keptTask = restored.note(completed.id)
  const keptMemory = restored.note(retasked.id)
  expect(keptTask).toMatchObject({
    path: 'Todo.md', kind: 'task', done: true, body: 'ship it\n', revision: completed.revision,
  })
  expect(keptMemory).toMatchObject({
    path: 'Memo.md', kind: 'memory', body: 'remember this\n', revision: retasked.revision,
  })

  const reopened = await restored.update(keptTask.id, keptTask.revision, keptTask.body, 'task', false)
  expect(reopened.done).toBe(false)
  expect(restored.search('remember')).toContain(keptMemory.id)
})

it('still rejects updates, renames, and trash after an external disk edit', async () => {
  const { store, project, vault } = setup()
  const note = store.create(project, 'Live.md', 'original body\n', 'note')
  writeFileSync(join(vault, 'Live.md'), 'external body\n')

  await expect(store.update(note.id, note.revision, 'local overwrite\n', 'note', false)).rejects.toThrow(Conflict)
  await expect(store.rename(note.id, note.revision, 'Moved.md')).rejects.toThrow(Conflict)
  expect(() => store.trash(note.id, note.revision)).toThrow(Conflict)
  expect(readFileSync(join(vault, 'Live.md'), 'utf8')).toBe('external body\n')

  const task = store.create(project, 'Todo.md', 'ship it\n', 'task')
  const completed = await store.update(task.id, task.revision, task.body, 'task', true)
  writeFileSync(join(vault, 'Todo.md'), 'external task\n')
  await expect(store.update(completed.id, completed.revision, completed.body, 'task', false)).rejects.toThrow(Conflict)
  expect(() => store.trash(completed.id, completed.revision)).toThrow(Conflict)
  expect(readFileSync(join(vault, 'Todo.md'), 'utf8')).toBe('external task\n')
})

it('refreshes search immediately after an update and keeps a single hit after rescan', async () => {
  const { store, project } = setup()
  const note = store.create(project, 'Find.md', 'alpha-token body\n', 'note')
  store.create(project, 'Other.md', 'unrelated sibling\n', 'note')
  expect(store.search('alpha-token')).toEqual([note.id])

  const updated = await store.update(note.id, note.revision, 'bravo-token body\n', 'note', false)
  expect(store.search('bravo-token')).toEqual([updated.id])
  expect(store.search('alpha-token')).toEqual([])

  store.rescan(project)
  store.rescan(project)
  expect(store.search('bravo-token')).toEqual([updated.id])
  expect(store.search('bravo-token').filter((id) => id === updated.id)).toHaveLength(1)
  expect(noteAt(store, project.id, 'Find.md').body).toBe('bravo-token body\n')
})

it('does not rescan unrelated notes when updating one note', async () => {
  const { store, project } = setup()
  const target = store.create(project, 'Target.md', 'target body\n', 'note')
  store.create(project, 'Sibling.md', 'sibling body\n', 'note')
  store.create(project, 'nested/Other.md', 'nested body\n', 'note')

  const spy = vi.spyOn(files, 'readVault')
  store.rescan(project)
  expect(spy.mock.calls.length).toBeGreaterThan(0)
  spy.mockClear()

  const updated = await store.update(target.id, target.revision, 'target edited\n', 'note', false)
  expect(updated.body).toBe('target edited\n')
  expect(spy).not.toHaveBeenCalled()
  expect(store.note(target.id).body).toBe('target edited\n')
  expect(noteAt(store, project.id, 'Sibling.md').body).toBe('sibling body\n')
  spy.mockRestore()
})

it('retries a busy replacement but refuses a concurrent edit during the wait', async () => {
  const {store, project, vault} = setup()
  const note = store.create(project, 'Busy.md', 'original', 'note')
  const busy = Object.assign(new Error('busy'), {code:process.platform === 'win32' ? 'EPERM' : 'EBUSY', syscall:'rename'})
  const write = vi.spyOn(files, 'writeNote').mockImplementationOnce(() => { throw busy })
  const saved = await store.update(note.id, note.revision, 'first', 'note', false)
  // The injected lock can overlap a real Windows reader. Every failed attempt
  // must be a busy replacement, and exactly one attempt may commit.
  const attempts = write.mock.results
  expect(attempts[0]).toEqual({type:'throw', value:busy})
  expect(attempts.length).toBeLessThanOrEqual(files.replacementDelays.length + 1)
  for(const result of attempts.slice(0,-1)){
    expect(result.type).toBe('throw')
    expect(files.isBusyReplacement(result.value)).toBe(true)
  }
  expect(attempts.at(-1)?.type).toBe('return')
  expect(saved.body).toBe('first')
  expect(readFileSync(join(vault, note.path), 'utf8')).toBe('first')
  write.mockClear()
  write.mockImplementationOnce(() => { throw busy })
  const pending = store.update(note.id, saved.revision, 'second', 'note', false)
  writeFileSync(join(vault, note.path), 'external')
  await expect(pending).rejects.toThrow(Conflict)
  expect(readFileSync(join(vault, note.path), 'utf8')).toBe('external')
  expect(write).toHaveBeenCalledTimes(2)
})

it('limits replacement retries and immediately propagates other filesystem errors', async () => {
  const failure = Object.assign(new Error('busy'), {code:'EBUSY', syscall:'open'})
  const save = vi.fn(() => { throw failure })
  await expect(files.saveWithRetry(save)).rejects.toBe(failure)
  expect(save).toHaveBeenCalledOnce()
  save.mockClear()
  failure.syscall = 'rename'
  const waits = vi.mocked(delay).mockResolvedValue(undefined)
  await expect(files.saveWithRetry(save)).rejects.toBe(failure)
  expect(waits.mock.calls.map(args=>args[0])).toEqual([15,40,100,250,500,1000])
  expect(save).toHaveBeenCalledTimes(7)
})
