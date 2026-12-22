import { describe, expect, it } from 'vitest'
import { quickFind, type Hit } from '../apps/web/src/quickFind'
import type { Vertex } from '../apps/web/src/network'
import type { Note } from '../packages/shared/src/model'

function vertex(id: string, title: string, kind: Vertex['kind'] = 'note', extra: Partial<Vertex> = {}): Vertex {
  return { id, kind, title, point: { x: 0, y: 0 }, projectId: 'p1', ...extra }
}

function note(id: string, title: string, body = '', extra: Partial<Note> = {}): Note {
  return {
    id,
    projectId: 'p1',
    title,
    path: `${title}.md`,
    kind: 'note',
    body,
    revision: 'r1',
    updated: 1,
    ...extra,
  }
}

function ids(hits: Hit[]): string[] {
  return hits.map((hit) => hit.id)
}

describe('quickFind', () => {
  it('returns the first 40 nodes for an empty or blank query', () => {
    const nodes = Array.from({ length: 45 }, (_, i) => vertex(`n${i}`, `Note ${i}`))
    const notes = [note('body-only', 'Hidden', 'secret phrase')]
    expect(ids(quickFind(nodes, notes, ''))).toEqual(nodes.slice(0, 40).map((n) => n.id))
    expect(ids(quickFind(nodes, notes, '   '))).toEqual(nodes.slice(0, 40).map((n) => n.id))
    expect(quickFind(nodes, notes, '')[0]).toEqual({
      id: 'n0',
      title: 'Note 0',
      kind: 'Note',
      hint: 'note',
    })
  })

  it('ranks exact titles ahead of prefix, substring, kind, then body before the 40 cap', () => {
    const nodes: Vertex[] = []
    const notes: Note[] = []
    for (let i = 0; i < 42; i += 1) {
      const id = `partial-${i}`
      nodes.push(vertex(id, `rankhit extra ${i}`))
      notes.push(note(id, `rankhit extra ${i}`))
    }
    nodes.push(vertex('kind-note', 'Unrelated', 'note'))
    notes.push(note('kind-note', 'Unrelated'))
    nodes.push(vertex('body-note', 'Other'))
    notes.push(note('body-note', 'Other', 'contains rankhit in the body'))
    nodes.push(vertex('exact', 'rankhit'))
    notes.push(note('exact', 'rankhit'))
    nodes.push(vertex('prefix', 'rankhit later'))
    notes.push(note('prefix', 'rankhit later'))
    nodes.push(vertex('sub', 'the rankhit title'))
    notes.push(note('sub', 'the rankhit title'))

    const hits = quickFind(nodes, notes, 'rankhit')
    expect(hits).toHaveLength(40)
    expect(hits[0]).toEqual({ id: 'exact', title: 'rankhit', kind: 'Note', hint: 'note' })
    expect(ids(hits).slice(1)).toEqual(Array.from({ length: 39 }, (_, i) => `partial-${i}`))
    expect(ids(hits)).not.toContain('prefix')
    expect(ids(hits)).not.toContain('kind-note')
    expect(ids(hits)).not.toContain('body-note')
    expect(ids(hits)).not.toContain('sub')
  })

  it('keeps 42 earlier partial titles from hiding an exact rankhit', () => {
    const nodes = [
      ...Array.from({ length: 42 }, (_, i) => vertex(`partial-${i}`, `rankhit ${i}`)),
      vertex('exact', 'rankhit'),
    ]
    const hits = quickFind(nodes, [], 'rankhit')
    expect(hits[0]?.id).toBe('exact')
    expect(hits).toHaveLength(40)
    expect(ids(hits)).toContain('exact')
  })

  it('orders prefix before substring, substring before kind, and kind before body', () => {
    const nodes = [
      vertex('body', 'Memo body', 'task'),
      vertex('kind', 'Weekly plan', 'session'),
      vertex('sub', 'Find rankhit inside', 'task'),
      vertex('prefix', 'rankhit prefix', 'task'),
      vertex('exact', 'RankHit', 'task'),
    ]
    const notes = [
      note('body', 'Memo body', 'rankhit lives here', { kind: 'task' }),
      note('sub', 'Find rankhit inside', '', { kind: 'task' }),
      note('prefix', 'rankhit prefix', '', { kind: 'task' }),
      note('exact', 'RankHit', '', { kind: 'task' }),
    ]
    expect(ids(quickFind(nodes, notes, 'rankhit'))).toEqual(['exact', 'prefix', 'sub', 'body'])
    expect(ids(quickFind(nodes, notes, 'session'))).toEqual(['kind'])
    expect(ids(quickFind(
      [vertex('kind-session', 'Weekly plan', 'session'), vertex('body-session', 'Standup', 'task')],
      [note('body-session', 'Standup', 'session notes', { kind: 'task' })],
      'session',
    ))).toEqual(['kind-session', 'body-session'])
  })

  it('keeps ties stable in node order, then note order for body hits', () => {
    const nodes = [
      vertex('p2', 'rankhit two'),
      vertex('p1', 'rankhit one'),
      vertex('s2', 'xx rankhit b'),
      vertex('s1', 'xx rankhit a'),
    ]
    const notes = [
      note('b2', 'Body two', 'rankhit'),
      note('b1', 'Body one', 'rankhit'),
    ]
    expect(ids(quickFind(nodes, notes, 'rankhit'))).toEqual(['p2', 'p1', 's2', 's1', 'b2', 'b1'])
  })

  it('includes session and file hits from the supplied nodes', () => {
    const nodes = [
      vertex('sess', 'Debug login', 'session'),
      vertex('file', 'app.ts', 'file', { filePath: 'src/app.ts' }),
      vertex('agent', 'Codex', 'agent'),
    ]
    expect(quickFind(nodes, [], 'login')).toEqual([
      { id: 'sess', title: 'Debug login', kind: 'Session', hint: 'session' },
    ])
    expect(quickFind(nodes, [], 'app.ts')).toEqual([
      { id: 'file', title: 'app.ts', kind: 'File', hint: 'src/app.ts' },
    ])
    expect(ids(quickFind(nodes, [], 'session'))).toEqual(['sess'])
    expect(ids(quickFind(nodes, [], 'file'))).toEqual(['file'])
  })

  it('searches note bodies and uses the note path as the hint', () => {
    const nodes = [vertex('n1', 'Alpha')]
    const notes = [note('n1', 'Alpha', 'See the ranking notes')]
    expect(quickFind(nodes, notes, 'ranking')).toEqual([
      { id: 'n1', title: 'Alpha', kind: 'Note', hint: 'Alpha.md' },
    ])
  })

  it('does not duplicate a title hit when the body also matches', () => {
    const nodes = [vertex('n1', 'rankhit')]
    const notes = [note('n1', 'rankhit', 'rankhit in body')]
    expect(quickFind(nodes, notes, 'rankhit')).toEqual([
      { id: 'n1', title: 'rankhit', kind: 'Note', hint: 'note' },
    ])
  })

  it('searches only the supplied nodes and notes', () => {
    const nodes = [vertex('keep', 'Keep me')]
    const notes = [note('keep', 'Keep me', 'visible'), note('scoped', 'Scoped', 'hidden vault token')]
    expect(ids(quickFind(nodes, notes, 'keep'))).toEqual(['keep'])
    expect(ids(quickFind(nodes, notes, 'hidden'))).toEqual(['scoped'])
    expect(quickFind(nodes, notes, 'missing')).toEqual([])
    expect(quickFind([], notes, 'keep')).toEqual([])
    expect(ids(quickFind(nodes, [], 'visible'))).toEqual([])
  })

  it('matches titles and kinds case-insensitively', () => {
    const nodes = [vertex('t1', 'Helsinki', 'task')]
    expect(quickFind(nodes, [], '  HELSINKI ')).toEqual([
      { id: 't1', title: 'Helsinki', kind: 'Task', hint: 'task' },
    ])
    expect(ids(quickFind(nodes, [], 'TASK'))).toEqual(['t1'])
  })
})
