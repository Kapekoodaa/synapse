import { afterEach, expect, test } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { backupProfile, restoreProfile } from '../apps/server/src/backup'
import { Store } from '../apps/server/src/store'
import { createDirectoryLink, createFileSymlink, fileSymlinksSupported } from './fixture-links'

const dirs: string[] = []
const stores: Store[] = []
const flags = { codex: false, grok: false, opencode: false }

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

function rec(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error('Backup manifest is invalid.')
  return value as Record<string, unknown>
}

function skipped(backup: string): string[] {
  const list = rec(JSON.parse(readFileSync(join(backup, 'manifest.json'), 'utf8'))).skipped
  if (!Array.isArray(list)) throw new Error('Backup skip list is invalid.')
  return list.map((item) => {
    if (typeof item !== 'string') throw new Error('Backup skip list is invalid.')
    return item
  })
}

function addSession(store: Store, projectId: string, status: 'complete' | 'running'): void {
  store.saveSession({
    id: 'sess-1', projectId, title: 'Chat', provider: 'grok', model: 'grok-4',
    externalId: 'ext-42', status, context: ['n1'], updated: 1, writable: true,
    location: store.project(projectId).root,
  })
}

afterEach(() => {
  for (const store of stores.splice(0)) {
    try { store.db.close() } catch { /* already closed */ }
  }
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

test('backs up and restores notes, positions, sessions, and events', () => {
  const home = temp('synapse-backup-')
  const vault = temp('synapse-vault-')
  writeFileSync(join(vault, 'Field.md'), 'field notes\n')
  const store = open(join(home, 'profile'))
  const project = store.addProject({ name: 'Field', root: '', vault, description: '', remote: '', remotePath: '' })
  const note = store.snapshot(flags).notes.find((item) => item.path === 'Field.md')
  if (!note) throw new Error('missing note')
  store.position(note.id, { x: 12, y: 34 })
  const draft = store.setDraft(note.id, {
    version: '',
    draft: { revision: note.revision, body: 'unsaved field draft\n', kind: 'note', done: false },
  })
  addSession(store, project.id, 'complete')
  patchSession(store, 'sess-1', {usage: {scope:'turn', inputTokens:80, cachedInputTokens:60, outputTokens:20}})
  store.append('sess-1', 'user', 'hello from backup')
  const ids = store.snapshot(flags).notes.map((item) => item.id).sort()
  const backup = backupProfile(store)
  writeFileSync(join(vault, 'Field.md'), 'changed later\n')
  const target = join(home, 'restored')
  restoreProfile(backup, target)
  const restored = open(target)
  expect(restored.snapshot(flags).notes.map((item) => item.id).sort()).toEqual(ids)
  const row = restored.db.prepare('SELECT x, y FROM positions WHERE id = ?').get(note.id) as { x: number; y: number } | undefined
  expect(row).toEqual({ x: 12, y: 34 })
  const live = restored.project(project.id)
  expect(live.vault).toBe(join(target, 'projects', project.id, 'Notes'))
  expect(readFileSync(join(live.vault, 'Field.md'), 'utf8')).toBe('field notes\n')
  expect(restored.draft(note.id)).toEqual(draft)
  expect(restored.draft(note.id).draft?.body).toBe('unsaved field draft\n')
  expect(readFileSync(join(vault, 'Field.md'), 'utf8')).toBe('changed later\n')
  const session = restored.sessions().find((item) => item.id === 'sess-1')
  expect(session?.externalId).toBe('ext-42')
  expect(session?.usage?.cachedInputTokens).toBe(60)
  expect(session?.location).toBe(live.root)
  expect(restored.events('sess-1').map((entry) => entry.text)).toContain('hello from backup')
})

test('skips hidden paths and vault symlinks during backup', () => {
  const vault = temp('synapse-vault-')
  writeFileSync(join(vault, 'Keep.md'), 'keep\n')
  const store = open(join(temp('synapse-skip-'), 'profile'))
  const project = store.addProject({ name: 'Skip', root: '', vault, description: '', remote: '', remotePath: '' })
  writeFileSync(join(vault, '.secret.md'), 'hidden\n')
  mkdirSync(join(vault, '.git'))
  if (fileSymlinksSupported()) {
    createFileSymlink('Keep.md', join(vault, 'alias.md'))
  } else {
    const linked = temp('synapse-alias-target-')
    writeFileSync(join(linked, 'Leak.md'), 'leak\n')
    createDirectoryLink(linked, join(vault, 'alias.md'))
  }
  const backup = backupProfile(store)
  expect(skipped(backup)).toEqual(expect.arrayContaining([`${project.id}:.secret.md`, `${project.id}:.git/`, `${project.id}:alias.md`]))
  expect(existsSync(join(backup, 'notes', project.id, 'Keep.md'))).toBe(true)
  expect(existsSync(join(backup, 'notes', project.id, 'alias.md'))).toBe(false)
  expect(existsSync(join(backup, 'notes', project.id, 'Leak.md'))).toBe(false)
})

test('rejects symlink backups, altered backups, and existing targets', () => {
  const home = temp('synapse-guard-')
  const store = open(join(home, 'profile'))
  const backup = backupProfile(store)
  mkdirSync(join(home, 'taken'))
  expect(() => restoreProfile(backup, join(home, 'taken'))).toThrow(/already exists/)
  if (fileSymlinksSupported()) {
    createFileSymlink('manifest.json', join(backup, 'extra'))
  } else {
    const extraTarget = temp('synapse-extra-target-')
    writeFileSync(join(extraTarget, 'manifest.json'), '{}\n')
    createDirectoryLink(extraTarget, join(backup, 'extra'))
  }
  expect(() => restoreProfile(backup, join(home, 'restored'))).toThrow(/symlink/)
  rmSync(join(backup, 'extra'))
  writeFileSync(join(backup, 'synapse.db'), 'tampered')
  expect(() => restoreProfile(backup, join(home, 'restored'))).toThrow(/Checksum mismatch/)
})

test('blocks backup while a session is active', () => {
  const store = open(join(temp('synapse-busy-'), 'profile'))
  const project = store.projects()[0]
  if (!project) throw new Error('missing project')
  addSession(store, project.id, 'running')
  expect(() => backupProfile(store)).toThrow(/active/)
})

test('remaps native managed locations and preserves remote or external session paths', () => {
  const home = temp('synapse-remap-')
  const external = temp('synapse-external-')
  const vault = temp('synapse-vault-remap-')
  writeFileSync(join(vault, 'Keep.md'), 'keep\n')
  const store = open(join(home, 'profile'))
  const managed = store.addProject({ name: 'Managed', root: '', vault: '', description: '', remote: '', remotePath: '' })
  const linked = store.addProject({ name: 'Linked', root: external, vault, description: '', remote: 'kape@example.invalid', remotePath: '/srv/linked' })
  store.saveSession({
    id: 'sess-managed', projectId: managed.id, title: 'Managed', provider: 'grok', model: 'grok-4',
    externalId: 'ext-managed', status: 'complete', context: [], updated: 1, writable: true, location: managed.root,
  })
  store.saveSession({
    id: 'sess-external', projectId: linked.id, title: 'External', provider: 'codex', model: 'gpt-5',
    externalId: 'ext-external', status: 'complete', context: [], updated: 2, writable: true, location: linked.root,
  })
  store.saveSession({
    id: 'sess-remote', projectId: linked.id, title: 'Remote', provider: 'opencode', model: 'remote',
    externalId: 'ext-remote', status: 'complete', context: [], updated: 3, writable: false,
    location: 'kape@example.invalid:/srv/linked',
  })
  store.saveSession({
    id: 'sess-posix', projectId: linked.id, title: 'Posix', provider: 'codex', model: 'gpt-5',
    externalId: 'ext-posix', status: 'complete', context: [], updated: 4, writable: false, location: '/srv/linked',
  })
  const backup = backupProfile(store)
  const target = join(home, 'restored')
  restoreProfile(backup, target)
  const restored = open(target)
  expect(restored.project(managed.id).root).toBe(join(target, 'projects', managed.id))
  expect(restored.project(linked.id).root).toBe(linked.root)
  expect(restored.sessions().find((item) => item.id === 'sess-managed')?.location).toBe(join(target, 'projects', managed.id))
  expect(restored.sessions().find((item) => item.id === 'sess-external')?.location).toBe(linked.root)
  expect(restored.sessions().find((item) => item.id === 'sess-remote')?.location).toBe('kape@example.invalid:/srv/linked')
  expect(restored.sessions().find((item) => item.id === 'sess-posix')?.location).toBe('/srv/linked')
})

function sessionRow(store: Store, id: string): Record<string, unknown> {
  const row = store.db.prepare('SELECT data FROM sessions WHERE id=?').get(id) as { data: string } | undefined
  if (!row) throw new Error(`missing session ${id}`)
  return rec(JSON.parse(row.data))
}

function patchSession(store: Store, id: string, patch: Record<string, unknown>): void {
  const next = { ...sessionRow(store, id), ...patch }
  store.db.prepare('UPDATE sessions SET data=? WHERE id=?').run(JSON.stringify(next), id)
}

test('preserves validated pin and archive state when remapping managed roots', () => {
  const home = temp('synapse-pin-')
  const store = open(join(home, 'profile'))
  const managed = store.addProject({ name: 'Managed', root: '', vault: '', description: '', remote: '', remotePath: '' })
  store.saveSession({
    id: 'sess-pinned', projectId: managed.id, title: 'Pinned', provider: 'grok', model: 'grok-4',
    externalId: 'ext-pinned', status: 'complete', context: [], updated: 1, writable: true, location: managed.root,
  })
  store.saveSession({
    id: 'sess-archived', projectId: managed.id, title: 'Archived', provider: 'codex', model: 'gpt-5',
    externalId: 'ext-archived', status: 'complete', context: [], updated: 2, writable: false, location: managed.root,
  })
  store.saveSession({
    id: 'sess-plain', projectId: managed.id, title: 'Plain', provider: 'opencode', model: 'remote',
    externalId: 'ext-plain', status: 'complete', context: [], updated: 3, writable: true, location: managed.root,
  })
  store.organizeSession('sess-pinned', { pinned: true })
  store.organizeSession('sess-archived', { archived: true })
  const backup = backupProfile(store)
  const target = join(home, 'restored')
  restoreProfile(backup, target)
  const restored = open(target)
  const pinned = restored.sessions().find((item) => item.id === 'sess-pinned')
  const archived = restored.sessions().find((item) => item.id === 'sess-archived')
  const plain = restored.sessions().find((item) => item.id === 'sess-plain')
  expect(pinned).toMatchObject({
    pinned: true, archived: false, provider: 'grok', externalId: 'ext-pinned',
    writable: true, location: join(target, 'projects', managed.id),
  })
  expect(archived).toMatchObject({
    pinned: false, archived: true, provider: 'codex', externalId: 'ext-archived', writable: false,
  })
  expect(plain?.pinned).toBeUndefined()
  expect(plain?.archived).toBeUndefined()
  expect(plain?.location).toBe(join(target, 'projects', managed.id))
})

test('keeps pin and archive on external projects whose roots are not remapped', () => {
  const home = temp('synapse-ext-pin-')
  const external = temp('synapse-ext-root-')
  const vault = temp('synapse-ext-vault-')
  writeFileSync(join(vault, 'Keep.md'), 'keep\n')
  const store = open(join(home, 'profile'))
  const linked = store.addProject({ name: 'Linked', root: external, vault, description: '', remote: '', remotePath: '' })
  store.saveSession({
    id: 'sess-external-pin', projectId: linked.id, title: 'External', provider: 'codex', model: 'gpt-5',
    externalId: 'ext-external', status: 'complete', context: [], updated: 1, writable: true, location: linked.root,
  })
  store.organizeSession('sess-external-pin', { pinned: true })
  const backup = backupProfile(store)
  const target = join(home, 'restored')
  restoreProfile(backup, target)
  const restored = open(target)
  expect(restored.project(linked.id).root).toBe(linked.root)
  expect(restored.sessions().find((item) => item.id === 'sess-external-pin')).toMatchObject({
    pinned: true, archived: false, location: linked.root, provider: 'codex', externalId: 'ext-external',
  })
})

test('rejects backup sessions whose pin or archive flags are not booleans', () => {
  const home = temp('synapse-bad-flag-')
  const store = open(join(home, 'profile'))
  const project = store.projects()[0]
  if (!project) throw new Error('missing project')
  addSession(store, project.id, 'complete')
  patchSession(store, 'sess-1', { pinned: 'yes' })
  const backup = backupProfile(store)
  expect(() => restoreProfile(backup, join(home, 'restored'))).toThrow(/invalid/i)
})

test('restores nested session paths as portable slashes and rejects unsafe history', { timeout: 30000 }, () => {
  const home = temp('synapse-paths-')
  const store = open(join(home, 'profile'))
  const project = store.addProject({ name: 'Paths', root: '', vault: '', description: '', remote: '', remotePath: '' })
  store.saveSession({
    id: 'sess-paths', projectId: project.id, title: 'Paths', provider: 'grok', model: 'grok-4',
    externalId: 'ext-paths', status: 'complete', context: [], updated: 1, writable: true, location: project.root,
    changedFiles: ['src/nested/app.ts'],
  })
  const nested = process.platform === 'win32' ? 'src\\nested\\legacy.ts' : 'src/nested/legacy.ts'
  patchSession(store, 'sess-paths', { changedFiles: [nested, 'src/nested/app.ts'] })
  const backup = backupProfile(store)
  const target = join(home, 'restored')
  restoreProfile(backup, target)
  const restored = open(target)
  expect(restored.sessions().find((item) => item.id === 'sess-paths')?.changedFiles).toEqual([
    'src/nested/legacy.ts', 'src/nested/app.ts',
  ])
  expect(sessionRow(restored, 'sess-paths').changedFiles).toEqual(['src/nested/legacy.ts', 'src/nested/app.ts'])

  const unsafe = open(join(temp('synapse-unsafe-'), 'profile'))
  const unsafeProject = unsafe.projects()[0]
  if (!unsafeProject) throw new Error('missing project')
  addSession(unsafe, unsafeProject.id, 'complete')
  patchSession(unsafe, 'sess-1', { changedFiles: ['../outside.ts'] })
  expect(() => restoreProfile(backupProfile(unsafe), join(home, 'unsafe-restore'))).toThrow(/file history/)

  const absolute = open(join(temp('synapse-abs-'), 'profile'))
  const absoluteProject = absolute.projects()[0]
  if (!absoluteProject) throw new Error('missing project')
  addSession(absolute, absoluteProject.id, 'complete')
  patchSession(absolute, 'sess-1', { changedFiles: [join(absoluteProject.root, 'app.ts')] })
  expect(() => restoreProfile(backupProfile(absolute), join(home, 'abs-restore'))).toThrow(/file history/)

  if (process.platform === 'win32') {
    const drive = open(join(temp('synapse-drive-'), 'profile'))
    const driveProject = drive.projects()[0]
    if (!driveProject) throw new Error('missing project')
    addSession(drive, driveProject.id, 'complete')
    const other = driveProject.root.toUpperCase().startsWith('C:') ? 'D:\\outside\\file.ts' : 'C:\\outside\\file.ts'
    patchSession(drive, 'sess-1', { changedFiles: [other, '..\\outside.ts'] })
    expect(() => restoreProfile(backupProfile(drive), join(home, 'drive-restore'))).toThrow(/file history/)
  }
})

test('rejects cached token counts greater than the recorded input', () => {
  const home = temp('synapse-bad-cache-')
  const store = open(join(home, 'profile'))
  addSession(store, store.projects()[0].id, 'complete')
  patchSession(store, 'sess-1', {usage: {scope:'turn', inputTokens:80, cachedInputTokens:81, outputTokens:20}})
  const backup = backupProfile(store)
  expect(() => restoreProfile(backup, join(home, 'restored'))).toThrow(/usage data is invalid/i)
})
