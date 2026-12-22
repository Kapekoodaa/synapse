import { describe, expect, it } from 'vitest'
import { network } from '../apps/web/src/network'
import type { Project, Session, TeamMember } from '../packages/shared/src/model'

const project: Project = {
  id: 'p1',
  name: 'Demo',
  root: '/repo',
  vault: '/vault',
  description: '',
  remote: '',
  remotePath: '',
}

function session(id: string, extra: Partial<Session> = {}): Session {
  return {
    id,
    projectId: project.id,
    title: id,
    provider: 'codex',
    model: 'm',
    externalId: id,
    status: 'complete',
    context: [],
    updated: 1,
    writable: true,
    location: '',
    ...extra,
  }
}

function team(leadId: string, index: number, extra: Partial<TeamMember> = {}): TeamMember {
  return { leadId, index, role: index === 0 ? 'Lead' : 'Worker', brief: '', ...extra }
}

describe('team network', () => {
  it('keeps single sessions unchanged and draws no team edges', () => {
    const solo = session('solo', { context: [], changedFiles: ['src/app.ts'] })
    const result = network(project, [], [solo], {})
    expect(result.nodes.some((node) => node.id === 'solo' && node.kind === 'session' && !node.team)).toBe(true)
    expect(result.edges.filter((edge) => edge.kind === 'team')).toEqual([])
    expect(result.edges).toContainEqual({ from: 'solo', to: 'p1:codex', kind: 'agent' })
    expect(result.nodes.filter((node) => node.kind === 'file').map((node) => node.filePath)).toEqual(['src/app.ts'])
  })

  it('links placed workers to the lead that shares leadId', () => {
    const lead = session('lead', { title: 'Ship map', team: team('lead', 0, { role: 'Lead' }) })
    const first = session('w1', { title: 'Review', team: team('lead', 1, { role: 'Reviewer' }) })
    const second = session('w2', { title: 'Tests', team: team('lead', 2, { role: 'Tester' }) })
    const result = network(project, [], [second, lead, first], {})
    expect(result.nodes.find((node) => node.id === 'lead')?.team).toEqual({ role: 'lead', name: 'Lead' })
    expect(result.nodes.find((node) => node.id === 'w1')?.team).toEqual({ role: 'worker', name: 'Reviewer' })
    expect(result.edges.filter((edge) => edge.kind === 'team')).toEqual([
      { from: 'lead', to: 'w2', kind: 'team' },
      { from: 'lead', to: 'w1', kind: 'team' },
    ])
  })

  it('does not link missing, hidden, or cross-project participants', () => {
    const lead = session('lead', { team: team('lead', 0) })
    const worker = session('w1', { team: team('lead', 1) })
    const orphan = session('orphan', { team: team('missing-lead', 1) })
    const foreignLead = session('other-lead', { projectId: 'p2', team: team('other-lead', 0) })
    const foreignWorker = session('other-worker', { projectId: 'p2', team: team('other-lead', 1) })
    const crossed = session('crossed', { team: team('other-lead', 1) })
    const reserved = session('p1', { team: team('p1', 0) })
    const reservedWorker = session('blocked', { team: team('p1', 1) })
    const result = network(project, [], [lead, worker, orphan, foreignLead, foreignWorker, crossed, reserved, reservedWorker], {})
    expect(result.nodes.some((node) => node.id === 'other-lead' || node.id === 'other-worker' || node.id === 'p1' && node.kind === 'session')).toBe(false)
    expect(result.edges.filter((edge) => edge.kind === 'team')).toEqual([{ from: 'lead', to: 'w1', kind: 'team' }])
    expect(result.nodes.find((node) => node.id === 'orphan')?.team).toEqual({ role: 'worker', name: 'Worker' })
    expect(result.nodes.find((node) => node.id === 'crossed')?.team).toEqual({ role: 'worker', name: 'Worker' })
    expect(result.nodes.find((node) => node.id === 'blocked')?.team).toEqual({ role: 'worker', name: 'Worker' })
  })

  it('omits worktree changed files from the source checkout map', () => {
    const lead = session('lead', { team: team('lead', 0), changedFiles: ['src/app.ts'] })
    const worktree = session('wt', {
      team: team('lead', 1, { base: 'abc123' }),
      changedFiles: ['src/app.ts', 'secret/worktree.ts'],
    })
    const shared = session('local', { changedFiles: ['src/app.ts'] })
    const result = network(project, [], [lead, worktree, shared], {})
    expect(result.nodes.filter((node) => node.kind === 'file').map((node) => node.filePath).sort()).toEqual(['src/app.ts'])
    expect(result.edges.filter((edge) => edge.kind === 'changed')).toEqual([
      { from: 'lead', to: result.nodes.find((node) => node.filePath === 'src/app.ts')?.id, kind: 'changed' },
      { from: 'local', to: result.nodes.find((node) => node.filePath === 'src/app.ts')?.id, kind: 'changed' },
    ])
    expect(result.edges.some((edge) => edge.kind === 'changed' && edge.from === 'wt')).toBe(false)
    expect(result.edges).toContainEqual({ from: 'lead', to: 'wt', kind: 'team' })
  })

  it('still maps checkout edits from a worker without a separate worktree', () => {
    const lead = session('lead', { team: team('lead', 0) })
    const worker = session('w1', { team: team('lead', 1), changedFiles: ['lib/app.ts'] })
    const result = network(project, [], [lead, worker], {})
    expect(result.nodes.filter((node) => node.kind === 'file').map((node) => node.filePath)).toEqual(['lib/app.ts'])
    expect(result.edges).toContainEqual({
      from: 'w1',
      to: result.nodes.find((node) => node.filePath === 'lib/app.ts')?.id,
      kind: 'changed',
    })
  })

  it('ignores a session that claims index 0 without matching leadId', () => {
    const fake = session('fake', { team: team('lead', 0) })
    const worker = session('w1', { team: team('lead', 1) })
    const result = network(project, [], [fake, worker], {})
    expect(result.nodes.find((node) => node.id === 'fake')?.team).toBeUndefined()
    expect(result.edges.filter((edge) => edge.kind === 'team')).toEqual([])
  })
})
