import { describe, expect, it } from 'vitest'
import { agentLayout, starter } from '../apps/server/src/starter'
import { network } from '../apps/web/src/network'
import { route } from '../apps/web/src/route'
import type { Point, Project } from '../packages/shared/src/model'
import type { Edge, Vertex } from '../apps/web/src/network'

const CARD_W = 168
const CARD_H = 64
const HALF_W = CARD_W / 2
const HALF_H = CARD_H / 2
const PITCH_X = 224
const PITCH_Y = 116
const COLS = [-448, -224, 0, 224, 448]
const ROWS = [-232, -116, 0, 116, 232]
const EPS = 1e-6

const project: Project = {
  id: 'welcome',
  name: 'Atlas',
  root: '/welcome',
  vault: '/welcome/Notes',
  description: '',
  remote: '',
  remotePath: '',
}

type Box = { l: number; r: number; t: number; b: number }
type Seg = { a: Point; b: Point; edge: string }

function notesFromStarter() {
  return starter.map((item, index) => ({
    id: `atlas-${index}`,
    projectId: project.id,
    title: item.title,
    path: `${item.title}.md`,
    kind: item.kind,
    body: item.body,
    revision: 'r1',
    updated: 1,
  }))
}

function welcomePositions(): Record<string, Point> {
  const positions: Record<string, Point> = { [project.id]: { x: 0, y: 0 } }
  starter.forEach((item, index) => {
    positions[`atlas-${index}`] = { x: item.point.x, y: item.point.y }
  })
  positions[`${project.id}:codex`] = { ...agentLayout.codex }
  positions[`${project.id}:grok`] = { ...agentLayout.grok }
  positions[`${project.id}:opencode`] = { ...agentLayout.opencode }
  return positions
}

function welcomeGraph() {
  return network(project, notesFromStarter(), [], welcomePositions())
}

function cardBox(point: Point, halfW = HALF_W, halfH = HALF_H): Box {
  return { l: point.x - halfW, r: point.x + halfW, t: point.y - halfH, b: point.y + halfH }
}

function overlaps(a0: number, a1: number, b0: number, b1: number): boolean {
  return Math.min(a0, a1) <= Math.max(b0, b1) + EPS && Math.max(a0, a1) >= Math.min(b0, b1) - EPS
}

function orthogonal(a: Point, b: Point): boolean {
  return Math.abs(a.x - b.x) <= EPS || Math.abs(a.y - b.y) <= EPS
}

function onBoundary(point: Point, box: Box): boolean {
  const insideX = point.x >= box.l - EPS && point.x <= box.r + EPS
  const insideY = point.y >= box.t - EPS && point.y <= box.b + EPS
  const onX = Math.abs(point.x - box.l) <= EPS || Math.abs(point.x - box.r) <= EPS
  const onY = Math.abs(point.y - box.t) <= EPS || Math.abs(point.y - box.b) <= EPS
  return insideX && insideY && (onX || onY)
}

function strictlyInside(point: Point, box: Box): boolean {
  return point.x > box.l + EPS && point.x < box.r - EPS && point.y > box.t + EPS && point.y < box.b - EPS
}

function segmentHitsCard(a: Point, b: Point, box: Box): boolean {
  if (Math.abs(a.y - b.y) <= EPS) {
    if (a.y < box.t - EPS || a.y > box.b + EPS) return false
    return overlaps(a.x, b.x, box.l, box.r)
  }
  if (Math.abs(a.x - b.x) <= EPS) {
    if (a.x < box.l - EPS || a.x > box.r + EPS) return false
    return overlaps(a.y, b.y, box.t, box.b)
  }
  return true
}

function segmentHitsBody(a: Point, b: Point, box: Box): boolean {
  return segmentHitsCard(a, b, { l: box.l + 2 * EPS, r: box.r - 2 * EPS, t: box.t + 2 * EPS, b: box.b - 2 * EPS })
}

function boxesOverlap(a: Box, b: Box): boolean {
  return a.l < b.r - EPS && a.r > b.l + EPS && a.t < b.b - EPS && a.b > b.t + EPS
}

function edgeKey(edge: Edge): string {
  return `${edge.kind}:${edge.from}:${edge.to}`
}

function titleOf(nodes: Vertex[], id: string): string {
  return nodes.find((node) => node.id === id)?.title ?? id
}

function routeEdges(nodes: Vertex[], edges: Edge[], halfW = HALF_W, halfH = HALF_H, mapPoint: (point: Point) => Point = (point) => point): Seg[] {
  const byId = new Map(nodes.map((node) => [node.id, node]))
  const segs: Seg[] = []
  for (const edge of edges) {
    const from = byId.get(edge.from)
    const to = byId.get(edge.to)
    if (!from || !to) throw new Error(`missing endpoint for ${edgeKey(edge)}`)
    const path = route(mapPoint(from.point), mapPoint(to.point), halfW, halfH)
    expect(path.length).toBeGreaterThanOrEqual(2)
    for (let i = 0; i < path.length - 1; i += 1) {
      const a = path[i]
      const b = path[i + 1]
      if (!a || !b) throw new Error(`broken route for ${edgeKey(edge)}`)
      segs.push({ a, b, edge: edgeKey(edge) })
    }
  }
  return segs
}

function sharedTrace(a: Seg, b: Seg): boolean {
  if (a.edge === b.edge) return false
  if (Math.abs(a.a.y - a.b.y) <= EPS && Math.abs(b.a.y - b.b.y) <= EPS && Math.abs(a.a.y - b.a.y) <= EPS) {
    const left = Math.max(Math.min(a.a.x, a.b.x), Math.min(b.a.x, b.b.x))
    const right = Math.min(Math.max(a.a.x, a.b.x), Math.max(b.a.x, b.b.x))
    return right - left > EPS
  }
  if (Math.abs(a.a.x - a.b.x) <= EPS && Math.abs(b.a.x - b.b.x) <= EPS && Math.abs(a.a.x - b.a.x) <= EPS) {
    const top = Math.max(Math.min(a.a.y, a.b.y), Math.min(b.a.y, b.b.y))
    const bottom = Math.min(Math.max(a.a.y, a.b.y), Math.max(b.a.y, b.b.y))
    return bottom - top > EPS
  }
  return false
}

function bodyCrossings(nodes: Vertex[], edges: Edge[], halfW = HALF_W, halfH = HALF_H, mapPoint: (point: Point) => Point = (point) => point): string[] {
  const byId = new Map(nodes.map((node) => [node.id, node]))
  const hits: string[] = []
  for (const edge of edges) {
    const from = byId.get(edge.from)
    const to = byId.get(edge.to)
    if (!from || !to) throw new Error(`missing endpoint for ${edgeKey(edge)}`)
    const start = mapPoint(from.point)
    const end = mapPoint(to.point)
    const path = route(start, end, halfW, halfH)
    const fromBox = cardBox(start, halfW, halfH)
    const toBox = cardBox(end, halfW, halfH)
    const first = path[0]
    const last = path[path.length - 1]
    if (!first || !last) throw new Error(`empty route for ${edgeKey(edge)}`)
    if (!onBoundary(first, fromBox) || !onBoundary(last, toBox)) {
      hits.push(`${edgeKey(edge)} does not leave card edges`)
    }
    for (let i = 0; i < path.length - 1; i += 1) {
      const a = path[i]
      const b = path[i + 1]
      if (!a || !b) continue
      if (!orthogonal(a, b)) hits.push(`${edgeKey(edge)} is not orthogonal`)
      for (const node of nodes) {
        const box = cardBox(mapPoint(node.point), halfW, halfH)
        if (node.id === edge.from || node.id === edge.to) {
          if (i > 0 && strictlyInside(a, box)) hits.push(`${edgeKey(edge)} re-enters ${node.title}`)
          continue
        }
        if (segmentHitsCard(a, b, box)) hits.push(`${edgeKey(edge)} crosses ${node.title}`)
      }
    }
  }
  return hits
}

describe('welcome map', () => {
  it('places the 19 welcome nodes on the 5x5 pitch with Atlas at the origin', () => {
    const { nodes } = welcomeGraph()
    expect(starter).toHaveLength(15)
    expect(nodes).toHaveLength(19)
    expect(nodes.filter((node) => node.kind === 'agent')).toHaveLength(3)
    expect(nodes.find((node) => node.id === project.id)?.point).toEqual({ x: 0, y: 0 })

    const occupied = new Set<string>()
    for (const node of nodes) {
      expect(COLS).toContain(node.point.x)
      expect(ROWS).toContain(node.point.y)
      expect(Math.abs(node.point.x % PITCH_X)).toBe(0)
      expect(Math.abs(node.point.y % PITCH_Y)).toBe(0)
      occupied.add(`${node.point.x},${node.point.y}`)
    }
    expect(occupied.size).toBe(19)
    expect(COLS.length * ROWS.length - occupied.size).toBe(6)

    for (let i = 0; i < nodes.length; i += 1) {
      for (let j = i + 1; j < nodes.length; j += 1) {
        const a = nodes[i]
        const b = nodes[j]
        if (!a || !b) continue
        expect(boxesOverlap(cardBox(a.point), cardBox(b.point)), `${a.title} overlaps ${b.title}`).toBe(false)
      }
    }
  })

  it('builds every starter wiki link and the Atlas contains spokes', () => {
    const { nodes, edges } = welcomeGraph()
    const byTitle = new Map(nodes.map((node) => [node.title, node.id]))
    const wiki = edges.filter((edge) => edge.kind === 'wiki').map((edge) => `${titleOf(nodes, edge.from)} -> ${titleOf(nodes, edge.to)}`).sort()
    expect(wiki).toEqual([
      'Cover concept -> Color palette',
      'Editorial direction -> Helsinki',
      'Editorial direction -> Issue outline',
      'Editorial direction -> Voice guide',
      'Field recordings -> Interview prompts',
      'Field recordings -> Sound map',
      'Helsinki -> Plan the walk',
      'Release plan -> Bookshops',
      'Release plan -> Print proof',
      'Visual identity -> Color palette',
      'Visual identity -> Cover concept',
      'Visual identity -> Type studies',
    ])

    const contains = edges.filter((edge) => edge.kind === 'contains')
    expect(contains.every((edge) => edge.from === project.id)).toBe(true)
    expect(contains.map((edge) => titleOf(nodes, edge.to)).sort()).toEqual([
      'Codex',
      'Editorial direction',
      'Field recordings',
      'Grok Build',
      'OpenCode',
      'Release plan',
      'Visual identity',
    ])
    expect(edges).toHaveLength(19)
    expect(byTitle.get('Editorial direction')).toBe('atlas-0')
  })

  it('keeps orthogonal routes out of card bodies while allowing shared traces', () => {
    const { nodes, edges } = welcomeGraph()
    expect(bodyCrossings(nodes, edges)).toEqual([])

    const segs = routeEdges(nodes, edges)
    expect(segs.every((seg) => orthogonal(seg.a, seg.b))).toBe(true)

    const shared = segs.filter((seg, index) => segs.some((other, otherIndex) => otherIndex !== index && sharedTrace(seg, other)))
    expect(shared.length).toBeGreaterThan(0)
    for (const seg of shared) {
      for (const node of nodes) {
        expect(segmentHitsBody(seg.a, seg.b, cardBox(node.point)), `${seg.edge} shared trace crosses ${node.title}`).toBe(false)
      }
    }
  })

  it('keeps the same card-body clearance after the graph camera transform', () => {
    const { nodes, edges } = welcomeGraph()
    const zoom = 0.8
    const camera = { x: 40, y: -24 }
    const size = { w: 1280, h: 800 }
    const halfW = HALF_W * zoom
    const halfH = HALF_H * zoom
    const mapPoint = (point: Point): Point => ({
      x: (point.x - camera.x) * zoom + size.w / 2,
      y: (point.y - camera.y) * zoom + size.h / 2,
    })
    expect(bodyCrossings(nodes, edges, halfW, halfH, mapPoint)).toEqual([])
  })

  it('keeps REFERENCE plate proportions and a clear Cover to Color gutter', () => {
    expect(CARD_W).toBeGreaterThan(CARD_H)
    expect(CARD_W / CARD_H).toBeGreaterThan(2)
    const { nodes, edges } = welcomeGraph()
    const cover = nodes.find((node) => node.title === 'Cover concept')
    const color = nodes.find((node) => node.title === 'Color palette')
    const visual = nodes.find((node) => node.title === 'Visual identity')
    if (!cover || !color || !visual) throw new Error('press cluster is incomplete')
    expect(cover.point.y).toBe(visual.point.y)
    expect(color.point.y).not.toBe(cover.point.y)
    const edge = edges.find((item) => item.kind === 'wiki' && item.from === cover.id && item.to === color.id)
    expect(edge).toBeTruthy()
    const path = route(cover.point, color.point, HALF_W, HALF_H)
    expect(path.length).toBeGreaterThan(2)
    expect(path.some((point) => Math.abs(point.y - (cover.point.y + color.point.y) / 2) < PITCH_Y / 2)).toBe(true)
    expect(bodyCrossings(nodes, edges.filter((item) => item.from === cover.id && item.to === color.id))).toEqual([])
  })
})
