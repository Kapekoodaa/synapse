import { afterEach, expect, test } from 'vitest'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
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

function noteAt(store: Store, projectId: string, path: string) {
  const note = store.snapshot(flags).notes.find((item) => item.projectId === projectId && item.path === path)
  if (!note) throw new Error(`missing note ${path}`)
  return note
}

afterEach(() => {
  for (const store of stores.splice(0)) {
    try { store.db.close() } catch { /* already closed */ }
  }
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

test('restores multiple projects with isolated notes, sparse positions, memory, and session metadata', async () => {
  const home = temp('synapse-history-')
  const vaultA = temp('synapse-vault-a-')
  const vaultB = temp('synapse-vault-b-')
  const rootB = temp('synapse-root-b-')
  writeFileSync(join(vaultA, 'Shared.md'), 'alpha shared\n')
  writeFileSync(join(vaultB, 'Shared.md'), 'beta shared\n')
  writeFileSync(join(vaultA, 'scratch.txt'), 'keep alpha\n')
  writeFileSync(join(rootB, 'app.ts'), 'export const beta = 2\n')
  const store = open(join(home, 'profile'))
  const alpha = store.addProject({ name: 'Alpha', root: '', vault: vaultA, description: 'alpha notes', remote: 'kape@example.invalid', remotePath: '/srv/alpha' })
  const beta = store.addProject({ name: 'Beta', root: rootB, vault: vaultB, description: 'beta notes', remote: 'kape@example.invalid', remotePath: '/srv/beta' })
  writeFileSync(join(alpha.root, 'app.ts'), 'export const alpha = 1\n')
  const sharedA = noteAt(store, alpha.id, 'Shared.md')
  const sharedB = noteAt(store, beta.id, 'Shared.md')
  store.saveSession({
    id: 'sess-alpha', projectId: alpha.id, title: 'Alpha chat', provider: 'grok', model: 'grok-4',
    externalId: 'ext-alpha', changedFiles: ['app.ts'], status: 'complete', context: [sharedA.id],
    updated: 2, writable: true, location: alpha.root,
  })
  store.saveSession({
    id: 'sess-beta', projectId: beta.id, title: 'Beta chat', provider: 'codex', model: 'gpt-5',
    externalId: 'ext-beta', changedFiles: ['app.ts', 'Shared.md'], status: 'complete', context: [sharedB.id],
    updated: 3, writable: false, location: beta.root,
  })
  const memory = store.create(alpha, 'Memory.md', 'alpha memory\n', 'memory', 'sess-alpha')
  const todo = store.create(beta, 'Todo.md', 'ship it\n', 'task')
  await store.update(todo.id, todo.revision, todo.body, 'task', true)
  store.saveSession({
    id: 'sess-alpha', projectId: alpha.id, title: 'Alpha chat', provider: 'grok', model: 'grok-4',
    externalId: 'ext-alpha', changedFiles: ['app.ts'], status: 'complete', context: [sharedA.id, memory.id],
    updated: 2, writable: true, location: alpha.root,
  })
  store.saveSession({
    id: 'sess-beta', projectId: beta.id, title: 'Beta chat', provider: 'codex', model: 'gpt-5',
    externalId: 'ext-beta', changedFiles: ['app.ts', 'Shared.md'], status: 'complete', context: [sharedB.id, todo.id],
    updated: 3, writable: false, location: beta.root,
  })
  store.saveSession({
    id: 'sess-remote', projectId: beta.id, title: 'Remote beta', provider: 'opencode', model: 'remote',
    externalId: 'ext-remote', changedFiles: ['app.ts'], status: 'complete', context: [sharedB.id],
    updated: 4, writable: false, location: 'kape@example.invalid:/srv/beta',
  })
  store.position(sharedA.id, { x: 8, y: 13 })
  store.position(memory.id, { x: 21, y: 34 })
  const projectIds = store.projects().map((item) => item.id).sort()
  const backup = backupProfile(store)
  expect(readFileSync(join(backup, 'notes', alpha.id, 'Shared.md'), 'utf8')).toBe('alpha shared\n')
  expect(readFileSync(join(backup, 'notes', beta.id, 'Shared.md'), 'utf8')).toBe('beta shared\n')
  writeFileSync(join(vaultA, 'Shared.md'), 'alpha later\n')
  writeFileSync(join(vaultB, 'Shared.md'), 'beta later\n')
  writeFileSync(join(vaultA, 'scratch.txt'), 'keep alpha later\n')
  writeFileSync(join(alpha.root, 'app.ts'), 'export const alpha = 9\n')
  writeFileSync(join(rootB, 'app.ts'), 'export const beta = 9\n')
  const target = join(home, 'restored')
  restoreProfile(backup, target)
  const restored = open(target)
  expect(restored.projects().map((item) => item.id).sort()).toEqual(projectIds)
  expect(restored.project(alpha.id)).toMatchObject({ name: 'Alpha', description: 'alpha notes', remote: 'kape@example.invalid', remotePath: '/srv/alpha' })
  expect(restored.project(beta.id)).toMatchObject({ name: 'Beta', description: 'beta notes', remote: 'kape@example.invalid', remotePath: '/srv/beta' })
  const liveA = restored.project(alpha.id)
  const liveB = restored.project(beta.id)
  expect(liveA.root).toBe(join(target, 'projects', alpha.id))
  expect(liveB.root).toBe(beta.root)
  expect(liveA.vault).toBe(join(target, 'projects', alpha.id, 'Notes'))
  expect(liveB.vault).toBe(join(target, 'projects', beta.id, 'Notes'))
  expect(liveA.vault).not.toBe(liveB.vault)
  expect(readFileSync(join(liveA.vault, 'Shared.md'), 'utf8')).toBe('alpha shared\n')
  expect(readFileSync(join(liveB.vault, 'Shared.md'), 'utf8')).toBe('beta shared\n')
  expect(existsSync(join(liveA.vault, 'Memory.md'))).toBe(true)
  expect(existsSync(join(liveA.vault, 'Todo.md'))).toBe(false)
  expect(existsSync(join(liveA.vault, 'scratch.txt'))).toBe(false)
  expect(existsSync(join(liveB.vault, 'Todo.md'))).toBe(true)
  expect(existsSync(join(liveB.vault, 'Memory.md'))).toBe(false)
  expect(readFileSync(join(vaultA, 'Shared.md'), 'utf8')).toBe('alpha later\n')
  expect(readFileSync(join(vaultB, 'Shared.md'), 'utf8')).toBe('beta later\n')
  expect(readFileSync(join(vaultA, 'scratch.txt'), 'utf8')).toBe('keep alpha later\n')
  expect(readFileSync(join(alpha.root, 'app.ts'), 'utf8')).toBe('export const alpha = 9\n')
  expect(readFileSync(join(rootB, 'app.ts'), 'utf8')).toBe('export const beta = 9\n')
  const restoredSharedA = noteAt(restored, alpha.id, 'Shared.md')
  const restoredSharedB = noteAt(restored, beta.id, 'Shared.md')
  const restoredMemory = noteAt(restored, alpha.id, 'Memory.md')
  const restoredTodo = noteAt(restored, beta.id, 'Todo.md')
  expect(restoredSharedA.id).toBe(sharedA.id)
  expect(restoredSharedB.id).toBe(sharedB.id)
  expect(restoredSharedA.id).not.toBe(restoredSharedB.id)
  expect(restoredMemory).toMatchObject({ id: memory.id, kind: 'memory', source: 'sess-alpha', body: 'alpha memory\n' })
  expect(restoredTodo).toMatchObject({ id: todo.id, kind: 'task', done: true, body: 'ship it\n' })
  const positions = restored.snapshot(flags).positions
  expect(positions[sharedA.id]).toEqual({ x: 8, y: 13 })
  expect(positions[memory.id]).toEqual({ x: 21, y: 34 })
  expect(positions[sharedB.id]).toBeUndefined()
  expect(positions[todo.id]).toBeUndefined()
  const alphaSession = restored.sessions().find((item) => item.id === 'sess-alpha')
  const betaSession = restored.sessions().find((item) => item.id === 'sess-beta')
  const remoteSession = restored.sessions().find((item) => item.id === 'sess-remote')
  expect(alphaSession).toMatchObject({
    projectId: alpha.id, title: 'Alpha chat', provider: 'grok', model: 'grok-4', externalId: 'ext-alpha',
    changedFiles: ['app.ts'], status: 'complete', context: [sharedA.id, memory.id], writable: true, location: liveA.root,
  })
  expect(betaSession).toMatchObject({
    projectId: beta.id, title: 'Beta chat', provider: 'codex', model: 'gpt-5', externalId: 'ext-beta',
    changedFiles: ['app.ts', 'Shared.md'], status: 'complete', context: [sharedB.id, todo.id], writable: false, location: liveB.root,
  })
  expect(remoteSession).toMatchObject({
    projectId: beta.id, title: 'Remote beta', provider: 'opencode', model: 'remote', externalId: 'ext-remote',
    changedFiles: ['app.ts'], status: 'complete', context: [sharedB.id], writable: false, location: 'kape@example.invalid:/srv/beta',
  })
})
