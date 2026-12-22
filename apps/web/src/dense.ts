import type { Point } from '../../../packages/shared/src/model'
import type { Edge, Vertex } from './network'
import { clipToWidth } from './graphView'
import { route } from './route'

type Box = { w: number; h: number }
type Mark = { w: number; h: number }

const EDGE_MARGIN = 64
const NODE_MARGIN = 18
const CHUNK = 280
const BG = '#151719'
const PLATE = '#1e2124'
const PLATE_ON = '#24301f'
const TRACE = '#7d8d94'
const TRACE_DIM = 'rgba(125,141,148,0.42)'
const BORDER = '#6a737a'
const NEAR = '#c5ced3'
const LIME = '#c2ef85'
const LIVE = '#97d4e4'
const AGENT = '#93dcc8'
const INK = '#f3f4f2'
const MUTED = '#b4b8bc'
const KINDS: Vertex['kind'][] = ['project', 'note', 'memory', 'task', 'session', 'agent', 'file']
const KIND_BAR: Record<Vertex['kind'], string> = {
  project: '#c2ef85',
  note: '#b7c8f2',
  task: '#ebc48d',
  memory: '#d0baf3',
  session: '#97d4e4',
  agent: '#93dcc8',
  file: '#ebb6c2',
}

const MARK: Record<Vertex['kind'], Mark> = {
  note: { w: 6.4, h: 4 },
  memory: { w: 6.2, h: 4 },
  task: { w: 6.8, h: 4.2 },
  session: { w: 7.2, h: 4.4 },
  file: { w: 6.6, h: 4 },
  project: { w: 12, h: 7 },
  agent: { w: 10, h: 6 },
}

const scratch = {
  linkedAgents: new Set<string>(),
  quiet: [] as number[],
  quietDim: [] as number[],
  agentLines: [] as number[],
  liveLines: [] as number[],
  hotLines: [] as number[],
  bulk: {
    project: [] as number[],
    note: [] as number[],
    memory: [] as number[],
    task: [] as number[],
    session: [] as number[],
    agent: [] as number[],
    file: [] as number[],
  } satisfies Record<Vertex['kind'], number[]>,
  markA: { w: 0, h: 0 },
  markB: { w: 0, h: 0 },
  mark: { w: 0, h: 0 },
}

function onScreen(p: Point, size: Box, margin: number): boolean {
  return p.x >= -margin && p.y >= -margin && p.x <= size.w + margin && p.y <= size.h + margin
}

function hiddenEdge(a: Point, b: Point, size: Box): boolean {
  return (
    (a.x < -EDGE_MARGIN && b.x < -EDGE_MARGIN) ||
    (a.y < -EDGE_MARGIN && b.y < -EDGE_MARGIN) ||
    (a.x > size.w + EDGE_MARGIN && b.x > size.w + EDGE_MARGIN) ||
    (a.y > size.h + EDGE_MARGIN && b.y > size.h + EDGE_MARGIN)
  )
}

function markScale(hot: boolean, connected: boolean, live: boolean): number {
  if (hot) return 2.15
  if (connected || live) return 1.45
  return 1
}

function setMark(out: Mark, node: Vertex, selected: string, near: Set<string>, active: Set<string>): void {
  const base = MARK[node.kind]
  const scale = markScale(node.id === selected, near.has(node.id), active.has(node.id))
  out.w = base.w * scale
  out.h = base.h * scale
}

function pushPath(segs: number[], path: Point[]): void {
  for (let i = 1; i < path.length; i += 1) {
    const a = path[i - 1]
    const b = path[i]
    if (!a || !b) continue
    segs.push(a.x, a.y, b.x, b.y)
  }
}

function strokeSegs(ctx: CanvasRenderingContext2D, segs: number[], color: string, width: number): void {
  if (segs.length < 4) return
  ctx.strokeStyle = color
  ctx.lineWidth = width
  ctx.setLineDash([])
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

function fillPlates(ctx: CanvasRenderingContext2D, pts: number[], fill: string, w: number, h: number): void {
  if (pts.length < 2) return
  ctx.fillStyle = fill
  const hw = w * 0.5
  const hh = h * 0.5
  for (let i = 0; i < pts.length; i += CHUNK * 2) {
    const end = Math.min(pts.length, i + CHUNK * 2)
    ctx.beginPath()
    for (let j = i; j < end; j += 2) ctx.rect((pts[j] ?? 0) - hw, (pts[j + 1] ?? 0) - hh, w, h)
    ctx.fill()
  }
}

function fillBars(ctx: CanvasRenderingContext2D, pts: number[], color: string, w: number, h: number): void {
  if (pts.length < 2) return
  ctx.fillStyle = color
  const hw = w * 0.5
  const hh = h * 0.5
  const bar = Math.max(1.15, w * 0.16)
  for (let i = 0; i < pts.length; i += CHUNK * 2) {
    const end = Math.min(pts.length, i + CHUNK * 2)
    ctx.beginPath()
    for (let j = i; j < end; j += 2) ctx.rect((pts[j] ?? 0) - hw, (pts[j + 1] ?? 0) - hh, bar, h)
    ctx.fill()
  }
}

function drawPlate(
  ctx: CanvasRenderingContext2D,
  p: Point,
  w: number,
  h: number,
  fill: string,
  stroke: string,
  bar: string,
  line: number,
): void {
  const x = p.x - w * 0.5
  const y = p.y - h * 0.5
  ctx.fillStyle = fill
  ctx.fillRect(x, y, w, h)
  ctx.fillStyle = bar
  ctx.fillRect(x, y, Math.max(1.4, w * 0.14), h)
  ctx.strokeStyle = stroke
  ctx.lineWidth = line
  ctx.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1)
}

function clipTitle(ctx: CanvasRenderingContext2D, title: string, maxWidth: number): string {
  return clipToWidth(title, maxWidth, (text) => ctx.measureText(text).width)
}

function labelX(ctx: CanvasRenderingContext2D, text: string, x: number, sizeW: number): number {
  const half = ctx.measureText(text).width / 2
  const min = 8 + half
  const max = sizeW - 8 - half
  if (max < min) return sizeW / 2
  return Math.min(max, Math.max(min, x))
}

function resetScratch(): void {
  scratch.linkedAgents.clear()
  scratch.quiet.length = 0
  scratch.quietDim.length = 0
  scratch.agentLines.length = 0
  scratch.liveLines.length = 0
  scratch.hotLines.length = 0
  for (const kind of KINDS) scratch.bulk[kind].length = 0
}

export function drawDense(
  ctx: CanvasRenderingContext2D,
  nodes: Vertex[],
  edges: Edge[],
  points: Map<string, Point>,
  selected: string,
  active: Set<string>,
  size: { w: number; h: number },
  byId: ReadonlyMap<string, Vertex>,
  near: Set<string>,
): void {
  resetScratch()
  let spokes = 0
  for (const edge of edges) if (edge.kind === 'contains' && ++spokes > 400) break
  const hideSpokes = spokes > 400

  const quiet = scratch.quiet
  const quietDim = scratch.quietDim
  const agentLines = scratch.agentLines
  const liveLines = scratch.liveLines
  const hotLines = scratch.hotLines
  for (const edge of edges) {
    if (hideSpokes && edge.kind === 'contains') continue
    const a = points.get(edge.from)
    const b = points.get(edge.to)
    if (!a || !b || hiddenEdge(a, b, size)) continue
    const from = byId.get(edge.from)
    const to = byId.get(edge.to)
    if (!from || !to) continue
    const hot = edge.from === selected || edge.to === selected
    const live = active.has(edge.from) || active.has(edge.to)
    setMark(scratch.markA, from, selected, near, active)
    setMark(scratch.markB, to, selected, near, active)
    const path = route(a, b, Math.max(scratch.markA.w, scratch.markB.w) * 0.5, Math.max(scratch.markA.h, scratch.markB.h) * 0.5)
    const dest = hot ? hotLines : live ? liveLines : edge.kind === 'agent' ? agentLines : edge.kind === 'contains' ? quietDim : quiet
    pushPath(dest, path)
  }

  ctx.save()
  ctx.shadowBlur = 0
  ctx.shadowColor = 'transparent'
  ctx.fillStyle = BG
  ctx.fillRect(0, 0, size.w, size.h)
  ctx.lineCap = 'butt'
  ctx.lineJoin = 'miter'
  ctx.miterLimit = 2
  strokeSegs(ctx, quietDim, TRACE_DIM, 0.7)
  strokeSegs(ctx, quiet, TRACE, 0.95)
  strokeSegs(ctx, agentLines, 'rgba(147,220,200,0.7)', 1.05)
  strokeSegs(ctx, liveLines, LIVE, 1.25)
  strokeSegs(ctx, hotLines, LIME, 1.7)

  const bulk = scratch.bulk
  const linkedAgents = scratch.linkedAgents
  for (const edge of edges) {
    if (edge.kind !== 'agent') continue
    linkedAgents.add(edge.from)
    linkedAgents.add(edge.to)
  }
  for (const node of nodes) {
    const p = points.get(node.id)
    if (!p || !onScreen(p, size, NODE_MARGIN)) continue
    if (node.id === selected || near.has(node.id) || active.has(node.id)) continue
    if (node.kind === 'project' || node.kind === 'agent') continue
    bulk[node.kind].push(p.x, p.y)
  }

  const kinds: Vertex['kind'][] = ['file', 'session', 'memory', 'task', 'note']
  for (const kind of kinds) {
    const mark = MARK[kind]
    fillPlates(ctx, bulk[kind], PLATE, mark.w, mark.h)
    fillBars(ctx, bulk[kind], KIND_BAR[kind], mark.w, mark.h)
  }

  for (const node of nodes) {
    const p = points.get(node.id)
    if (!p || !onScreen(p, size, NODE_MARGIN)) continue
    const hot = node.id === selected
    const connected = near.has(node.id)
    const live = active.has(node.id)
    if (!hot && !connected && !live && node.kind !== 'project' && node.kind !== 'agent') continue
    setMark(scratch.mark, node, selected, near, active)
    const w = scratch.mark.w
    const h = scratch.mark.h
    const lit = hot || live
    if (node.kind === 'agent') {
      const idle = !live && !linkedAgents.has(node.id)
      drawPlate(ctx, p, w, h, lit ? PLATE_ON : PLATE, lit || !idle ? AGENT : BORDER, lit ? LIME : idle ? BORDER : AGENT, hot ? 1.6 : 1.15)
      ctx.fillStyle = lit ? LIME : MUTED
      ctx.fillRect(p.x - 1.6, p.y - 1.6, 3.2, 3.2)
      if (hot || live || connected) {
        ctx.font = '9px ui-monospace, Consolas, monospace'
        ctx.fillStyle = INK
        ctx.textAlign = 'left'
        ctx.textBaseline = 'middle'
        const room = Math.max(24, size.w - (p.x + w * 0.5 + 8))
        ctx.fillText(clipTitle(ctx, node.title.toUpperCase(), room), p.x + w * 0.5 + 4, p.y)
      }
    } else if (node.kind === 'project') {
      drawPlate(ctx, p, w, h, lit ? PLATE_ON : PLATE, lit ? LIME : NEAR, lit ? LIME : KIND_BAR.project, hot ? 1.6 : 1.2)
      ctx.font = '600 10px "Segoe UI", "Helvetica Neue", sans-serif'
      ctx.fillStyle = INK
      ctx.textAlign = 'center'
      ctx.textBaseline = 'bottom'
      const title = clipTitle(ctx, node.title, Math.max(24, size.w - 16))
      ctx.fillText(title, labelX(ctx, title, p.x, size.w), p.y - h * 0.5 - 3)
    } else {
      drawPlate(
        ctx,
        p,
        w,
        h,
        lit ? PLATE_ON : PLATE,
        lit ? LIME : connected ? NEAR : BORDER,
        lit ? LIME : KIND_BAR[node.kind],
        hot ? 1.55 : 1.1,
      )
    }
    if (hot) {
      ctx.strokeStyle = LIME
      ctx.lineWidth = 1
      ctx.strokeRect(p.x - w * 0.5 - 3.5, p.y - h * 0.5 - 3.5, w + 7, h + 7)
      ctx.font = '600 11px "Segoe UI", "Helvetica Neue", sans-serif'
      ctx.fillStyle = INK
      ctx.textAlign = 'center'
      ctx.textBaseline = 'bottom'
      const title = clipTitle(ctx, node.title, Math.max(24, size.w - 16))
      ctx.fillText(title, labelX(ctx, title, p.x, size.w), p.y - h * 0.5 - 7)
    }
  }

  ctx.setLineDash([])
  ctx.restore()
}
