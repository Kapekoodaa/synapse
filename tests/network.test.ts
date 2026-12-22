import { describe, expect, it } from 'vitest'
import { network, resolveNote } from '../apps/web/src/network'
import { parseLinks } from '../packages/shared/src/links'
import type { Note, Project, Session } from '../packages/shared/src/model'

const project: Project = {
  id: 'p1',
  name: 'Demo',
  root: '/repo',
  vault: '/vault',
  description: '',
  remote: '',
  remotePath: '',
}

function note(id: string, path: string, body = '', extra: Partial<Note> = {}): Note {
  return { id, projectId: project.id, title: id, path, kind: 'note', body, revision: 'r1', updated: 1, ...extra }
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

function resolved(body: string, notes: Note[], from?: Note): string[] {
  return parseLinks(body)
    .map((link) => resolveNote(link.target, notes, from)?.id)
    .filter((id): id is string => id !== undefined)
}

describe('links and resolution', () => {
  const notes = [note('a', 'Alpha.md'), note('b', 'docs/Beta.md')]

  it('parses wiki edge cases and ignores markdown code', () => {
    expect(resolved('[[Alpha]] [[docs/Beta|go]] [[Alpha#Top]] [[missing]] [[]] [[', notes)).toEqual(['a', 'b', 'a'])
    expect(resolved('```\n[[Alpha]]\n```\nuse `[[docs/Beta]]` then [[Alpha]]', notes)).toEqual(['a'])
  })

  it('resolves folders and rejects duplicate titles', () => {
    const from = note('from', 'docs/From.md')
    const all = [from, note('d1', 'docs/Alpha.md'), note('d2', 'other/Alpha.md')]
    expect(resolveNote('Alpha', all)).toBeUndefined()
    expect(resolveNote('Alpha', all, from)?.id).toBe('d1')
    expect(resolveNote('../other/Alpha', all, from)?.id).toBe('d2')
    expect(resolveNote('docs/Alpha.md', all)?.id).toBe('d1')
    expect(resolveNote('Alpha|alias', all, from)?.id).toBe('d1')
  })

  it('handles unfinished wiki syntax without losing later links or code boundaries', () => {
    const body = '[['.repeat(50000) + ' `code\n[[Alpha]]` [[docs/Beta]]\n[[]] [[Alpha]]'
    expect(resolved(body, notes)).toEqual(['b', 'a'])
  })
})

describe('network', () => {
  it('builds wiki, source, context, and agent edges without self or duplicates', () => {
    const notes = [
      note('a', 'A.md', '[[A]] [[B]] [[B]]', { source: 's1' }),
      note('b', 'B.md'),
      note('c', 'C.md', '```\n[[B]]\n```\n`[[B]]`'),
    ]
    const { edges } = network(project, notes, [session('s1', { context: ['a', 'missing'], provider: 'grok' })], {})
    expect(edges.filter((e) => e.kind === 'wiki')).toEqual([{ from: 'a', to: 'b', kind: 'wiki' }])
    expect(edges).toContainEqual({ from: 's1', to: 'a', kind: 'source' })
    expect(edges).toContainEqual({ from: 's1', to: 'a', kind: 'context' })
    expect(edges).toContainEqual({ from: 's1', to: 'p1:grok', kind: 'agent' })
    expect(edges.some((e) => e.from === e.to)).toBe(false)
    expect(new Set(edges.map((e) => `${e.kind}:${e.from}:${e.to}`)).size).toBe(edges.length)
  })

  it('does not wiki-link ambiguous duplicate titles', () => {
    const notes = [note('src', 'Src.md', '[[Alpha]]'), note('a', 'one/Alpha.md'), note('b', 'two/Alpha.md')]
    expect(network(project, notes, [], {}).edges.filter((e) => e.kind === 'wiki')).toEqual([])
  })

  it('attaches one contains edge per connected component', () => {
    const notes = [note('a', 'A.md', '[[B]]'), note('b', 'B.md'), note('c', 'C.md')]
    const contains = network(project, notes, [], {}).edges.filter((e) => e.kind === 'contains')
    const targets = contains.map((e) => e.to)
    expect(contains.every((e) => e.from === 'p1')).toBe(true)
    expect(new Set(targets).size).toBe(contains.length)
    expect(targets.includes('c')).toBe(true)
    expect([targets.includes('a'), targets.includes('b')].filter(Boolean)).toHaveLength(1)
    expect(targets).toEqual(expect.arrayContaining(['p1:codex', 'p1:grok', 'p1:opencode']))
  })

  it('keeps pinned points, stays deterministic, and avoids duplicate positions', () => {
    const notes = [note('a', 'A.md', '[[B]]'), note('b', 'B.md')]
    const pinned = { p1: { x: 24, y: 48 }, a: { x: 300, y: 10 } }
    const first = network(project, notes, [session('s1')], pinned)
    expect(network(project, notes, [session('s1')], pinned)).toEqual(first)
    expect(first.nodes.find((n) => n.id === 'p1')?.point).toEqual(pinned.p1)
    expect(first.nodes.find((n) => n.id === 'a')?.point).toEqual(pinned.a)
    const auto = network(project, notes, [session('s1')], {})
    const keys = auto.nodes.map((n) => `${n.point.x},${n.point.y}`)
    expect(new Set(keys).size).toBe(auto.nodes.length)
  })
})

it('only maps explicitly reported edits in this project and groups equal paths',()=>{
  const edited = session('edited',{changedFiles:['src/app.ts','src/app.ts','lib/app.ts']})
  const followup = session('second',{changedFiles:['src/app.ts']})
  const other = session('elsewhere',{projectId:'elsewhere',changedFiles:['other.ts']})
  const result = network(project,[],[edited,followup,other],{})
  const paths = result.nodes.filter(n=>n.kind==='file')
  expect(paths.map(n=>n.filePath).sort()).toEqual(['lib/app.ts','src/app.ts'])
  expect(new Set(paths.map(n=>n.id)).size).toBe(2)
  expect(result.edges.filter(e=>e.kind==='changed')).toHaveLength(3)
})
