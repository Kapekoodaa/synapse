import { afterEach, expect, test } from 'vitest'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { backupProfile, restoreProfile } from '../apps/server/src/backup'
import { Store } from '../apps/server/src/store'
import type { Session, TeamMember } from '../packages/shared/src/model'

const dirs: string[] = []
const stores: Store[] = []
const BASE = 'a'.repeat(40)
const BASE64 = 'b'.repeat(64)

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
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error('Backup record is invalid.')
  return value as Record<string, unknown>
}

function sessionRow(store: Store, id: string): Record<string, unknown> {
  const row = store.db.prepare('SELECT data FROM sessions WHERE id=?').get(id) as { data: string } | undefined
  if (!row) throw new Error(`missing session ${id}`)
  return rec(JSON.parse(row.data))
}

function patchSession(store: Store, id: string, patch: Record<string, unknown>): void {
  const next = { ...sessionRow(store, id), ...patch }
  store.db.prepare('UPDATE sessions SET data=? WHERE id=?').run(JSON.stringify(next), id)
}

function saveTeamSession(store: Store, session: Session): void {
  store.saveSession(session)
}

function leadSession(projectId: string, root: string, id: string, extra: Partial<Session> = {}): Session {
  return {
    id,
    projectId,
    title: 'Lead chat',
    provider: 'grok',
    model: 'grok-4',
    externalId: 'ext-lead',
    status: 'complete',
    context: [],
    updated: 1,
    writable: false,
    location: root,
    team: { leadId: id, index: 0, role: 'Lead', brief: '' },
    ...extra,
  }
}

function workerSession(
  projectId: string,
  location: string,
  leadId: string,
  id: string,
  team: TeamMember,
  extra: Partial<Session> = {},
): Session {
  return {
    id,
    projectId,
    title: team.role,
    provider: 'codex',
    model: 'gpt-5',
    externalId: `ext-${team.index}`,
    status: 'complete',
    context: [],
    updated: team.index + 1,
    writable: Boolean(team.base),
    location,
    team,
    ...extra,
  }
}

afterEach(() => {
  for (const store of stores.splice(0)) {
    try { store.db.close() } catch { /* already closed */ }
  }
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

test('restores sessions without team metadata for backward compatibility', () => {
  const home = temp('synapse-team-legacy-')
  const store = open(join(home, 'profile'))
  const project = store.addProject({ name: 'Legacy', root: '', vault: '', description: '', remote: '', remotePath: '' })
  store.saveSession({
    id: 'sess-legacy', projectId: project.id, title: 'Plain', provider: 'grok', model: 'grok-4',
    externalId: 'ext-legacy', status: 'complete', context: [], updated: 1, writable: true, location: project.root,
  })
  const backup = backupProfile(store)
  const target = join(home, 'restored')
  restoreProfile(backup, target)
  const restored = open(target)
  const session = restored.sessions().find((item) => item.id === 'sess-legacy')
  expect(session?.team).toBeUndefined()
  expect(session?.location).toBe(join(target, 'projects', project.id))
  expect(session?.externalId).toBe('ext-legacy')
})

test('preserves verified team metadata and remaps managed lead and worktree locations', () => {
  const home = temp('synapse-team-restore-')
  const store = open(join(home, 'profile'))
  const project = store.addProject({ name: 'Team', root: '', vault: '', description: '', remote: '', remotePath: '' })
  const leadId = randomUUID()
  const readerId = randomUUID()
  const writerId = randomUUID()
  const worktree = join(store.folder, 'worktrees', writerId)
  mkdirSync(worktree, { recursive: true })
  writeFileSync(join(worktree, '.env'), 'TOKEN=secret-value\n')
  writeFileSync(join(worktree, 'payload.txt'), 'full tool payload\n')
  saveTeamSession(store, leadSession(project.id, project.root, leadId, {
    team: { leadId, index: 0, role: 'Lead', brief: '', phase: 'synthesizing', initialContext: ['plan'] },
    context: ['later'],
    status: 'disconnected',
  }))
  saveTeamSession(store, workerSession(project.id, project.root, leadId, readerId, {
    leadId, index: 1, role: 'Implementation', brief: 'Trace the relevant code.',
  }))
  saveTeamSession(store, workerSession(project.id, worktree, leadId, writerId, {
    leadId, index: 2, role: 'Verification', brief: 'Find edge cases.', base: BASE,
  }, { writable: true, provider: 'opencode', model: 'remote', usage: {scope: 'turn', inputTokens: 127, outputTokens: 51, costUsd: .02} }))
  store.organizeSession(leadId, { pinned: true })
  const backup = backupProfile(store)
  expect(existsSync(join(backup, 'worktrees'))).toBe(false)
  expect(existsSync(join(backup, 'worktrees', writerId, '.env'))).toBe(false)
  expect(readFileSync(join(backup, 'synapse.db')).includes(Buffer.from('TOKEN=secret-value'))).toBe(false)
  expect(readFileSync(join(backup, 'synapse.db')).includes(Buffer.from('full tool payload'))).toBe(false)
  const target = join(home, 'restored')
  restoreProfile(backup, target)
  expect(existsSync(join(target, 'worktrees'))).toBe(false)
  const restored = open(target)
  const liveRoot = join(target, 'projects', project.id)
  const lead = restored.sessions().find((item) => item.id === leadId)
  const reader = restored.sessions().find((item) => item.id === readerId)
  const writer = restored.sessions().find((item) => item.id === writerId)
  expect(writer?.usage).toEqual({scope: 'turn', inputTokens: 127, outputTokens: 51, costUsd: .02})
  expect(lead).toMatchObject({
    pinned: true,
    location: liveRoot,
    team: { leadId, index: 0, role: 'Lead', brief: '' },
  })
  expect(lead?.team?.phase).toBeUndefined()
  expect(lead?.context).toEqual(['later'])
  expect(sessionRow(restored, leadId).team).toEqual({ leadId, index: 0, role: 'Lead', brief: '', initialContext: ['plan'] })
  expect(reader).toMatchObject({
    location: liveRoot,
    writable: false,
    team: { leadId, index: 1, role: 'Implementation', brief: 'Trace the relevant code.' },
  })
  expect(writer).toMatchObject({
    location: join(target, 'worktrees', writerId),
    writable: true,
    team: { leadId, index: 2, role: 'Verification', brief: 'Find edge cases.', base: BASE },
  })
  expect(writer?.location).not.toBe(worktree)
})

test('keeps team metadata on external projects and remaps only profile worktrees', () => {
  const home = temp('synapse-team-ext-')
  const external = temp('synapse-team-root-')
  const vault = temp('synapse-team-vault-')
  writeFileSync(join(vault, 'Keep.md'), 'keep\n')
  const store = open(join(home, 'profile'))
  const project = store.addProject({ name: 'Linked', root: external, vault, description: '', remote: '', remotePath: '' })
  const leadId = randomUUID()
  const writerId = randomUUID()
  const worktree = join(store.folder, 'worktrees', writerId)
  saveTeamSession(store, leadSession(project.id, project.root, leadId, {
    team: { leadId, index: 0, role: 'Lead', brief: '', phase: 'workers' },
    status: 'disconnected',
  }))
  saveTeamSession(store, workerSession(project.id, worktree, leadId, writerId, {
    leadId, index: 1, role: 'Implementation', brief: 'Implement the change.', base: BASE64,
  }, { writable: true }))
  const backup = backupProfile(store)
  const target = join(home, 'restored')
  restoreProfile(backup, target)
  const restored = open(target)
  expect(restored.project(project.id).root).toBe(project.root)
  expect(restored.sessions().find((item) => item.id === leadId)).toMatchObject({
    location: project.root,
    team: { leadId, index: 0, role: 'Lead', brief: '' },
  })
  expect(restored.sessions().find((item) => item.id === leadId)?.team?.phase).toBeUndefined()
  expect(restored.sessions().find((item) => item.id === writerId)).toMatchObject({
    location: join(target, 'worktrees', writerId),
    team: { leadId, index: 1, role: 'Implementation', brief: 'Implement the change.', base: BASE64 },
  })
})

function restoreInvalid(name: string, mutate: (store: Store, projectId: string, root: string) => void): void {
  const home = temp(`synapse-team-${name}-`)
  const store = open(join(home, 'profile'))
  const project = store.addProject({ name: 'Team', root: '', vault: '', description: '', remote: '', remotePath: '' })
  mutate(store, project.id, project.root)
  expect(() => restoreProfile(backupProfile(store), join(home, 'restored'))).toThrow(/invalid/i)
}

test('rejects edit permissions on a lead or a pending assignment', () => {
  restoreInvalid('writable-lead', (store, projectId, root) => {
    saveTeamSession(store, leadSession(projectId, root, randomUUID(), { writable: true }))
  })
  restoreInvalid('pending-permission', (store, projectId, root) => {
    const lead = leadSession(projectId, root, randomUUID())
    saveTeamSession(store, lead)
    patchSession(store, lead.id, { team: { ...lead.team, pendingAssignments: [
      { role: 'Code', brief: 'Check the source.', writable: true },
      { role: 'Tests', brief: 'Check tests.' },
    ] } })
  })
})

test('rejects malformed or oversized note selections for team reuse', () => {
  for (const context of [['ok', 42], [''], ['x'.repeat(129)], Array(51).fill('id')]) {
    restoreInvalid('bad-context', (store, projectId, root) => {
      const lead = leadSession(projectId, root, randomUUID())
      saveTeamSession(store, lead)
      patchSession(store, lead.id, { team: { ...lead.team, initialContext: context } })
    })
  }
})

test('rejects a team record that is not an object', () => {
  restoreInvalid('array', (store, projectId, root) => {
    const id = randomUUID()
    saveTeamSession(store, leadSession(projectId, root, id))
    patchSession(store, id, { team: [] })
  })
})

test('rejects a team lead id that is not a UUID', () => {
  restoreInvalid('uuid', (store, projectId, root) => {
    const id = randomUUID()
    saveTeamSession(store, leadSession(projectId, root, id))
    patchSession(store, id, { team: { leadId: 'not-a-uuid', index: 0, role: 'Lead', brief: '' } })
  })
})

test('rejects a team index outside 0 to 4', () => {
  restoreInvalid('index', (store, projectId, root) => {
    const id = randomUUID()
    saveTeamSession(store, leadSession(projectId, root, id))
    patchSession(store, id, { team: { leadId: id, index: 5, role: 'Lead', brief: '' } })
  })
})

test('rejects a lead whose brief is not empty', () => {
  restoreInvalid('lead-brief', (store, projectId, root) => {
    const id = randomUUID()
    saveTeamSession(store, leadSession(projectId, root, id))
    patchSession(store, id, { team: { leadId: id, index: 0, role: 'Lead', brief: 'nope' } })
  })
})

test('rejects unknown team fields', () => {
  restoreInvalid('extra', (store, projectId, root) => {
    const id = randomUUID()
    saveTeamSession(store, leadSession(projectId, root, id))
    patchSession(store, id, { team: { leadId: id, index: 0, role: 'Lead', brief: '', extra: true } })
  })
})

test('rejects a lead that claims a worktree base', () => {
  restoreInvalid('lead-base', (store, projectId, root) => {
    const id = randomUUID()
    saveTeamSession(store, leadSession(projectId, root, id))
    patchSession(store, id, { team: { leadId: id, index: 0, role: 'Lead', brief: '', base: BASE } })
  })
})

test('rejects a worker that still carries a live phase', () => {
  restoreInvalid('worker-phase', (store, projectId, root) => {
    const leadId = randomUUID()
    const workerId = randomUUID()
    saveTeamSession(store, leadSession(projectId, root, leadId))
    saveTeamSession(store, workerSession(projectId, root, leadId, workerId, {
      leadId, index: 1, role: 'Implementation', brief: 'Do the work.',
    }))
    patchSession(store, workerId, { team: { leadId, index: 1, role: 'Implementation', brief: 'Do the work.', phase: 'workers' } })
  })
})

test('rejects a worktree base that is not a full Git SHA', () => {
  restoreInvalid('short-sha', (store, projectId, root) => {
    const leadId = randomUUID()
    const workerId = randomUUID()
    saveTeamSession(store, leadSession(projectId, root, leadId))
    saveTeamSession(store, workerSession(projectId, join(store.folder, 'worktrees', workerId), leadId, workerId, {
      leadId, index: 1, role: 'Implementation', brief: 'Do the work.',
    }, { writable: true }))
    patchSession(store, workerId, { team: { leadId, index: 1, role: 'Implementation', brief: 'Do the work.', base: 'abc' } })
  })
})

test('rejects worker roles and briefs outside the team limits', () => {
  restoreInvalid('role', (store, projectId, root) => {
    const leadId = randomUUID()
    const workerId = randomUUID()
    saveTeamSession(store, leadSession(projectId, root, leadId))
    saveTeamSession(store, workerSession(projectId, root, leadId, workerId, {
      leadId, index: 1, role: 'Implementation', brief: 'Do the work.',
    }))
    patchSession(store, workerId, { team: { leadId, index: 1, role: '', brief: 'Do the work.' } })
  })
  restoreInvalid('brief', (store, projectId, root) => {
    const leadId = randomUUID()
    const workerId = randomUUID()
    saveTeamSession(store, leadSession(projectId, root, leadId))
    saveTeamSession(store, workerSession(projectId, root, leadId, workerId, {
      leadId, index: 1, role: 'Implementation', brief: 'Do the work.',
    }))
    patchSession(store, workerId, { team: { leadId, index: 1, role: 'Implementation', brief: '' } })
  })
  restoreInvalid('role-limit', (store, projectId, root) => {
    const leadId = randomUUID()
    const workerId = randomUUID()
    saveTeamSession(store, leadSession(projectId, root, leadId))
    saveTeamSession(store, workerSession(projectId, root, leadId, workerId, {
      leadId, index: 1, role: 'Implementation', brief: 'Do the work.',
    }))
    patchSession(store, workerId, { team: { leadId, index: 1, role: 'x'.repeat(33), brief: 'Do the work.' } })
  })
  restoreInvalid('brief-limit', (store, projectId, root) => {
    const leadId = randomUUID()
    const workerId = randomUUID()
    saveTeamSession(store, leadSession(projectId, root, leadId))
    saveTeamSession(store, workerSession(projectId, root, leadId, workerId, {
      leadId, index: 1, role: 'Implementation', brief: 'Do the work.',
    }))
    patchSession(store, workerId, { team: { leadId, index: 1, role: 'Implementation', brief: 'y'.repeat(1201) } })
  })
})

test('rejects a writable worktree session whose location is not the profile worktree', () => {
  const home = temp('synapse-team-loc-')
  const store = open(join(home, 'profile'))
  const project = store.addProject({ name: 'Team', root: '', vault: '', description: '', remote: '', remotePath: '' })
  const leadId = randomUUID()
  const writerId = randomUUID()
  saveTeamSession(store, leadSession(project.id, project.root, leadId))
  saveTeamSession(store, workerSession(project.id, project.root, leadId, writerId, {
    leadId, index: 1, role: 'Implementation', brief: 'Implement the change.', base: BASE,
  }, { writable: true }))
  expect(() => restoreProfile(backupProfile(store), join(home, 'restored'))).toThrow(/invalid/i)
})

test('rejects a read-only worker that claims a worktree base', () => {
  const home = temp('synapse-team-ro-')
  const store = open(join(home, 'profile'))
  const project = store.addProject({ name: 'Team', root: '', vault: '', description: '', remote: '', remotePath: '' })
  const leadId = randomUUID()
  const workerId = randomUUID()
  saveTeamSession(store, leadSession(project.id, project.root, leadId))
  saveTeamSession(store, workerSession(project.id, project.root, leadId, workerId, {
    leadId, index: 1, role: 'Implementation', brief: 'Stay read-only.',
  }))
  patchSession(store, workerId, {
    writable: false,
    team: { leadId, index: 1, role: 'Implementation', brief: 'Stay read-only.', base: BASE },
  })
  expect(() => restoreProfile(backupProfile(store), join(home, 'restored'))).toThrow(/invalid/i)
})

test('keeps the approved standalone budget in a portable transcript without enabling resume', () => {
  const home = temp('synapse-budget-')
  const store = open(join(home, 'profile'))
  const project = store.addProject({ name:'Budget', root:'', vault:'', description:'', remote:'', remotePath:'' })
  const leadId = randomUUID()
  const lead = leadSession(project.id, project.root, leadId)
  saveTeamSession(store, {...lead, team:{...lead.team!, workflow:'milestone', verdict:'approved', tokenBudget:250000}})
  const target = join(home, 'restored')
  restoreProfile(backupProfile(store), target)
  const restored = open(target).session(leadId)
  expect(restored.team?.tokenBudget).toBe(250000)
  expect(restored.team?.checkpoint).toBeUndefined()
})
