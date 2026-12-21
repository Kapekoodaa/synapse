import { describe, expect, it } from 'vitest'
import { network } from '../apps/web/src/network'
import type { Note, Point, Project, Session } from '../packages/shared/src/model'

const COL = 224
const ROW = 130
const CLEAR_X = 224
const CLEAR_Y = 116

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

function atlasNotes(): Note[] {
  return [
    note('ed', 'Editorial direction.md', 'See [[Helsinki]], [[Voice guide]] and [[Issue outline]].'),
    note('he', 'Helsinki.md', 'Next step: [[Plan the walk]].'),
    note('pw', 'Plan the walk.md', '', { kind: 'task' }),
    note('vg', 'Voice guide.md', '', { kind: 'memory' }),
    note('io', 'Issue outline.md'),
    note('vi', 'Visual identity.md', 'See [[Color palette]], [[Type studies]] and [[Cover concept]].'),
    note('cp', 'Color palette.md', '', { kind: 'memory' }),
    note('ts', 'Type studies.md'),
    note('cc', 'Cover concept.md', 'Inks from [[Color palette]].', { kind: 'task' }),
    note('fr', 'Field recordings.md', 'See [[Sound map]] and [[Interview prompts]].'),
    note('sm', 'Sound map.md'),
    note('ip', 'Interview prompts.md'),
  ]
}

function separated(a: Point, b: Point): boolean {
  return Math.abs(a.x - b.x) >= CLEAR_X || Math.abs(a.y - b.y) >= CLEAR_Y
}

function aligned(point: Point, origin: Point): boolean {
  return (point.x - origin.x) % COL === 0 && (point.y - origin.y) % ROW === 0
}

describe('map layout', () => {
  it('places the project at the origin and aligns auto nodes to orthogonal columns and rows', () => {
    const { nodes } = network(project, atlasNotes(), [session('s1', { context: ['ed'] })], {})
    const home = nodes.find((node) => node.id === project.id)
    expect(home?.point).toEqual({ x: 0, y: 0 })
    const xs = new Set(nodes.map((node) => node.point.x))
    const ys = new Set(nodes.map((node) => node.point.y))
    expect(xs.size).toBeGreaterThan(1)
    expect(ys.size).toBeGreaterThan(1)
    expect(xs.size).toBeLessThan(nodes.length)
    expect(ys.size).toBeLessThan(nodes.length)
    for (const node of nodes) {
      expect(aligned(node.point, { x: 0, y: 0 })).toBe(true)
    }
    const columns = new Map<number, number>()
    const rows = new Map<number, number>()
    for (const node of nodes) {
      columns.set(node.point.x, (columns.get(node.point.x) ?? 0) + 1)
      rows.set(node.point.y, (rows.get(node.point.y) ?? 0) + 1)
    }
    expect([...columns.values()].some((count) => count >= 2)).toBe(true)
    expect([...rows.values()].some((count) => count >= 2)).toBe(true)
  })

  it('keeps auto cards from colliding and stays deterministic', () => {
    const notes = atlasNotes()
    const sessions = [session('s1', { context: ['fr'], changedFiles: ['src/app.ts'] })]
    const first = network(project, notes, sessions, {})
    const second = network(project, notes, sessions, {})
    expect(second).toEqual(first)
    const reversed = network(project, notes.slice().reverse(), sessions, {})
    const points = (graph: typeof first): Record<string, Point> =>
      Object.fromEntries(graph.nodes.map((node) => [node.id, node.point]))
    expect(points(reversed)).toEqual(points(first))
    for (let i = 0; i < first.nodes.length; i += 1) {
      for (let j = i + 1; j < first.nodes.length; j += 1) {
        const a = first.nodes[i]
        const b = first.nodes[j]
        if (!a || !b) continue
        expect(separated(a.point, b.point)).toBe(true)
      }
    }
    const keys = first.nodes.map((node) => `${node.point.x},${node.point.y}`)
    expect(new Set(keys).size).toBe(first.nodes.length)
  })

  it('groups linked topics so wiki neighbors stay near their hub', () => {
    const { nodes, edges } = network(project, atlasNotes(), [], {})
    const byId = new Map(nodes.map((node) => [node.id, node]))
    const wiki = edges.filter((edge) => edge.kind === 'wiki')
    expect(wiki.length).toBeGreaterThan(0)
    let linked = 0
    for (const edge of wiki) {
      const a = byId.get(edge.from)
      const b = byId.get(edge.to)
      if (!a || !b) continue
      const dist = Math.hypot(a.point.x - b.point.x, a.point.y - b.point.y)
      expect(dist).toBeLessThanOrEqual(Math.hypot(COL * 3, ROW * 3))
      linked += dist
    }
    const mean = (ids: string[]): number => {
      const points = ids.map((id) => byId.get(id)?.point).filter((point): point is Point => point !== undefined)
      let sum = 0
      let count = 0
      for (let i = 0; i < points.length; i += 1) {
        for (let j = i + 1; j < points.length; j += 1) {
          const a = points[i]
          const b = points[j]
          if (!a || !b) continue
          sum += Math.hypot(a.x - b.x, a.y - b.y)
          count += 1
        }
      }
      return count === 0 ? 0 : sum / count
    }
    const shore = mean(['ed', 'he', 'pw', 'vg', 'io'])
    const press = mean(['vi', 'cp', 'ts', 'cc'])
    const across = mean(['ed', 'he', 'vi', 'cp', 'fr', 'sm'])
    expect(shore).toBeLessThan(across)
    expect(press).toBeLessThan(across)
    expect(linked / wiki.length).toBeLessThan(COL * 3)
  })

  it('preserves saved coordinates and does not override them', () => {
    const notes = atlasNotes()
    const pinned = {
      p1: { x: 24, y: 48 },
      ed: { x: 300, y: 10 },
      vi: { x: -40, y: 90 },
    }
    const graph = network(project, notes, [session('s1')], pinned)
    expect(graph.nodes.find((node) => node.id === 'p1')?.point).toEqual(pinned.p1)
    expect(graph.nodes.find((node) => node.id === 'ed')?.point).toEqual(pinned.ed)
    expect(graph.nodes.find((node) => node.id === 'vi')?.point).toEqual(pinned.vi)
    const again = network(project, notes, [session('s1')], pinned)
    expect(again).toEqual(graph)
    const origin = pinned.p1
    for (const node of graph.nodes) {
      if (node.id === 'p1' || node.id === 'ed' || node.id === 'vi') continue
      expect(aligned(node.point, origin)).toBe(true)
      expect(separated(node.point, pinned.p1)).toBe(true)
      expect(separated(node.point, pinned.ed)).toBe(true)
      expect(separated(node.point, pinned.vi)).toBe(true)
    }
  })

  it('does not move a saved point even when it sits off the auto grid', () => {
    const saved = { he: { x: 17, y: -9 } }
    const graph = network(project, atlasNotes(), [], saved)
    expect(graph.nodes.find((node) => node.id === 'he')?.point).toEqual(saved.he)
    expect(graph.nodes.find((node) => node.id === 'p1')?.point).toEqual({ x: 0, y: 0 })
    for (const node of graph.nodes) {
      if (node.id === 'he' || node.id === 'p1') continue
      expect(separated(node.point, saved.he)).toBe(true)
      expect(aligned(node.point, { x: 0, y: 0 })).toBe(true)
    }
  })

  it('lays out thousands of notes on the same grid without stacked points', () => {
    const notes: Note[] = []
    for (let i = 0; i < 2400; i += 1) {
      const parent = i === 0 ? '' : `[[n${Math.floor((i - 1) / 6)}]]`
      notes.push(note(`n${i}`, `n${i}.md`, parent))
    }
    const graph = network(project, notes, [], {})
    expect(graph.nodes.find((node) => node.id === 'p1')?.point).toEqual({ x: 0, y: 0 })
    const keys = new Set<string>()
    let minX = Infinity
    let maxX = -Infinity
    let minY = Infinity
    let maxY = -Infinity
    for (const node of graph.nodes) {
      expect(aligned(node.point, { x: 0, y: 0 })).toBe(true)
      keys.add(`${node.point.x},${node.point.y}`)
      minX = Math.min(minX, node.point.x)
      maxX = Math.max(maxX, node.point.x)
      minY = Math.min(minY, node.point.y)
      maxY = Math.max(maxY, node.point.y)
    }
    expect(keys.size).toBe(graph.nodes.length)
    expect(Math.abs(minX + maxX)).toBeLessThanOrEqual(COL * 4)
    expect(Math.abs(minY + maxY)).toBeLessThanOrEqual(ROW * 4)
    const sample = graph.nodes.filter((_, index) => index % 17 === 0)
    for (let i = 0; i < sample.length; i += 1) {
      for (let j = i + 1; j < sample.length; j += 1) {
        const a = sample[i]
        const b = sample[j]
        if (!a || !b) continue
        expect(separated(a.point, b.point)).toBe(true)
      }
    }
  })
})
