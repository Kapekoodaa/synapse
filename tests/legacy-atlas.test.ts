import { afterEach, expect, test } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Store } from '../apps/server/src/store'
import { agentLayout, starter } from '../apps/server/src/starter'
import type { Point } from '../packages/shared/src/model'

const flags = { codex: false, grok: false, opencode: false }
const dirs: string[] = []
const stores: Store[] = []

const LEGACY: Record<string, Point> = {
  'atlas-0': { x: -182, y: -102 },
  'atlas-1': { x: -330, y: -176 },
  'atlas-2': { x: -348, y: -38 },
  'atlas-3': { x: -167, y: -254 },
  'atlas-4': { x: -34, y: -180 },
  'atlas-5': { x: 177, y: -88 },
  'atlas-6': { x: 211, y: -246 },
  'atlas-7': { x: 343, y: -168 },
  'atlas-8': { x: 350, y: 8 },
  'atlas-9': { x: -206, y: 132 },
  'atlas-10': { x: -348, y: 207 },
  'atlas-11': { x: -140, y: 252 },
  'atlas-12': { x: 196, y: 148 },
  'atlas-13': { x: 350, y: 191 },
  'atlas-14': { x: 121, y: 266 },
  'welcome:codex': { x: 79, y: -242 },
  'welcome:grok': { x: -45, y: 134 },
  'welcome:opencode': { x: 95, y: 71 },
}

function nextAtlas(): Record<string, Point> {
  const next: Record<string, Point> = {}
  starter.forEach((note, index) => {
    next[`atlas-${index}`] = { x: note.point.x, y: note.point.y }
  })
  for (const [provider, point] of Object.entries(agentLayout)) next[`welcome:${provider}`] = { x: point.x, y: point.y }
  return next
}

function open(): Store {
  const dir = mkdtempSync(join(tmpdir(), 'synapse-legacy-atlas-'))
  dirs.push(dir)
  const store = new Store(dir)
  stores.push(store)
  return store
}

function writeLegacy(store: Store): void {
  for (const [id, point] of Object.entries(LEGACY)) store.position(id, point)
}

function dbPoint(store: Store, id: string): Point | undefined {
  const row = store.db.prepare('SELECT x, y FROM positions WHERE id = ?').get(id) as { x: number; y: number } | undefined
  return row ? { x: Number(row.x), y: Number(row.y) } : undefined
}

afterEach(() => {
  for (const store of stores.splice(0)) {
    try { store.db.close() } catch { /* already closed */ }
  }
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

test('presents updated starter geometry for an untouched legacy Atlas layout', () => {
  const store = open()
  writeLegacy(store)
  const shown = store.snapshot(flags).positions
  const next = nextAtlas()
  for (const [id, point] of Object.entries(next)) expect(shown[id]).toEqual(point)
  expect(store.snapshot(flags).positions['atlas-0']).toEqual(next['atlas-0'])
})

test('does not persist the presentation remap after a read', () => {
  const store = open()
  writeLegacy(store)
  store.snapshot(flags)
  for (const [id, point] of Object.entries(LEGACY)) expect(dbPoint(store, id)).toEqual(point)
})

test('leaves an already edited Atlas layout unchanged', () => {
  const store = open()
  writeLegacy(store)
  store.db.prepare('INSERT OR REPLACE INTO positions VALUES(?,?,?)').run('atlas-1', -329, -176)
  const shown = store.snapshot(flags).positions
  expect(shown['atlas-1']).toEqual({ x: -329, y: -176 })
  expect(shown['atlas-0']).toEqual(LEGACY['atlas-0'])
  expect(shown['welcome:codex']).toEqual(LEGACY['welcome:codex'])
  expect(dbPoint(store, 'atlas-1')).toEqual({ x: -329, y: -176 })
  store.position('atlas-2', { x: -300, y: -38 })
  expect(store.snapshot(flags).positions['atlas-0']).toEqual(LEGACY['atlas-0'])
  expect(dbPoint(store, 'atlas-0')).toEqual(LEGACY['atlas-0'])
})

test('persists displayed Atlas points with the first welcome drag', () => {
  const store = open()
  writeLegacy(store)
  const next = nextAtlas()
  expect(store.snapshot(flags).positions['atlas-0']).toEqual(next['atlas-0'])
  store.position('atlas-0', { x: 12, y: 34 })
  const shown = store.snapshot(flags).positions
  expect(shown['atlas-0']).toEqual({ x: 12, y: 34 })
  expect(dbPoint(store, 'atlas-0')).toEqual({ x: 12, y: 34 })
  for (const [id, point] of Object.entries(next)) {
    if (id === 'atlas-0') continue
    expect(shown[id]).toEqual(point)
    expect(dbPoint(store, id)).toEqual(point)
  }
})

test('does not rewrite Atlas when an unrelated project pin is saved', () => {
  const store = open()
  const vault = mkdtempSync(join(tmpdir(), 'synapse-legacy-vault-'))
  dirs.push(vault)
  writeFileSync(join(vault, 'Other.md'), 'other\n')
  const project = store.addProject({ name: 'Other', root: '', vault, description: '', remote: '', remotePath: '' })
  const note = store.snapshot(flags).notes.find((item) => item.projectId === project.id)
  if (!note) throw new Error('missing other note')
  writeLegacy(store)
  store.position(note.id, { x: 21, y: 34 })
  expect(dbPoint(store, note.id)).toEqual({ x: 21, y: 34 })
  expect(dbPoint(store, 'atlas-0')).toEqual(LEGACY['atlas-0'])
  expect(store.snapshot(flags).positions['atlas-0']).toEqual(nextAtlas()['atlas-0'])
})

test('reset restores starter points after a legacy remap or drag', () => {
  const store = open()
  writeLegacy(store)
  store.position('atlas-0', { x: 12, y: 34 })
  store.resetPositions(store.project('welcome'))
  const next = nextAtlas()
  const shown = store.snapshot(flags).positions
  for (const [id, point] of Object.entries(next)) {
    expect(shown[id]).toEqual(point)
    expect(dbPoint(store, id)).toEqual(point)
  }
  expect(dbPoint(store, 'welcome')).toBeUndefined()
})

test('does nothing when a factory Atlas position is missing', () => {
  const store = open()
  writeLegacy(store)
  store.db.prepare('DELETE FROM positions WHERE id = ?').run('atlas-14')
  const shown = store.snapshot(flags).positions
  expect(shown['atlas-14']).toBeUndefined()
  expect(shown['atlas-0']).toEqual(LEGACY['atlas-0'])
  expect(shown['welcome:grok']).toEqual(LEGACY['welcome:grok'])
})

test('does nothing when the welcome project or an extra welcome pin was moved', () => {
  const store = open()
  writeLegacy(store)
  store.db.prepare('INSERT OR REPLACE INTO positions VALUES(?,?,?)').run('welcome', 8, 13)
  expect(store.snapshot(flags).positions['atlas-4']).toEqual(LEGACY['atlas-4'])
  store.db.prepare('DELETE FROM positions WHERE id = ?').run('welcome')
  store.saveSession({
    id: 'sess-welcome',
    projectId: 'welcome',
    title: 'Draft',
    provider: 'codex',
    model: 'm',
    externalId: 'ext',
    status: 'complete',
    context: [],
    updated: 1,
    writable: true,
    location: '',
  })
  store.db.prepare('INSERT OR REPLACE INTO positions VALUES(?,?,?)').run('sess-welcome', 40, 50)
  const shown = store.snapshot(flags).positions
  expect(shown['atlas-4']).toEqual(LEGACY['atlas-4'])
  expect(shown['sess-welcome']).toEqual({ x: 40, y: 50 })
})

test('preserves unrelated project pins while remapping untouched Atlas', () => {
  const store = open()
  const vault = mkdtempSync(join(tmpdir(), 'synapse-legacy-vault-'))
  dirs.push(vault)
  writeFileSync(join(vault, 'Other.md'), 'other\n')
  const project = store.addProject({ name: 'Other', root: '', vault, description: '', remote: '', remotePath: '' })
  const note = store.snapshot(flags).notes.find((item) => item.projectId === project.id)
  if (!note) throw new Error('missing other note')
  store.position(note.id, { x: 21, y: 34 })
  writeLegacy(store)
  const shown = store.snapshot(flags).positions
  expect(shown[note.id]).toEqual({ x: 21, y: 34 })
  expect(shown['atlas-0']).toEqual(nextAtlas()['atlas-0'])
  expect(dbPoint(store, note.id)).toEqual({ x: 21, y: 34 })
  expect(dbPoint(store, 'atlas-0')).toEqual(LEGACY['atlas-0'])
})

test('leaves a fresh starter seed on the stored rectangular points', () => {
  const store = open()
  const shown = store.snapshot(flags).positions
  const next = nextAtlas()
  for (const [id, point] of Object.entries(next)) {
    expect(shown[id]).toEqual(point)
    expect(dbPoint(store, id)).toEqual(point)
  }
})
