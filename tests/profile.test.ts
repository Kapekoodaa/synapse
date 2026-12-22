import { existsSync, mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, it } from 'vitest'
import { Conflict } from '../apps/server/src/files'
import { Store } from '../apps/server/src/store'
import type { Preferences, Session } from '../packages/shared/src/model'
import { createDirectoryLink } from './fixture-links'

const flags = { codex: false, grok: false, opencode: false }

function withProfile(run: (folder: string) => void): void {
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'synapse-profile-')))
  try { run(folder) } finally { rmSync(folder, { recursive: true, force: true }) }
}

function sess(status: Session['status'], id = 's1'): Session {
  return { id, projectId: 'welcome', title: 'Run', provider: 'codex', model: 'test', externalId: '', status, context: [], updated: 1, writable: true, location: '' }
}

it('refuses a second store without disconnecting a running session', () => {
  withProfile((folder) => {
    const store = new Store(folder)
    try {
      store.saveSession(sess('running'))
      expect(() => new Store(folder)).toThrow('Synapse is already using this profile. Open its existing window instead.')
      expect(store.sessions()[0]?.status).toBe('running')
    } finally { store.db.close() }
  })
})

it('recovers a crashed running session as disconnected', () => {
  withProfile((folder) => {
    const first = new Store(folder)
    first.saveSession(sess('running'))
    first.db.close()
    const second = new Store(folder)
    try {
      expect(second.sessions()[0]?.status).toBe('disconnected')
      expect(second.events('s1').some((entry) => entry.type === 'info' && entry.text.includes('restarted'))).toBe(true)
    } finally { second.db.close() }
  })
})

it('migrates sqlite v1 and retains note id and state', () => {
  withProfile((folder) => {
    const vault = join(folder, 'welcome', 'Notes')
    mkdirSync(vault, { recursive: true })
    writeFileSync(join(vault, 'Keep.md'), 'kept body')
    const db = new DatabaseSync(join(folder, 'synapse.db'))
    db.exec(`CREATE TABLE projects(id TEXT PRIMARY KEY, data TEXT NOT NULL);
CREATE TABLE sessions(id TEXT PRIMARY KEY, data TEXT NOT NULL);
CREATE TABLE events(id INTEGER PRIMARY KEY, sessionId TEXT NOT NULL, time INTEGER, type TEXT, text TEXT);
CREATE TABLE notes(id TEXT PRIMARY KEY, project TEXT, path TEXT, kind TEXT, source TEXT, done INTEGER, UNIQUE(project,path));
CREATE TABLE positions(id TEXT PRIMARY KEY, x REAL, y REAL);
CREATE VIRTUAL TABLE search USING fts5(id UNINDEXED, title, body);
CREATE TABLE settings(key TEXT PRIMARY KEY, value TEXT NOT NULL);
PRAGMA user_version=1;`)
    db.prepare('INSERT INTO projects VALUES(?,?)').run('welcome', JSON.stringify({ id: 'welcome', name: 'Atlas', root: join(folder, 'welcome'), vault, description: '', remote: '', remotePath: '' }))
    db.prepare('INSERT INTO notes VALUES(?,?,?,?,?,?)').run('kept-id', 'welcome', 'Keep.md', 'memory', null, 1)
    db.close()
    const store = new Store(folder)
    try {
      const note = store.snapshot(flags).notes.find((item) => item.path === 'Keep.md')
      expect(note).toMatchObject({ id: 'kept-id', kind: 'memory', done: true, body: 'kept body' })
      expect(Number(store.db.prepare('PRAGMA user_version').get()?.user_version)).toBe(2)
    } finally { store.db.close() }
  })
})

it('rejects a stale draft write and clears a matching draft', () => {
  withProfile((folder) => {
    const store = new Store(folder)
    try {
      const draft = { body: 'one', kind: 'note' as const, done: false, revision: 'r1' }
      const saved = store.setDraft('n1', { version: '', draft })
      expect(() => store.setDraft('n1', { version: 'stale', draft: { ...draft, body: 'two' } })).toThrow(Conflict)
      expect(store.draft('n1').version).toBe(saved.version)
      expect(store.setDraft('n1', { version: saved.version, draft: null })).toEqual({ version: '', draft: null })
    } finally { store.db.close() }
  })
})

it('keeps preferences after the store reopens', () => {
  withProfile((folder) => {
    const value: Preferences = { projectId: 'welcome', view: 'tasks', openId: 'a', selected: 'b', reduceMotion: true, noGlow: false, inspector: true }
    const first = new Store(folder)
    first.setPreferences(value)
    first.db.close()
    const second = new Store(folder)
    try { expect(second.preferences()).toEqual(value) } finally { second.db.close() }
  })
})

it('treats a symlink or missing vault as unavailable and recovers after reconnect', () => {
  withProfile((folder) => {
    const store = new Store(folder)
    try {
      const project = store.project('welcome')
      const parked = `${project.vault}.parked`
      renameSync(project.vault, parked)
      createDirectoryLink(parked, project.vault)
      store.rescan(project)
      expect(store.snapshot(flags).unavailable).toEqual(['welcome'])
      expect(() => store.create(project, 'Blocked.md', 'nope', 'note')).toThrow(/Vault unavailable/)
      unlinkSync(project.vault)
      store.rescan(project)
      expect(store.snapshot(flags).warnings.join(' ')).toMatch(/Vault unavailable/)
      renameSync(parked, project.vault)
      store.rescan(project)
      expect(store.snapshot(flags).unavailable).toEqual([])
      expect(store.snapshot(flags).notes.length).toBeGreaterThan(0)
    } finally { store.db.close() }
  })
})

it('rejects a note larger than 1 MiB before writing', () => {
  withProfile((folder) => {
    const store = new Store(folder)
    try {
      const project = store.project('welcome')
      expect(() => store.create(project, 'Huge.md', 'x'.repeat(1024 * 1024 + 1), 'note')).toThrow(/1 MiB/)
      expect(existsSync(join(project.vault, 'Huge.md'))).toBe(false)
    } finally { store.db.close() }
  })
})
