import type { Point } from '../../../packages/shared/src/model'
import type { Edge, Vertex } from './network'
import { layoutSourceMap, type MapBox } from './sourceMapLayout'

export const COMPACT_GRAPH_W = 560
export const LOCAL_CARD_H = 64
export const LOCAL_SELECTED_H = 76
export const LOCAL_GAP = 12
export const LOCAL_PAD = 16

const KIND_ORDER: Vertex['kind'][] = ['project', 'note', 'task', 'memory', 'session', 'agent', 'file']

export type KindFlags = Record<Vertex['kind'], boolean>

export type LocalLayout = {
  points: Map<string, Point>
  cardW: number
  cardH: number
  selectedW: number
  selectedH: number
  orbit?: { offset: Point; curves:string[] }
}

export function isCompactGraph(width: number): boolean {
  return width > 0 && width <= COMPACT_GRAPH_W
}

export function nodesForKinds(nodes: readonly Vertex[], kinds: KindFlags): Vertex[] {
  return nodes.filter((node) => kinds[node.kind])
}

export function localNeighborhood(nodes: readonly Vertex[], edges: readonly Edge[], selected: string): Vertex[] {
  const ids = new Set<string>()
  if (nodes.some((node) => node.id === selected)) ids.add(selected)
  for (const edge of edges) {
    if (edge.from === selected) ids.add(edge.to)
    else if (edge.to === selected) ids.add(edge.from)
  }
  return nodes.filter((node) => ids.has(node.id))
}

export function localFocusId(nodes: readonly Vertex[], selected: string): string {
  if (nodes.some((node) => node.id === selected)) return selected
  return nodes.find((node) => node.kind === 'project')?.id ?? nodes[0]?.id ?? ''
}

function sortLocal(a: Vertex, b: Vertex): number {
  const ka = KIND_ORDER.indexOf(a.kind)
  const kb = KIND_ORDER.indexOf(b.kind)
  if (ka !== kb) return ka - kb
  return a.title.localeCompare(b.title) || a.id.localeCompare(b.id)
}

export const CONNECTIONS_PER_PAGE = 6

// The selected card stays fixed at the center when moving through a large
// set of links. The saved coordinates belong only to the project overview.
export function connectionPage(nodes: Vertex[], selected: string, page: number) {
  const focus = nodes.find(node => node.id === selected)
  const others = nodes.filter(node => node.id !== selected).sort(sortLocal)
  const total = others.length
  const pages = Math.max(1, Math.ceil(total / CONNECTIONS_PER_PAGE))
  const index = Math.max(0, Math.min(page, pages - 1))
  const start = index * CONNECTIONS_PER_PAGE
  const shown = others.slice(start, start + CONNECTIONS_PER_PAGE)
  return {nodes: focus ? [focus, ...shown] : [], total, pages, index}
}

export function layoutOrbit(nodes: Vertex[], selected: string, size: { w:number; h:number }): LocalLayout {
  const others = nodes.filter(node => node.id !== selected)
  const width = Math.min(868, Math.max(540, size.w - 56))
  const height = Math.min(530, Math.max(248, size.h - 135))
  const {hub, nodes: cards, curves} = layoutSourceMap(width, height, others.length)
  const offset = {x:-hub.x - hub.w/2, y:-hub.y - hub.h/2}
  const center = (box:MapBox) => ({x:box.x + box.w/2 + offset.x, y:box.y + box.h/2 + offset.y})
  const points = new Map<string, Point>()
  if (selected) points.set(selected, {x:0, y:0})
  cards.forEach((card, i) => points.set(others[i].id, center(card)))
  return {
    points, orbit:{offset, curves}, cardW:cards[0]?.w ?? hub.w, cardH:cards[0]?.h ?? hub.h,
    selectedW:hub.w, selectedH:hub.h,
  }
}

export function layoutLocalGraph(nodes: readonly Vertex[], selected: string, size: { w: number; h: number }): LocalLayout {
  const cols = size.w >= 340 ? 2 : 1
  const inner = Math.max(148, size.w - LOCAL_PAD * 2)
  const cardW = cols === 2 ? Math.floor((inner - LOCAL_GAP) / 2) : inner
  const selectedW = inner
  const points = new Map<string, Point>()
  const focus = localFocusId(nodes, selected)
  if (focus) points.set(focus, { x: 0, y: 0 })

  const others = nodes.filter((node) => node.id !== focus).slice().sort(sortLocal)
  const startY = LOCAL_SELECTED_H / 2 + LOCAL_GAP + LOCAL_CARD_H / 2
  const totalW = cols * cardW + (cols - 1) * LOCAL_GAP
  for (let i = 0; i < others.length; i += 1) {
    const node = others[i]
    if (!node) continue
    const col = i % cols
    const row = Math.floor(i / cols)
    points.set(node.id, {
      x: -totalW / 2 + cardW / 2 + col * (cardW + LOCAL_GAP),
      y: startY + row * (LOCAL_CARD_H + LOCAL_GAP),
    })
  }
  return { points, cardW, cardH: LOCAL_CARD_H, selectedW, selectedH: LOCAL_SELECTED_H }
}

// Enter each card from the gutter instead of drawing through earlier rows.
export function gridConnector(focus: Point, card: Point, layout: LocalLayout, scale: number): Point[] {
  const top = focus.y + layout.selectedH * scale / 2
  const half = layout.cardW * scale / 2
  if (layout.cardW === layout.selectedW) {
    const gap = LOCAL_GAP * scale / 2
    const x = focus.x - half - gap
    return [{x:focus.x,y:top}, {x:focus.x,y:top+gap}, {x,y:top+gap}, {x,y:card.y}, {x:card.x-half,y:card.y}]
  }
  const side = Math.sign(card.x - focus.x)
  return [{x:focus.x,y:top}, {x:focus.x,y:card.y}, {x:card.x-side*half,y:card.y}]
}

export function localCardSize(layout: LocalLayout, id: string, selected: string): { w: number; h: number } {
  if (id === selected) return { w: layout.selectedW, h: layout.selectedH }
  return { w: layout.cardW, h: layout.cardH }
}

export function clipToWidth(title: string, maxWidth: number, measure: (text: string) => number): string {
  if (!title || maxWidth <= 0) return ''
  if (measure(title) <= maxWidth) return title
  const ellipsis = '…'
  if (measure(ellipsis) > maxWidth) return ''
  let lo = 0
  let hi = title.length
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2)
    if (measure(`${title.slice(0, mid)}${ellipsis}`) <= maxWidth) lo = mid
    else hi = mid - 1
  }
  return lo <= 0 ? ellipsis : `${title.slice(0, lo)}${ellipsis}`
}

export function boxesOverlap(
  a: { x: number; y: number; w: number; h: number },
  b: { x: number; y: number; w: number; h: number },
): boolean {
  return Math.abs(a.x - b.x) * 2 < a.w + b.w && Math.abs(a.y - b.y) * 2 < a.h + b.h
}
