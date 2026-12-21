import type { Point } from '../../../packages/shared/src/model'
import { colors } from './icons'
import type { Edge, Vertex } from './network'

type Box = { w: number; h: number }
type Bags = Record<Vertex['kind'], number[]>

const EDGE_MARGIN = 64
const NODE_MARGIN = 14
const CHUNK = 280

function rgba(hex: string, alpha: number): string {
  const n = Number.parseInt(hex.slice(1), 16)
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${alpha})`
}

function onScreen(p: Point, size: Box, margin: number): boolean {
  return p.x >= -margin && p.y >= -margin && p.x <= size.w + margin && p.y <= size.h + margin
}

function hiddenEdge(a: Point, b: Point, size: Box): boolean {
  return (a.x < -EDGE_MARGIN && b.x < -EDGE_MARGIN) || (a.y < -EDGE_MARGIN && b.y < -EDGE_MARGIN) || (a.x > size.w + EDGE_MARGIN && b.x > size.w + EDGE_MARGIN) || (a.y > size.h + EDGE_MARGIN && b.y > size.h + EDGE_MARGIN)
}

function bags(): Bags {
  return { project: [], note: [], memory: [], task: [], session: [], agent: [], file: [] }
}

function strokeSegs(ctx: CanvasRenderingContext2D, segs: number[], color: string, width: number, dashed: boolean): void {
  if (segs.length < 4) return
  ctx.strokeStyle = color
  ctx.lineWidth = width
  ctx.setLineDash(dashed ? [3.5, 5.5] : [])
  for (let i = 0; i < segs.length; i += CHUNK * 4) {
    const end = Math.min(segs.length, i + CHUNK * 4)
    ctx.beginPath()
    for (let j = i; j < end; j += 4) {
      ctx.moveTo(segs[j] ?? 0, segs[j + 1] ?? 0)
      ctx.lineTo(segs[j + 2] ?? 0, segs[j + 3] ?? 0)
    }
    ctx.stroke()
  }
}

function fillRects(ctx: CanvasRenderingContext2D, pts: number[], color: string, half: number): void {
  if (pts.length < 2) return
  ctx.fillStyle = color
  for (let i = 0; i < pts.length; i += CHUNK * 2) {
    const end = Math.min(pts.length, i + CHUNK * 2)
    ctx.beginPath()
    for (let j = i; j < end; j += 2) ctx.rect((pts[j] ?? 0) - half, (pts[j + 1] ?? 0) - half, half * 2, half * 2)
    ctx.fill()
  }
}

export function drawDense(ctx: CanvasRenderingContext2D, nodes: Vertex[], edges: Edge[], points: Map<string, Point>, selected: string, active: Set<string>, size: { w: number; h: number }): void {
  const byId = new Map<string, Vertex>()
  for (const node of nodes) byId.set(node.id, node)
  let spokes = 0
  for (const edge of edges) if (edge.kind === 'contains') spokes += 1
  const hideSpokes = spokes > 400
  const quiet = bags()
  const agentLines: number[] = []
  const liveLines: number[] = []
  const hotLines: number[] = []
  for (const edge of edges) {
    if (hideSpokes && edge.kind === 'contains') continue
    const from = byId.get(edge.from)
    const a = points.get(edge.from)
    const b = points.get(edge.to)
    if (!from || !a || !b || hiddenEdge(a, b, size)) continue
    const hot = edge.from === selected || edge.to === selected
    const live = active.has(edge.from) || active.has(edge.to)
    const dest = hot ? hotLines : live ? liveLines : edge.kind === 'agent' ? agentLines : quiet[from.kind]
    dest.push(a.x, a.y, b.x, b.y)
  }
  ctx.save()
  ctx.shadowBlur = 0
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'
  const kinds: Vertex['kind'][] = ['note', 'memory', 'task', 'session', 'agent', 'file', 'project']
  for (const kind of kinds) strokeSegs(ctx, quiet[kind], rgba(colors[kind], kind === 'project' ? 0.16 : 0.24), 0.72, false)
  strokeSegs(ctx, agentLines, rgba(colors.agent, 0.38), 0.95, true)
  strokeSegs(ctx, liveLines, rgba(colors.agent, 0.58), 1.15, false)
  const chosen = byId.get(selected)
  strokeSegs(ctx, hotLines, rgba(chosen ? colors[chosen.kind] : '#eeeef4', 0.88), 1.5, false)
  const bulk = bags()
  for (const node of nodes) {
    const p = points.get(node.id)
    if (!p || !onScreen(p, size, NODE_MARGIN) || node.kind === 'project' || node.kind === 'agent') continue
    bulk[node.kind].push(p.x, p.y)
  }
  ctx.globalAlpha = 0.9
  for (const kind of kinds) {
    if (kind === 'project' || kind === 'agent') continue
    fillRects(ctx, bulk[kind], colors[kind], kind === 'session' ? 1.7 : 1.55)
  }
  ctx.globalAlpha = 1
  for (const node of nodes) {
    const p = points.get(node.id)
    if (!p || !onScreen(p, size, NODE_MARGIN)) continue
    if (node.kind === 'agent') {
      ctx.fillStyle = colors.agent
      ctx.beginPath()
      ctx.moveTo(p.x, p.y - 5.4)
      ctx.lineTo(p.x + 5.4, p.y)
      ctx.lineTo(p.x, p.y + 5.4)
      ctx.lineTo(p.x - 5.4, p.y)
      ctx.closePath()
      ctx.fill()
    } else if (node.kind === 'project') {
      ctx.beginPath()
      ctx.fillStyle = colors.project
      ctx.arc(p.x, p.y, 7.4, 0, Math.PI * 2)
      ctx.fill()
      ctx.beginPath()
      ctx.strokeStyle = rgba(colors.project, 0.5)
      ctx.lineWidth = 1.35
      ctx.arc(p.x, p.y, 11.2, 0, Math.PI * 2)
      ctx.stroke()
    }
    const hot = node.id === selected
    if (!hot && !active.has(node.id)) continue
    ctx.beginPath()
    ctx.strokeStyle = hot ? '#eeeef4' : rgba(colors[node.kind], 0.95)
    ctx.lineWidth = hot ? 1.55 : 1.2
    ctx.arc(p.x, p.y, node.kind === 'project' ? 13 : node.kind === 'agent' ? 8.2 : 6, 0, Math.PI * 2)
    ctx.stroke()
  }
  ctx.setLineDash([])
  ctx.restore()
}
