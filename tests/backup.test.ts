import { afterEach, expect, test } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { backupProfile, restoreProfile } from '../apps/server/src/backup'
import { Store } from '../apps/server/src/store'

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
  addSession(store, project.id, 'complete')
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
  expect(readFileSync(join(vault, 'Field.md'), 'utf8')).toBe('changed later\n')
  const session = restored.sessions().find((item) => item.id === 'sess-1')
  expect(session?.externalId).toBe('ext-42')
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
  symlinkSync('Keep.md', join(vault, 'alias.md'))
  const backup = backupProfile(store)
  expect(skipped(backup)).toEqual(expect.arrayContaining([`${project.id}:.secret.md`, `${project.id}:.git/`, `${project.id}:alias.md`]))
  expect(existsSync(join(backup, 'notes', project.id, 'Keep.md'))).toBe(true)
  expect(existsSync(join(backup, 'notes', project.id, 'alias.md'))).toBe(false)
})

test('rejects symlink backups, altered backups, and existing targets', () => {
  const home = temp('synapse-guard-')
  const store = open(join(home, 'profile'))
  const backup = backupProfile(store)
  mkdirSync(join(home, 'taken'))
  expect(() => restoreProfile(backup, join(home, 'taken'))).toThrow(/already exists/)
  symlinkSync('manifest.json', join(backup, 'extra'))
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
