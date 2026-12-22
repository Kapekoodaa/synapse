import { afterEach, expect, it, vi } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { Conflict } from '../apps/server/src/files'
import * as files from '../apps/server/src/files'
import { Store } from '../apps/server/src/store'
import { planRename } from '../packages/shared/src/rename'
import type { Note, Project } from '../packages/shared/src/model'

vi.mock('node:timers/promises', {spy:true})
vi.mock('node:fs', async importOriginal => {
  const io = await importOriginal<typeof import('node:fs')>()
  return {...io, renameSync:vi.fn(io.renameSync)}
})
const nativeFs = await vi.importActual<typeof import('node:fs')>('node:fs')

const flags = { codex: false, grok: false, opencode: false }
const dirs: string[] = []
const stores: Store[] = []

afterEach(() => {
  vi.restoreAllMocks()
  vi.mocked(delay).mockReset()
  vi.mocked(renameSync).mockReset()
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
  const folder = temp('synapse-rename-store-')
  const vault = join(folder, 'vault')
  mkdirSync(vault)
  const store = open(join(folder, 'profile'))
  const project = store.addProject({
    name: 'Rename', root: folder, vault, description: '', remote: '', remotePath: '',
  })
  return { store, project, vault: project.vault, folder }
}

function noteAt(store: Store, projectId: string, path: string): Note {
  const note = store.snapshot(flags).notes.find((item) => item.projectId === projectId && item.path === path)
  if (!note) throw new Error(`missing note ${path}`)
  return note
}

function projectNotes(store: Store, projectId: string): Note[] {
  return store.snapshot(flags).notes.filter((item) => item.projectId === projectId)
}

function reviewedLinks(store: Store, projectId: string, id: string, path: string): { id: string; revision: string }[] {
  return planRename(projectNotes(store, projectId), id, path).map((edit) => ({ id: edit.id, revision: edit.revision }))
}

function disk(vault: string, path: string): string {
  return readFileSync(join(vault, path), 'utf8')
}

it('renames a note, rewrites alias and self links, and persists the new paths', async () => {
  const { store, project, vault, folder } = setup()
  const alpha = store.create(project, 'Alpha.md', 'self [[Alpha|me]] and [[Alpha.md#Top|alias]]\n', 'note')
  const from = store.create(project, 'From.md', 'see [[Alpha]] and [[Alpha|there]]\n', 'note')
  store.create(project, 'Other.md', 'unrelated [[From]]\n', 'note')
  const links = reviewedLinks(store, project.id, alpha.id, 'Renamed.md')
  expect(links.map((entry) => entry.id).sort()).toEqual([alpha.id, from.id].sort())

  const renamed = await store.rename(alpha.id, alpha.revision, 'Renamed.md', links)
  expect(renamed).toMatchObject({
    id: alpha.id,
    path: 'Renamed.md',
    title: 'Renamed',
    body: 'self [[Renamed|me]] and [[Renamed.md#Top|alias]]\n',
  })
  expect(store.note(from.id).body).toBe('see [[Renamed]] and [[Renamed|there]]\n')
  expect(noteAt(store, project.id, 'Other.md').body).toBe('unrelated [[From]]\n')
  expect(existsSync(join(vault, 'Alpha.md'))).toBe(false)
  expect(disk(vault, 'Renamed.md')).toBe('self [[Renamed|me]] and [[Renamed.md#Top|alias]]\n')
  expect(disk(vault, 'From.md')).toBe('see [[Renamed]] and [[Renamed|there]]\n')
  expect(disk(vault, 'Other.md')).toBe('unrelated [[From]]\n')

  close(store)
  const restored = open(join(folder, 'profile'))
  expect(restored.note(alpha.id)).toMatchObject({
    path: 'Renamed.md',
    title: 'Renamed',
    body: 'self [[Renamed|me]] and [[Renamed.md#Top|alias]]\n',
  })
  expect(restored.note(from.id).body).toBe('see [[Renamed]] and [[Renamed|there]]\n')
  expect(existsSync(join(vault, 'Alpha.md'))).toBe(false)
  expect(disk(vault, 'Renamed.md')).toBe('self [[Renamed|me]] and [[Renamed.md#Top|alias]]\n')
})

it('refuses omitted, wrong, or stale reviewed links without writing', async () => {
  const { store, project, vault } = setup()
  const alpha = store.create(project, 'Alpha.md', 'self [[Alpha|me]]\n', 'note')
  const from = store.create(project, 'From.md', 'see [[Alpha]]\n', 'note')
  const originalAlpha = disk(vault, 'Alpha.md')
  const originalFrom = disk(vault, 'From.md')
  const links = reviewedLinks(store, project.id, alpha.id, 'Renamed.md')

  await expect(store.rename(alpha.id, alpha.revision, 'Renamed.md', [])).rejects.toThrow(Conflict)
  await expect(store.rename(alpha.id, alpha.revision, 'Renamed.md', [{ id: from.id, revision: from.revision }])).rejects.toThrow(Conflict)
  await expect(store.rename(alpha.id, alpha.revision, 'Renamed.md', links.map((entry) => (
    entry.id === from.id ? { ...entry, revision: 'stale-reviewed' } : entry
  )))).rejects.toThrow(Conflict)

  writeFileSync(join(vault, 'From.md'), 'changed source [[Alpha]]\n')
  await expect(store.rename(alpha.id, alpha.revision, 'Renamed.md', links)).rejects.toThrow(Conflict)

  expect(existsSync(join(vault, 'Renamed.md'))).toBe(false)
  expect(disk(vault, 'Alpha.md')).toBe(originalAlpha)
  expect(disk(vault, 'From.md')).toBe('changed source [[Alpha]]\n')
  expect(store.note(alpha.id)).toMatchObject({ path: 'Alpha.md', body: originalAlpha })
  expect(originalFrom).toBe('see [[Alpha]]\n')
})

it('blocks a rename when another linked note still has a draft', async () => {
  const { store, project, vault } = setup()
  const alpha = store.create(project, 'Alpha.md', 'self [[Alpha]]\n', 'note')
  const from = store.create(project, 'From.md', 'see [[Alpha]]\n', 'note')
  const links = reviewedLinks(store, project.id, alpha.id, 'Renamed.md')
  store.setDraft(from.id, {
    version: '',
    draft: { body: 'unsaved [[Alpha]]\n', kind: 'note', done: false, revision: from.revision },
  })

  await expect(store.rename(alpha.id, alpha.revision, 'Renamed.md', links)).rejects.toThrow(Conflict)
  expect(existsSync(join(vault, 'Renamed.md'))).toBe(false)
  expect(disk(vault, 'Alpha.md')).toBe('self [[Alpha]]\n')
  expect(disk(vault, 'From.md')).toBe('see [[Alpha]]\n')
  expect(store.note(alpha.id).path).toBe('Alpha.md')
  expect(store.note(from.id).body).toBe('see [[Alpha]]\n')
  expect(store.draft(from.id).draft?.body).toBe('unsaved [[Alpha]]\n')
})

it('allows a rename after undoing edits and clears only redundant drafts on success', async () => {
  const {store, project} = setup()
  const target = store.create(project, 'Alpha.md', 'alpha', 'note')
  const source = store.create(project, 'From.md', 'see [[Alpha]]', 'task')
  const links = reviewedLinks(store, project.id, target.id, 'Moved.md')
  const unchanged = (note: Note) => ({body:note.body, kind:note.kind, done:!!note.done, revision:note.revision})
  const held = store.setDraft(target.id, {version:'', draft:unchanged(target)})
  const task = store.setDraft(source.id, {version:'', draft:{...unchanged(source), done:true}})

  await expect(store.rename(target.id, target.revision, 'Moved.md', links)).rejects.toThrow(/From\.md/)
  expect(store.draft(target.id)).toEqual(held)
  expect(store.draft(source.id)).toEqual(task)
  store.setDraft(source.id, {version:task.version, draft:unchanged(source)})
  expect((await store.rename(target.id, target.revision, 'Moved.md', links)).path).toBe('Moved.md')
  expect(store.note(source.id).body).toBe('see [[Moved]]')
  for (const note of [target, source]) expect(store.draft(note.id)).toEqual({version:'', draft:null})
})

it('refuses to detach a draft from a renamed note or a missing destination', async () => {
  const {store, project, vault} = setup()
  const note = store.create(project, 'Alpha.md', 'alpha', 'note')
  const other = store.create(project, 'Dest.md', 'dest', 'task')
  const draft = store.setDraft(other.id, {version:'', draft:{
    body:'unsaved dest', revision:other.revision, kind:'task', done:true,
  }})
  await expect(store.rename(other.id, other.revision, 'Else.md', [])).rejects.toThrow(Conflict)
  rmSync(join(vault, 'Dest.md'))
  store.refresh(project)
  await expect(store.rename(note.id, note.revision, 'Dest.md', [])).rejects.toThrow(Conflict)
  expect(() => store.create(project, 'Dest.md', 'new', 'note')).toThrow(Conflict)
  expect(disk(vault, 'Alpha.md')).toBe('alpha')
  writeFileSync(join(vault, 'Dest.md'), 'dest')
  store.refresh(project)
  expect(store.note(other.id).path).toBe('Dest.md')
  expect(store.draft(other.id)).toEqual(draft)
})

it('retains the original note ID and an external edit during rollback of a self link', async () => {
  const {store, project, vault} = setup()
  const target = store.create(project, 'Alpha.md', '[[Alpha]]', 'task')
  const source = store.create(project, 'From.md', '[[Alpha]]', 'note')
  const links = reviewedLinks(store, project.id, target.id, 'Moved.md')
  const move = files.moveNote
  vi.spyOn(files, 'moveNote').mockImplementationOnce((project, from, to, expected) => {
    writeFileSync(join(vault, from), 'edited outside Synapse')
    move(project, from, to, expected)
  })
  await expect(store.rename(target.id, target.revision, 'Moved.md', links)).rejects.toThrow(Conflict)
  expect(store.note(target.id)).toMatchObject({path:'Alpha.md', body:'edited outside Synapse', kind:'task'})
  expect(store.note(source.id).body).toBe('[[Alpha]]')
  expect(existsSync(join(vault, 'Moved.md'))).toBe(false)
})

function busyReplacement() {
  return Object.assign(new Error('File is open in another process'), {
    code:process.platform === 'win32' ? 'EPERM' : 'EBUSY', syscall:'rename',
  })
}

// Isolate fault schedules from unrelated Windows reader locks. Other cases
// exercise the native rename through the same file and store code.
function completeReplacement(tmp: Parameters<typeof renameSync>[0], dest: Parameters<typeof renameSync>[1]) {
  nativeFs.writeFileSync(dest, nativeFs.readFileSync(tmp))
  nativeFs.unlinkSync(tmp)
}

it('waits outside SQLite for a cleanly blocked plain move and refuses a newly occupied destination', async () => {
  const {store, project, vault} = setup()
  const note = store.create(project, 'One.md', 'original', 'note')
  const move = vi.spyOn(files, 'moveNote').mockImplementationOnce(() => { throw new files.BusyNoteMove() })
  const pending = store.rename(note.id,note.revision,'Two.md',[])
  expect(store.db.isTransaction).toBe(false)
  writeFileSync(join(vault,'Two.md'),'external')
  await expect(pending).rejects.toThrow(Conflict)
  expect(move).toHaveBeenCalledOnce()
  expect(disk(vault,note.path)).toBe(note.body)
  expect(disk(vault,'Two.md')).toBe('external')
  expect(store.note(note.id).path).toBe(note.path)
})

it('finishes a cleanly blocked plain move once the source becomes available', async () => {
  const {store, project, vault} = setup()
  const note = store.create(project, 'One.md', 'original', 'task')
  vi.spyOn(files, 'moveNote').mockImplementationOnce(() => { throw new files.BusyNoteMove() })
  const moved = await store.rename(note.id,note.revision,'Two.md',[])
  expect(moved).toMatchObject({id:note.id, path:'Two.md', body:'original', kind:'task'})
  expect(readdirSync(vault)).toEqual(['Two.md'])
  expect(disk(vault,moved.path)).toBe(note.body)
})

it('releases the transaction while the first write is blocked and checks new drafts before retrying', async () => {
  const {store, project, vault} = setup()
  const alpha = store.create(project, 'Alpha.md', '[[Alpha]]', 'task')
  const from = store.create(project, 'From.md', 'see [[Alpha]]', 'note')
  const links = reviewedLinks(store, project.id, alpha.id, 'Moved.md')
  const spy = vi.mocked(renameSync).mockImplementationOnce(() => { throw busyReplacement() })
  const pending = store.rename(alpha.id, alpha.revision, 'Moved.md', links)
  expect(spy).toHaveBeenCalledOnce()
  expect(store.db.isTransaction).toBe(false)
  expect(store.note(alpha.id).path).toBe(alpha.path)
  const draft = store.setDraft(from.id, {version:'', draft:{
    body:'new draft', kind:'note', done:false, revision:from.revision,
  }})
  await expect(pending).rejects.toThrow(/From\.md/)
  expect(spy).toHaveBeenCalledOnce()
  expect(store.draft(from.id)).toEqual(draft)
  expect(disk(vault, alpha.path)).toBe(alpha.body)
  expect(disk(vault, from.path)).toBe(from.body)
  expect(readdirSync(vault).sort()).toEqual([alpha.path, from.path])
})

it('rechecks the original review if an outside writer changes a link during the wait', async () => {
  const {store, project, vault} = setup()
  const alpha = store.create(project, 'Alpha.md', '[[Alpha]]', 'task')
  const from = store.create(project, 'From.md', 'see [[Alpha]]', 'note')
  const links = reviewedLinks(store, project.id, alpha.id, 'Moved.md')
  const spy = vi.mocked(renameSync).mockImplementationOnce(() => { throw busyReplacement() })
  const pending = store.rename(alpha.id, alpha.revision, 'Moved.md', links)
  writeFileSync(join(vault, from.path), 'changed [[Alpha]]')
  await expect(pending).rejects.toThrow(/Linked notes changed/)
  expect(spy).toHaveBeenCalledOnce()
  expect(store.note(from.id).body).toBe('changed [[Alpha]]')
  expect(disk(vault, alpha.path)).toBe(alpha.body)
  expect(disk(vault, from.path)).toBe('changed [[Alpha]]')
})

it('retries only the blocked link replacement and preserves the note ID', async () => {
  const {store, project, vault} = setup()
  const alpha = store.create(project, 'Alpha.md', 'See [[Alpha]]', 'note')
  const from = store.create(project, 'From.md', 'See [[Alpha|the issue]]', 'note')
  const links = reviewedLinks(store, project.id, alpha.id, 'Moved.md')
  const writes: string[] = []
  vi.mocked(renameSync).mockImplementation((tmp, dest) => {
    if (dest === join(vault, from.path) && writes.length === 1) {
      writes.push('blocked')
      throw busyReplacement()
    }
    completeReplacement(tmp, dest)
    writes.push(String(dest))
  })
  const moved = await store.rename(alpha.id, alpha.revision, 'Moved.md', links)
  expect(moved.id).toBe(alpha.id)
  expect(writes).toEqual([join(vault,alpha.path), 'blocked', join(vault,from.path)])
  expect(disk(vault,'Moved.md')).toBe('See [[Moved]]')
  expect(disk(vault,'From.md')).toBe('See [[Moved|the issue]]')
})

it('preserves an outside edit made during a busy replacement and retries rollback independently', async () => {
  const {store, project, vault} = setup()
  const alpha = store.create(project, 'Alpha.md', '[[Alpha]]', 'task')
  const from = store.create(project, 'From.md', 'see [[Alpha]]', 'note')
  const links = reviewedLinks(store, project.id, alpha.id, 'Moved.md')
  let changed = false, blockedRollback = false
  vi.mocked(renameSync).mockImplementation((tmp, dest) => {
    if (dest === join(vault, from.path) && !changed) {
      changed = true
      writeFileSync(join(vault, from.path), 'outside change')
      throw busyReplacement()
    }
    if (dest === join(vault,alpha.path) && changed && !blockedRollback) {
      blockedRollback = true
      throw busyReplacement()
    }
    completeReplacement(tmp, dest)
  })

  await expect(store.rename(alpha.id, alpha.revision, 'Moved.md', links)).rejects.toThrow(Conflict)
  expect(blockedRollback).toBe(true)
  expect(store.note(alpha.id)).toMatchObject({path:alpha.path,body:alpha.body,kind:'task'})
  expect(store.note(from.id).body).toBe('outside change')
  expect(disk(vault, from.path)).toBe('outside change')
  expect(disk(vault, alpha.path)).toBe(alpha.body)
  expect(existsSync(join(vault,'Moved.md'))).toBe(false)
})

it('bounds retries for a locked link and rejects unrelated filesystem errors immediately', async () => {
  const {store, project, vault} = setup()
  const alpha = store.create(project, 'Alpha.md', '[[Alpha]]', 'note')
  const links = reviewedLinks(store, project.id, alpha.id, 'Moved.md')
  const blocked = busyReplacement()
  const spy = vi.mocked(renameSync).mockImplementation(() => { throw blocked })
  const waits = vi.mocked(delay).mockResolvedValue(undefined)
  await expect(store.rename(alpha.id, alpha.revision, 'Moved.md', links)).rejects.toThrow(/in use/)
  expect(waits.mock.calls.map(args=>args[0])).toEqual([15,40,100,250,500,1000])
  expect(spy).toHaveBeenCalledTimes(7)
  spy.mockClear()
  blocked.syscall = 'open'
  await expect(store.rename(alpha.id, alpha.revision, 'Moved.md', links)).rejects.toThrow(blocked)
  expect(spy).toHaveBeenCalledOnce()
  expect(disk(vault,alpha.path)).toBe(alpha.body)
  expect(readdirSync(vault)).toEqual([alpha.path])
  expect(existsSync(join(vault,'Moved.md'))).toBe(false)
})

it('shares the Windows wait limit across linked files and keeps rollback independent', async () => {
  const {store, project, vault} = setup()
  const alpha = store.create(project, 'Alpha.md', '[[Alpha]]', 'task')
  const beta = store.create(project, 'Beta.md', 'also [[Alpha]]', 'task')
  const from = store.create(project, 'From.md', 'see [[Alpha]]', 'note')
  const links = reviewedLinks(store, project.id, alpha.id, 'Moved.md')
  const busy = busyReplacement()
  const delays = vi.mocked(delay).mockResolvedValue(undefined)
  const waits = vi.spyOn(Atomics, 'wait').mockReturnValue('timed-out')
  let first = 0, second = 0, rollback = 0
  vi.mocked(renameSync).mockImplementation((tmp, dest) => {
    if (dest === join(vault, from.path)) {
      second++
      throw busy
    }
    if (dest === join(vault, beta.path)) {
      if (!second && ++first <= 3) throw busy
      if (second && ++rollback === 1) throw busy
    }
    completeReplacement(tmp, dest)
  })

  await expect(store.rename(alpha.id, alpha.revision,'Moved.md',links)).rejects.toThrow(/in use/)
  expect({first, second, rollback}).toEqual({first:4, second:4+files.replacementDelays.length, rollback:2})
  expect(delays.mock.calls.map(args=>args[0])).toEqual([15,40,100,250,500,1000])
  expect(waits.mock.calls.map(call=>call[3])).toEqual(process.platform === 'win32' ? [8,24,64,8] : [])
  expect(disk(vault,alpha.path)).toBe(alpha.body)
  expect(disk(vault,beta.path)).toBe(beta.body)
  expect(disk(vault,from.path)).toBe(from.body)
  expect(store.note(alpha.id).path).toBe(alpha.path)
  expect(readdirSync(vault).sort()).toEqual([alpha.path,beta.path,from.path])
})

it('waits after a full rollback and writes the blocked link before touching earlier files again', async () => {
  const {store, project, vault} = setup()
  const alpha = store.create(project, 'Alpha.md', '[[Alpha]]', 'task')
  const from = store.create(project, 'From.md', 'see [[Alpha]]', 'note')
  const links = reviewedLinks(store, project.id, alpha.id, 'Moved.md')
  const writes: string[] = []
  let busy = true
  vi.mocked(renameSync).mockImplementation((tmp, dest) => {
    if(busy && dest===join(vault,from.path))throw busyReplacement()
    completeReplacement(tmp, dest)
    writes.push(String(dest))
  })

  const pending = store.rename(alpha.id, alpha.revision, 'Moved.md', links)
  expect(store.db.isTransaction).toBe(false)
  expect(disk(vault,alpha.path)).toBe(alpha.body)
  expect(disk(vault,from.path)).toBe(from.body)
  expect(writes).toEqual([join(vault,alpha.path),join(vault,alpha.path)])
  busy=false
  const moved = await pending
  expect(moved.id).toBe(alpha.id)
  expect(writes.slice(2)).toEqual([join(vault,from.path),join(vault,alpha.path)])
  expect(disk(vault,'Moved.md')).toBe('[[Moved]]')
  expect(disk(vault,from.path)).toBe('see [[Moved]]')
  expect(readdirSync(vault).sort()).toEqual([from.path,'Moved.md'])
})

it('does not retry a later lock if an outside edit blocked rollback', async () => {
  const {store, project, vault} = setup()
  const alpha = store.create(project, 'Alpha.md', '[[Alpha]]', 'task')
  const from = store.create(project, 'From.md', 'see [[Alpha]]', 'note')
  const links = reviewedLinks(store, project.id, alpha.id, 'Moved.md')
  let attempts=0
  vi.mocked(renameSync).mockImplementation((tmp, dest) => {
    if(dest===join(vault,from.path)){
      if(++attempts===1)writeFileSync(join(vault,alpha.path),'outside edit')
      throw busyReplacement()
    }
    completeReplacement(tmp, dest)
  })
  await expect(store.rename(alpha.id, alpha.revision, 'Moved.md', links)).rejects.toThrow(/interrupted/)
  expect(attempts).toBe(4)
  expect(store.note(alpha.id)).toMatchObject({path:alpha.path,body:'outside edit'})
  expect(disk(vault,alpha.path)).toBe('outside edit')
  expect(disk(vault,from.path)).toBe(from.body)
  expect(readdirSync(vault).sort()).toEqual([alpha.path,from.path])
})

it.each(['draft','disk'])('rechecks a %s change during the wait after restoring earlier links', async mode => {
  const {store, project, vault} = setup()
  const alpha = store.create(project, 'Alpha.md', '[[Alpha]]', 'task')
  const from = store.create(project, 'From.md', 'see [[Alpha]]', 'note')
  const links = reviewedLinks(store, project.id, alpha.id, 'Moved.md')
  const moves = vi.mocked(renameSync).mockImplementation((tmp, dest) => {
    if(dest===join(vault,from.path))throw busyReplacement()
    completeReplacement(tmp,dest)
  })
  const pending = store.rename(alpha.id, alpha.revision,'Moved.md',links)
  expect(store.db.isTransaction).toBe(false)
  expect(disk(vault,alpha.path)).toBe(alpha.body)
  const calls = moves.mock.calls.length
  if(mode==='disk')writeFileSync(join(vault,from.path),'external')
  else store.setDraft(from.id,{version:'',draft:{revision:from.revision,kind:'note',done:false,body:'outside draft'}})
  await expect(pending).rejects.toThrow(mode==='disk'? /Linked notes changed/ : /draft in From\.md/)
  expect(moves).toHaveBeenCalledTimes(calls)
  expect(disk(vault,from.path)).toBe(mode==='disk'?'external':from.body)
  if(mode==='draft')expect(store.draft(from.id).draft?.body).toBe('outside draft')
  expect(disk(vault,alpha.path)).toBe(alpha.body)
  expect(readdirSync(vault).sort()).toEqual([alpha.path,from.path])
})

it('rolls back the first rewrite when the second write conflicts', async () => {
  const { store, project, vault } = setup()
  const alpha = store.create(project, 'Alpha.md', 'self [[Alpha|me]]\n', 'note')
  const from = store.create(project, 'From.md', 'see [[Alpha]]\n', 'note')
  const links = reviewedLinks(store, project.id, alpha.id, 'Renamed.md')
  const realWrite = files.writeNote
  let injected = false
  vi.spyOn(files, 'writeNote').mockImplementation((target, path, body, expected) => {
    if (!injected && path === 'From.md') {
      injected = true
      writeFileSync(join(vault, 'From.md'), 'external from edit\n')
    }
    return realWrite(target, path, body, expected)
  })

  await expect(store.rename(alpha.id, alpha.revision, 'Renamed.md', links)).rejects.toThrow(Conflict)
  expect(injected).toBe(true)
  expect(existsSync(join(vault, 'Renamed.md'))).toBe(false)
  expect(disk(vault, 'Alpha.md')).toBe('self [[Alpha|me]]\n')
  expect(disk(vault, 'From.md')).toBe('external from edit\n')
  expect(store.note(alpha.id)).toMatchObject({ path: 'Alpha.md', body: 'self [[Alpha|me]]\n' })
  expect(store.note(from.id).body).toBe('external from edit\n')
})
