import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { CSSProperties, KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent } from 'react'
import { ChevronLeft, ChevronRight, Crosshair, Filter, List, Orbit, Maximize2, Minus, Network, Plus, RotateCcw, Search, X } from 'lucide-react'
import type { Vertex, Edge } from './network'
import type { Point } from '../../../packages/shared/src/model'
import { labels, NodeIcon } from './icons'
import { drawDense } from './dense'
import {
  connectionPage,
  gridConnector,
  isCompactGraph,
  layoutLocalGraph,
  layoutOrbit,
  localCardSize,
  localFocusId,
  localNeighborhood,
  nodesForKinds,
  type LocalLayout,
} from './graphView'
import { route } from './route'

export interface GraphProps {
  nodes: Vertex[]
  edges: Edge[]
  selected: string
  onSelect: (id: string) => void
  onOpen: (id: string) => void
  onMove: (id: string, p: Point) => void
  onReset: () => void
  activeIds: string[]
  reduceMotion: boolean
  noGlow: boolean
  startFocused?: boolean
}

type Camera = { x: number; y: number; zoom: number }
type Size = { w: number; h: number }
type KindMap = Record<Vertex['kind'], boolean>
type Drag =
  | { mode: 'pan'; px: number; py: number; cx: number; cy: number }
  | { mode: 'node'; id: string; px: number; py: number; start: Point; moved: boolean }

const KINDS: Vertex['kind'][] = ['project', 'note', 'task', 'memory', 'session', 'agent', 'file']
const KIND_PREFIX: Record<Vertex['kind'], string> = {
  project: 'P',
  note: 'N',
  task: 'T',
  memory: 'M',
  session: 'S',
  agent: 'A',
  file: 'F',
}
const CARD_W = 168
const CARD_H = 64
const ZOOM_MIN = 0.002
const ZOOM_MAX = 2.6
const FIT_MAX = 1.12
const DRAG_PX = 4
const DENSE_ZOOM = 0.5
const CARD_CAP = 360
const PITCH_X = 224
const PITCH_Y = 130
const MARK_HALF: Record<Vertex['kind'], { w: number; h: number }> = {
  note: { w: 3.2, h: 2 },
  memory: { w: 3.1, h: 2 },
  task: { w: 3.4, h: 2.1 },
  session: { w: 3.6, h: 2.2 },
  file: { w: 3.3, h: 2 },
  project: { w: 6, h: 3.5 },
  agent: { w: 5, h: 3 },
}
const TRACE = '#7d8d94'
const HOT = '#c2ef85'
const TEAM = '#97d4e4'

function teamCaption(node: Vertex): string | undefined {
  if (node.team?.role === 'lead') return 'Lead'
  if (node.team?.role === 'worker') return 'Worker'
  return undefined
}

function nodeKindText(node: Vertex, live: boolean): string {
  if (live) return 'LIVE'
  const team = teamCaption(node)
  return team ? team.toUpperCase() : labels[node.kind].toUpperCase()
}

function nodeAriaLabel(node: Vertex): string {
  const team = teamCaption(node)
  const kind = team ? `${team} session` : labels[node.kind]
  const role = node.team?.name
  if (team && role && role !== team) return `${kind} ${node.title}, ${role}`
  return `${kind} ${node.title}`
}

function nodeTitle(node: Vertex): string {
  if (node.filePath) return node.filePath
  const team = teamCaption(node)
  if (!team) return node.title
  const role = node.team?.name
  if (role && role !== team) return `${team} · ${role}: ${node.title}`
  return `${team}: ${node.title}`
}

function nodeListKind(node: Vertex): string {
  return teamCaption(node) ?? labels[node.kind]
}

function clamp(n: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, n))
}

function toScreen(p: Point, cam: Camera, size: Size): Point {
  return {
    x: (p.x - cam.x) * cam.zoom + size.w / 2,
    y: (p.y - cam.y) * cam.zoom + size.h / 2,
  }
}

function toWorld(sx: number, sy: number, cam: Camera, size: Size): Point {
  return {
    x: (sx - size.w / 2) / cam.zoom + cam.x,
    y: (sy - size.h / 2) / cam.zoom + cam.y,
  }
}

function fitCamera(nodes: Vertex[], size: Size): Camera {
  if (nodes.length === 0 || size.w < 8 || size.h < 8) return { x: 0, y: 0, zoom: 1 }
  const halfW = CARD_W / 2
  const halfH = CARD_H / 2
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const node of nodes) {
    minX = Math.min(minX, node.point.x - halfW)
    minY = Math.min(minY, node.point.y - halfH)
    maxX = Math.max(maxX, node.point.x + halfW)
    maxY = Math.max(maxY, node.point.y + halfH)
  }
  const padX = 24
  const padTop = 52
  const padBot = 48
  const bw = Math.max(maxX - minX, CARD_W)
  const bh = Math.max(maxY - minY, CARD_H)
  const zoom = clamp(
    Math.min(FIT_MAX, (size.w - padX * 2) / bw, (size.h - padTop - padBot) / bh),
    ZOOM_MIN,
    ZOOM_MAX,
  )
  const vShift = (padTop - padBot) / 2
  return { x: (minX + maxX) / 2, y: (minY + maxY) / 2 - vShift / zoom, zoom }
}

function inView(p: Point, size: Size, margin: number): boolean {
  return p.x >= -margin && p.y >= -margin && p.x <= size.w + margin && p.y <= size.h + margin
}

function hiddenEdge(a: Point, b: Point, size: Size, margin: number): boolean {
  return (
    (a.x < -margin && b.x < -margin) ||
    (a.y < -margin && b.y < -margin) ||
    (a.x > size.w + margin && b.x > size.w + margin) ||
    (a.y > size.h + margin && b.y > size.h + margin)
  )
}

function denseMode(zoom: number, inViewCount: number): boolean {
  return zoom < DENSE_ZOOM || inViewCount > CARD_CAP
}

function hitHalf(kind: Vertex['kind'], zoom: number, dense: boolean): { w: number; h: number } {
  if (!dense) return { w: (CARD_W * zoom) / 2, h: (CARD_H * zoom) / 2 }
  const mark = MARK_HALF[kind]
  const pad = 1.5
  return {
    w: Math.min(mark.w + pad, Math.max(2, PITCH_X * zoom * 0.49)),
    h: Math.min(mark.h + pad, Math.max(2, PITCH_Y * zoom * 0.49)),
  }
}

function allKinds(): KindMap {
  return { project: true, note: true, task: true, memory: true, session: true, agent: true, file: true }
}

function pointOf(node: Vertex, draft: { id: string; point: Point } | null, layout: Map<string, Point> | null): Point {
  if (draft && draft.id === node.id) return draft.point
  return layout?.get(node.id) ?? node.point
}

function localCamera(layout: LocalLayout, selected: string, size: Size): Camera {
  if (layout.orbit) return { x:0, y:0, zoom:1 }
  const point = layout.points.get(selected) ?? { x: 0, y: 0 }
  const zoom = 1
  const desiredY = 56 + layout.selectedH / 2
  return {
    x: point.x,
    y: point.y - (desiredY - size.h / 2) / zoom,
    zoom,
  }
}

function stampCodes(nodes: Vertex[]): Map<string, string> {
  const sorted = nodes.slice().sort((a, b) => {
    const ka = KINDS.indexOf(a.kind)
    const kb = KINDS.indexOf(b.kind)
    if (ka !== kb) return ka - kb
    return a.title.localeCompare(b.title) || a.id.localeCompare(b.id)
  })
  const counts: Partial<Record<Vertex['kind'], number>> = {}
  const codes = new Map<string, string>()
  for (const node of sorted) {
    const next = (counts[node.kind] ?? 0) + 1
    counts[node.kind] = next
    codes.set(node.id, `${KIND_PREFIX[node.kind]}-${String(next).padStart(2, '0')}`)
  }
  return codes
}

function strokeRoute(ctx: CanvasRenderingContext2D, points: Point[]): void {
  if (points.length < 2) return
  const first = points[0]
  if (!first) return
  ctx.beginPath()
  ctx.moveTo(first.x, first.y)
  for (let i = 1; i < points.length; i += 1) {
    const point = points[i]
    if (!point) continue
    ctx.lineTo(point.x, point.y)
  }
  ctx.stroke()
}

export function Graph(props: GraphProps) {
  const { nodes, edges, selected, onSelect, onOpen, onMove, onReset, activeIds, reduceMotion, noGlow } = props
  const rootRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const filterRef = useRef<HTMLDivElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const searchRef = useRef<HTMLInputElement>(null)
  const listBtnRef = useRef<HTMLButtonElement>(null)
  const camRef = useRef<Camera>({ x: 0, y: 0, zoom: 1 })
  const sizeRef = useRef<Size>({ w: 960, h: 760 })
  const dragRef = useRef<Drag | null>(null)
  const draftRef = useRef<{ id: string; point: Point } | null>(null)
  const userCamRef = useRef(false)
  const fittedKeyRef = useRef('')
  const moveRaf = useRef(0)
  const pendingMove = useRef<Point | null>(null)
  const focusIdRef = useRef<string | null>(null)
  const focusedCardRef = useRef<string | null>(null)
  const listFocusRef = useRef<string | 'search' | 'graph' | null>(null)
  const screenRef = useRef(new Map<string, Point>())
  const layoutRef = useRef<Map<string, Point> | null>(null)
  const localRef = useRef(false)
  const compactSeenRef = useRef(false)

  const [size, setSize] = useState<Size>({ w: 960, h: 760 })
  const [camera, setCamera] = useState<Camera>({ x: 0, y: 0, zoom: 1 })
  const [kinds, setKinds] = useState<KindMap>(allKinds)
  const [view, setView] = useState<'graph' | 'list'>('graph')
  const [filterOpen, setFilterOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [draft, setDraft] = useState<{ id: string; point: Point } | null>(null)
  const [reduced, setReduced] = useState(false)
  const [panning, setPanning] = useState(false)
  const [focusedCard, setFocusedCard] = useState<string | null>(null)
  const [page, setPage] = useState({id:'', index:0})
  const [scope, setScope] = useState<'local' | 'full'>(() =>
    props.startFocused || (typeof window !== 'undefined' && window.innerWidth <= 560) ? 'local' : 'full',
  )

  camRef.current = camera
  sizeRef.current = size

  const active = useMemo(() => new Set(activeIds), [activeIds])
  const byId = useMemo(() => new Map(nodes.map((node) => [node.id, node])), [nodes])
  const codes = useMemo(() => stampCodes(nodes), [nodes])
  const projectTitle = useMemo(() => nodes.find((node) => node.kind === 'project')?.title ?? 'Project', [nodes])
  const visibleNodes = useMemo(() => nodesForKinds(nodes, kinds), [nodes, kinds])
  const visibleIds = useMemo(() => new Set(visibleNodes.map((node) => node.id)), [visibleNodes])
  const visibleEdges = useMemo(
    () => edges.filter((edge) => visibleIds.has(edge.from) && visibleIds.has(edge.to)),
    [edges, visibleIds],
  )
  const narrow = isCompactGraph(size.w)
  const local = scope === 'local' && view === 'graph'
  const orbit = local && !narrow
  const localFocus = useMemo(() => localFocusId(visibleNodes, selected), [visibleNodes, selected])
  const neighborhood = useMemo(
    () => (local ? localNeighborhood(visibleNodes, visibleEdges, localFocus) : visibleNodes),
    [local, localFocus, visibleEdges, visibleNodes],
  )
  const connections = useMemo(
    () => orbit ? connectionPage(neighborhood, localFocus, page.id === localFocus ? page.index : 0) : null,
    [orbit, neighborhood, localFocus, page],
  )
  const localNodes = connections?.nodes ?? neighborhood
  const localLayout = useMemo(
    () => local ? (orbit ? layoutOrbit : layoutLocalGraph)(localNodes, localFocus, size) : null,
    [local, orbit, localFocus, localNodes, size],
  )
  layoutRef.current = localLayout?.points ?? null
  localRef.current = local
  const nodeKey = useMemo(() => nodes.map((node) => node.id).join('\0'), [nodes])
  const linked = useMemo(() => {
    const set = new Set<string>()
    for (const edge of visibleEdges) {
      if (edge.from === selected || edge.to === selected) {
        set.add(edge.from)
        set.add(edge.to)
      }
    }
    return set
  }, [visibleEdges, selected])
  const listRows = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (view !== 'list') return []
    const rows = visibleNodes.filter((node) => (q ? node.title.toLowerCase().includes(q) : true))
    rows.sort((a, b) => {
      const ka = KINDS.indexOf(a.kind)
      const kb = KINDS.indexOf(b.kind)
      if (ka !== kb) return ka - kb
      return a.title.localeCompare(b.title)
    })
    return rows
  }, [view, visibleNodes, query])
  const selectedInList = listRows.some(row => row.id === selected)

  const scale = camera.zoom
  const compact = scale < 0.9
  const inViewCount = useMemo(() => {
    if (scale < DENSE_ZOOM || visibleNodes.length <= CARD_CAP) return visibleNodes.length
    const margin = Math.max(72, (CARD_W * scale) / 2 + 16)
    let count = 0
    for (const node of visibleNodes) {
      const p = toScreen(pointOf(node, draft, localLayout?.points ?? null), camera, size)
      if (inView(p, size, margin) || node.id === selected) count += 1
      if (count > CARD_CAP) break
    }
    return count
  }, [camera, draft, localLayout, scale, selected, size, visibleNodes])
  const dense = !local && denseMode(camera.zoom, inViewCount)
  const motionOff = reduceMotion || reduced

  const applyCamera = useCallback((next: Camera, user: boolean) => {
    const zoom = clamp(next.zoom, layoutRef.current && !isCompactGraph(sizeRef.current.w) ? .78 : ZOOM_MIN, ZOOM_MAX)
    const cam = { x: next.x, y: next.y, zoom }
    camRef.current = cam
    if (user) userCamRef.current = true
    setCamera(cam)
  }, [])

  const fit = useCallback(() => {
    userCamRef.current = false
    if (localRef.current && localLayout) {
      applyCamera(localCamera(localLayout, localFocus, sizeRef.current), false)
      return
    }
    applyCamera(fitCamera(visibleNodes, sizeRef.current), false)
  }, [applyCamera, localFocus, localLayout, visibleNodes])

  const zoomAt = useCallback(
    (sx: number, sy: number, nextZoom: number) => {
      const cam = camRef.current
      const box = sizeRef.current
      const world = toWorld(sx, sy, cam, box)
      const zoom = clamp(nextZoom, ZOOM_MIN, ZOOM_MAX)
      applyCamera(
        {
          zoom,
          x: world.x - (sx - box.w / 2) / zoom,
          y: world.y - (sy - box.h / 2) / zoom,
        },
        true,
      )
    },
    [applyCamera],
  )

  const revealNode = useCallback(
    (node: Vertex) => {
      const cam = camRef.current
      const box = sizeRef.current
      const p = toScreen(pointOf(node, draftRef.current, layoutRef.current), cam, box)
      const layout = localLayout
      const card = layout ? localCardSize(layout, node.id, localFocus) : { w: CARD_W, h: CARD_H }
      const hw = (card.w * cam.zoom) / 2
      const hh = (card.h * cam.zoom) / 2
      const padX = 20
      const padTop = 52
      const padBot = 48
      let dx = 0
      let dy = 0
      if (p.x - hw < padX) dx = padX - (p.x - hw)
      else if (p.x + hw > box.w - padX) dx = box.w - padX - (p.x + hw)
      if (p.y - hh < padTop) dy = padTop - (p.y - hh)
      else if (p.y + hh > box.h - padBot) dy = box.h - padBot - (p.y + hh)
      if (dx === 0 && dy === 0) return
      applyCamera({ x: cam.x - dx / cam.zoom, y: cam.y - dy / cam.zoom, zoom: cam.zoom }, true)
    },
    [applyCamera, localFocus, localLayout],
  )

  useLayoutEffect(() => {
    const el = rootRef.current
    if (!el) return
    const read = (): void => {
      const rect = el.getBoundingClientRect()
      const next = { w: Math.max(1, rect.width), h: Math.max(1, rect.height) }
      sizeRef.current = next
      setSize(next)
    }
    read()
    const ro = new ResizeObserver(read)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  useEffect(() => {
    const motion = window.matchMedia('(prefers-reduced-motion: reduce)')
    const syncMotion = (): void => setReduced(motion.matches)
    syncMotion()
    motion.addEventListener('change', syncMotion)
    return () => motion.removeEventListener('change', syncMotion)
  }, [])

  useEffect(() => {
    return () => {
      if (moveRaf.current) window.cancelAnimationFrame(moveRaf.current)
    }
  }, [])

  useEffect(() => {
    if (size.w < 8 || size.h < 8) return
    const compactNow = isCompactGraph(size.w)
    if (compactNow && !compactSeenRef.current) setScope('local')
    if (!compactNow && compactSeenRef.current) setScope('full')
    compactSeenRef.current = compactNow
  }, [size.w])

  useEffect(() => {
    if (size.w < 8 || size.h < 8) return
    const key = `${nodeKey}|${size.w}x${size.h}|${KINDS.filter((kind) => kinds[kind]).join(',')}|${local ? `local:${localFocus}:${connections?.index ?? 0}` : 'full'}`
    if (fittedKeyRef.current === key) return
    if (userCamRef.current && fittedKeyRef.current !== '' && !local) {
      fittedKeyRef.current = key
      return
    }
    fittedKeyRef.current = key
    if (local && localLayout) {
      userCamRef.current = false
      applyCamera(localCamera(localLayout, localFocus, size), false)
      return
    }
    applyCamera(fitCamera(visibleNodes, size), false)
  }, [applyCamera, kinds, local, localFocus, localLayout, connections, nodeKey, size, visibleNodes])

  function focusSelection() {
    const node = byId.get(selected)
    if (!node) return
    if (!kinds[node.kind]) setKinds((current) => ({ ...current, [node.kind]: true }))
    if (local && localLayout) {
      applyCamera(localCamera(localLayout, localFocus, sizeRef.current), true)
      return
    }
    applyCamera({ x: node.point.x, y: node.point.y, zoom: Math.max(camera.zoom, 1) }, true)
  }

  function showOverview() {
    userCamRef.current = false
    fittedKeyRef.current = ''
    setScope('full')
  }

  function showLocal() {
    userCamRef.current = false
    fittedKeyRef.current = ''
    setScope('local')
  }

  useEffect(() => {
    if (!filterOpen) return
    const onDoc = (event: MouseEvent): void => {
      const root = filterRef.current
      if (root && event.target instanceof Node && !root.contains(event.target)) setFilterOpen(false)
    }
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setFilterOpen(false)
    }
    document.addEventListener('mousedown', onDoc)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDoc)
      document.removeEventListener('keydown', onKey)
    }
  }, [filterOpen])

  useEffect(() => {
    const el = rootRef.current
    if (!el) return
    const onWheel = (event: WheelEvent): void => {
      if (view !== 'graph') return
      const target = event.target
      if (target instanceof Element && target.closest('.graph-filter, .graph-list, .graph-toolbar')) return
      event.preventDefault()
      const rect = el.getBoundingClientRect()
      const factor = event.deltaY < 0 ? 1.08 : 1 / 1.08
      zoomAt(event.clientX - rect.left, event.clientY - rect.top, camRef.current.zoom * factor)
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [view, zoomAt])

  const paint = useCallback(() => {
    const canvas = canvasRef.current
    if (!canvas || view !== 'graph') return
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    const dpr = window.devicePixelRatio || 1
    const w = Math.max(1, Math.round(size.w * dpr))
    const h = Math.max(1, Math.round(size.h * dpr))
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w
      canvas.height = h
    }
    canvas.style.width = `${size.w}px`
    canvas.style.height = `${size.h}px`
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.clearRect(0, 0, size.w, size.h)

    const liveDraft = draftRef.current
    if (dense) {
      const points = screenRef.current
      if (points.size > visibleNodes.length + 64) {
        for (const id of points.keys()) {
          if (!visibleIds.has(id)) points.delete(id)
        }
      }
      for (const node of visibleNodes) {
        let point = points.get(node.id)
        if (!point) {
          point = { x: 0, y: 0 }
          points.set(node.id, point)
        }
        const world = pointOf(node, liveDraft, null)
        point.x = (world.x - camera.x) * camera.zoom + size.w / 2
        point.y = (world.y - camera.y) * camera.zoom + size.h / 2
      }
      drawDense(ctx, visibleNodes, visibleEdges, points, selected, active, size, byId, linked)
      return
    }

    if (localLayout?.orbit) {
      const {offset, curves} = localLayout.orbit
      const origin = toScreen(offset, camera, size)
      ctx.save()
      ctx.translate(origin.x, origin.y)
      ctx.scale(scale, scale)
      ctx.strokeStyle = '#9db782'
      ctx.lineWidth = 1.4 / scale
      for (const curve of curves) ctx.stroke(new Path2D(curve))
      ctx.restore()
      return
    }

    const layout = layoutRef.current
    const halfW = ((localLayout?.cardW ?? CARD_W) * scale) / 2
    const halfH = ((localLayout?.cardH ?? CARD_H) * scale) / 2
    const quiet: Point[][] = []
    const team: Point[][] = []
    const hot: Point[][] = []
    const paintEdges = local
      ? visibleEdges.filter((edge) => layout?.has(edge.from) && layout.has(edge.to))
      : visibleEdges
    for (const edge of paintEdges) {
      const from = byId.get(edge.from)
      const to = byId.get(edge.to)
      if (!from || !to) continue
      const a = toScreen(pointOf(from, liveDraft, layout), camera, size)
      const b = toScreen(pointOf(to, liveDraft, layout), camera, size)
      if (localLayout && !localLayout.orbit) {
        // The compact grid shows direct relationships to the focus only.
        if (from.id === to.id) continue
        if (from.id === localFocus) hot.push(gridConnector(a, b, localLayout, scale))
        else if (to.id === localFocus) hot.push(gridConnector(b, a, localLayout, scale))
        continue
      }
      if (hiddenEdge(a, b, size, halfW + 48)) continue
      const fromSize = localLayout ? localCardSize(localLayout, from.id, localFocus) : { w: CARD_W, h: CARD_H }
      const toSize = localLayout ? localCardSize(localLayout, to.id, localFocus) : { w: CARD_W, h: CARD_H }
      const path = route(
        a,
        b,
        (Math.max(fromSize.w, toSize.w) * scale) / 2,
        (Math.max(fromSize.h, toSize.h) * scale) / 2,
      )
      if (edge.from === selected || edge.to === selected || edge.from === localFocus || edge.to === localFocus) hot.push(path)
      else if (edge.kind === 'team') team.push(path)
      else quiet.push(path)
    }

    ctx.save()
    ctx.lineJoin = 'miter'
    ctx.lineCap = 'butt'
    ctx.miterLimit = 2
    ctx.strokeStyle = TRACE
    ctx.lineWidth = 1.35
    for (const path of quiet) strokeRoute(ctx, path)
    ctx.strokeStyle = TEAM
    ctx.lineWidth = 1.55
    for (const path of team) strokeRoute(ctx, path)
    ctx.strokeStyle = HOT
    ctx.lineWidth = 2
    for (const path of hot) strokeRoute(ctx, path)
    ctx.restore()
  }, [active, byId, camera, dense, draft, linked, local, localFocus, localLayout, scale, selected, size, view, visibleEdges, visibleIds, visibleNodes])

  useLayoutEffect(() => {
    paint()
  }, [paint])

  const localPoint = (event: { clientX: number; clientY: number }): Point => {
    const el = rootRef.current
    if (!el) return { x: 0, y: 0 }
    const rect = el.getBoundingClientRect()
    return { x: event.clientX - rect.left, y: event.clientY - rect.top }
  }

  const applyPointer = (p: Point): void => {
    const drag = dragRef.current
    if (!drag) return
    if (drag.mode === 'pan') {
      const dx = p.x - drag.px
      const dy = p.y - drag.py
      if (Math.hypot(dx, dy) < DRAG_PX) return
      applyCamera(
        {
          x: drag.cx - dx / camRef.current.zoom,
          y: drag.cy - dy / camRef.current.zoom,
          zoom: camRef.current.zoom,
        },
        true,
      )
      return
    }
    const dx = p.x - drag.px
    const dy = p.y - drag.py
    if (!drag.moved && Math.hypot(dx, dy) < DRAG_PX) return
    if (localRef.current) return
    drag.moved = true
    const next = {
      id: drag.id,
      point: {
        x: drag.start.x + dx / camRef.current.zoom,
        y: drag.start.y + dy / camRef.current.zoom,
      },
    }
    draftRef.current = next
    setDraft(next)
  }

  const flushPointer = (): void => {
    moveRaf.current = 0
    const pending = pendingMove.current
    pendingMove.current = null
    if (pending) applyPointer(pending)
  }

  const nearest = (sx: number, sy: number): Vertex | undefined => {
    const cam = camRef.current
    const box = sizeRef.current
    const denseNow = !localRef.current && denseMode(cam.zoom, inViewCount)
    let best: Vertex | undefined
    let bestD = Infinity
    const hits = localRef.current ? localNodes : visibleNodes
    for (const node of hits) {
      const p = toScreen(pointOf(node, draftRef.current, layoutRef.current), cam, box)
      const layout = localLayout
      const half = layout
        ? { w: (localCardSize(layout, node.id, localFocus).w * cam.zoom) / 2, h: (localCardSize(layout, node.id, localFocus).h * cam.zoom) / 2 }
        : hitHalf(node.kind, cam.zoom, denseNow)
      if (Math.abs(sx - p.x) > half.w || Math.abs(sy - p.y) > half.h) continue
      const d = Math.hypot(p.x - sx, p.y - sy)
      if (d < bestD || (d === bestD && best && node.id < best.id)) {
        bestD = d
        best = node
      }
    }
    return best
  }

  const onBackgroundDown = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (view !== 'graph' || event.button !== 0) return
    const target = event.target
    if (!(target instanceof Element)) return
    if (target.closest('button, input, .graph-toolbar, .graph-zoom, .graph-actions, .graph-filter, .graph-list, .graph-title')) {
      return
    }
    const p = localPoint(event)
    dragRef.current = { mode: 'pan', px: p.x, py: p.y, cx: camRef.current.x, cy: camRef.current.y }
    setPanning(true)
    event.currentTarget.setPointerCapture(event.pointerId)
  }

  const onNodeDown = (event: ReactPointerEvent<HTMLButtonElement>, node: Vertex): void => {
    if (event.button !== 0) return
    event.stopPropagation()
    const p = localPoint(event)
    dragRef.current = {
      mode: 'node',
      id: node.id,
      px: p.x,
      py: p.y,
      start: { x: node.point.x, y: node.point.y },
      moved: false,
    }
    event.currentTarget.setPointerCapture(event.pointerId)
  }

  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (!dragRef.current) return
    pendingMove.current = localPoint(event)
    if (!moveRaf.current) moveRaf.current = window.requestAnimationFrame(flushPointer)
  }

  const onPointerUp = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (moveRaf.current) {
      window.cancelAnimationFrame(moveRaf.current)
      moveRaf.current = 0
    }
    pendingMove.current = null
    const p = localPoint(event)
    applyPointer(p)
    const drag = dragRef.current
    dragRef.current = null
    setPanning(false)
    if (!drag) return
    if (drag.mode === 'pan') {
      if (Math.hypot(p.x - drag.px, p.y - drag.py) < DRAG_PX) {
        const hit = nearest(p.x, p.y)
        if (hit) onSelect(hit.id)
      }
      return
    }
    const current = draftRef.current
    if (orbit && drag.id === localFocus && Math.hypot(p.x - drag.px, p.y - drag.py) < DRAG_PX) {
      onOpen(drag.id)
    } else if (!localRef.current && drag.moved && current && current.id === drag.id) {
      onMove(drag.id, current.point)
    } else {
      onSelect(drag.id)
    }
    draftRef.current = null
    setDraft(null)
  }

  const moveFocus = (fromId: string, dx: number, dy: number): void => {
    const origin = byId.get(fromId)
    if (!origin) return
    const start = pointOf(origin, draftRef.current, layoutRef.current)
    let best: Vertex | undefined
    let bestScore = Infinity
    const pool = localRef.current ? localNodes : visibleNodes
    for (const node of pool) {
      if (node.id === fromId) continue
      const p = pointOf(node, draftRef.current, layoutRef.current)
      const vx = p.x - start.x
      const vy = p.y - start.y
      const along = vx * dx + vy * dy
      if (along <= 8) continue
      const side = Math.abs(vx * dy - vy * dx)
      const score = along + side * 1.8
      if (score < bestScore) {
        bestScore = score
        best = node
      }
    }
    if (!best) return
    focusIdRef.current = best.id
    onSelect(best.id)
    revealNode(best)
  }

  const onNodeKey = (event: ReactKeyboardEvent<HTMLButtonElement>, node: Vertex): void => {
    if (event.key === 'Enter') {
      event.preventDefault()
      onOpen(node.id)
      return
    }
    if (event.key === ' ') {
      event.preventDefault()
      onSelect(node.id)
      return
    }
    if (event.key === 'ArrowRight') {
      event.preventDefault()
      event.stopPropagation()
      moveFocus(node.id, 1, 0)
    } else if (event.key === 'ArrowLeft') {
      event.preventDefault()
      event.stopPropagation()
      moveFocus(node.id, -1, 0)
    } else if (event.key === 'ArrowDown') {
      event.preventDefault()
      event.stopPropagation()
      moveFocus(node.id, 0, 1)
    } else if (event.key === 'ArrowUp') {
      event.preventDefault()
      event.stopPropagation()
      moveFocus(node.id, 0, -1)
    }
  }

  const htmlNodes = useMemo(() => {
    if (view !== 'graph') return []
    if (local) return localNodes
    if (dense) {
      const keep = new Set<string>([selected, ...active])
      if (draft) keep.add(draft.id)
      if (focusedCard) keep.add(focusedCard)
      return visibleNodes.filter((node) => keep.has(node.id))
    }
    const margin = Math.max(72, (CARD_W * scale) / 2 + 16)
    const shown: Vertex[] = []
    for (const node of visibleNodes) {
      const p = toScreen(pointOf(node, draft, null), camera, size)
      if (inView(p, size, margin) || node.id === selected) shown.push(node)
      if (shown.length >= CARD_CAP && node.id !== selected) break
    }
    if (!shown.some((node) => node.id === selected)) {
      const current = visibleNodes.find((node) => node.id === selected)
      if (current) shown.push(current)
    }
    return shown
  }, [active, camera, dense, draft, focusedCard, local, localNodes, scale, selected, size, view, visibleNodes])

  const openList = (): void => {
    if (view === 'list') return
    listFocusRef.current = selected || 'search'
    setView('list')
  }

  const openGraph = (): void => {
    if (view === 'graph') return
    listFocusRef.current = 'graph'
    setView('graph')
  }

  const focusListRow = (id: string): void => {
    // The row already exists even when selection is unchanged and React skips rendering.
    listRef.current?.querySelector<HTMLButtonElement>(`[data-list="${CSS.escape(id)}"]`)?.focus()
    onSelect(id)
  }

  const focusNodeButton = (id: string): HTMLButtonElement | null => {
    return rootRef.current?.querySelector<HTMLButtonElement>(`[data-node="${CSS.escape(id)}"]`) ?? null
  }

  const restoreGraphFocus = (): void => {
    const selectedButton = selected ? focusNodeButton(selected) : null
    if (selectedButton) {
      selectedButton.focus()
      return
    }
    if (!localRef.current && denseMode(camRef.current.zoom, inViewCount)) {
      listBtnRef.current?.focus()
      return
    }
    rootRef.current?.focus()
  }

  useLayoutEffect(() => {
    const root = rootRef.current
    if (!root) return
    const listTarget = listFocusRef.current
    if (listTarget) {
      listFocusRef.current = null
      if (listTarget === 'search') {
        searchRef.current?.focus()
        return
      }
      if (listTarget === 'graph') {
        restoreGraphFocus()
        return
      }
      const row = listRef.current?.querySelector<HTMLButtonElement>(`[data-list="${CSS.escape(listTarget)}"]`)
      if (row) {
        row.focus()
        return
      }
      searchRef.current?.focus()
      return
    }
    const pending = focusIdRef.current
    if (pending) {
      const button = focusNodeButton(pending)
      if (button) {
        focusIdRef.current = null
        button.focus()
        return
      }
    }
    const held = focusedCardRef.current
    if (!held || view !== 'graph') return
    const activeEl = document.activeElement
    const lost = !activeEl || activeEl === document.body || activeEl === document.documentElement
    if (!lost) return
    const heldButton = focusNodeButton(held)
    if (heldButton) {
      heldButton.focus()
      return
    }
    focusedCardRef.current = null
    setFocusedCard(null)
    restoreGraphFocus()
  }, [camera, htmlNodes, inViewCount, listRows, selected, view])

  const graphClass = ['graph', view === 'list' ? 'list' : '', dense ? 'dots' : '', local ? 'local' : '', orbit ? 'orbit-focus' : '', compact && !dense && !local ? 'compact' : '', panning ? 'panning' : '', motionOff ? 'reduce' : '', noGlow ? 'no-glow' : '']
    .filter(Boolean)
    .join(' ')

  return (
    <div
      ref={rootRef}
      className={graphClass}
      style={{ flex: 1, height: '100%', minWidth: 0, position: 'relative', overflow: 'hidden' }}
      onPointerDown={onBackgroundDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      tabIndex={view === 'graph' ? 0 : undefined}
      aria-describedby={view === 'graph' && dense ? 'graph-dense-help' : view === 'graph' && local ? 'graph-local-help' : undefined}
      onKeyDown={(event) => {
        if (view !== 'graph') return
        if (dense && (event.key === 'l' || event.key === 'L') && !event.ctrlKey && !event.metaKey && !event.altKey) {
          const target = event.target
          if (target instanceof HTMLElement && target.closest('input, textarea, [contenteditable="true"]')) return
          event.preventDefault()
          openList()
          return
        }
        if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft' && event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
        const currentId = visibleIds.has(selected) ? selected : local ? localFocus : ''
        const current = currentId ? byId.get(currentId) : undefined
        if (!current) return
        event.preventDefault()
        if (event.key === 'ArrowRight') moveFocus(current.id, 1, 0)
        else if (event.key === 'ArrowLeft') moveFocus(current.id, -1, 0)
        else if (event.key === 'ArrowDown') moveFocus(current.id, 0, 1)
        else moveFocus(current.id, 0, -1)
      }}
      onDoubleClick={(event) => {
        if (!dense || view !== 'graph') return
        const p = localPoint(event)
        const hit = nearest(p.x, p.y)
        if (hit) onOpen(hit.id)
      }}
    >
      <canvas
        ref={canvasRef}
        className="graph-canvas"
        aria-hidden="true"
        style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', display: view === 'graph' ? 'block' : 'none' }}
      />

      {view === 'graph' ? (
        <div className="graph-title">
          <span className="graph-title-kicker">{orbit ? 'Connections' : 'Technical map'}</span>
          <strong className="graph-title-name">{orbit ? byId.get(localFocus)?.title : projectTitle}</strong>
        </div>
      ) : null}

      <div className="graph-nodes" style={{ position: 'absolute', inset: 0, pointerEvents: 'none' }}>
        {htmlNodes.map((node) => {
          const p = toScreen(pointOf(node, draft, localLayout?.points ?? null), camera, size)
          const localSize = localLayout ? localCardSize(localLayout, node.id, localFocus) : null
          const denseSelected = dense && node.id === selected
          const style: CSSProperties = {
            position: 'absolute',
            left: p.x,
            top: p.y,
            width: localSize
              ? localSize.w * scale
              : dense
                ? denseSelected
                  ? Math.min(Math.max(168, size.w - 32), 280)
                  : Math.max(CARD_W * scale, 112)
                : CARD_W * scale,
            height: localSize
              ? localSize.h * scale
              : dense
                ? denseSelected
                  ? Math.max(56, CARD_H * scale)
                  : Math.max(CARD_H * scale, 40)
                : CARD_H * scale,
            transform: 'translate(-50%, -50%)',
            pointerEvents: 'auto',
          }
          const pressedId = local ? localFocus : selected
          const cls = [
            'vertex',
            `vertex-${node.kind}`,
            node.team?.role === 'lead' ? 'team-lead' : '',
            node.team?.role === 'worker' ? 'team-worker' : '',
            node.id === pressedId ? 'selected' : '',
            linked.has(node.id) && node.id !== pressedId ? 'near' : '',
            active.has(node.id) ? 'active' : '',
          ]
            .filter(Boolean)
            .join(' ')
          return (
            <button
              key={node.id}
              type="button"
              className={cls}
              style={style}
              data-node={node.id}
              aria-label={orbit ? undefined : nodeAriaLabel(node)}
              aria-pressed={node.id === pressedId}
              title={nodeTitle(node)}
              onPointerDown={(event) => onNodeDown(event, node)}
              onClick={(event) => {
                // Assistive technology can activate a button without pointer events.
                if (event.detail === 0) {
                  if (orbit && node.id === localFocus) onOpen(node.id)
                  else onSelect(node.id)
                }
              }}
              onDoubleClick={(event) => {
                event.stopPropagation()
                if (!orbit) onOpen(node.id)
              }}
              onKeyDown={(event) => onNodeKey(event, node)}
              onFocus={() => {
                focusedCardRef.current = node.id
                setFocusedCard(node.id)
              }}
              onBlur={(event) => {
                if (!event.currentTarget.isConnected) return
                const next = event.relatedTarget
                if (next instanceof Element && next.closest('.graph .vertex')) return
                if (focusedCardRef.current === node.id) focusedCardRef.current = null
                setFocusedCard((current) => (current === node.id ? null : current))
              }}
            >
              {orbit ? <>
                <span className="orbit-name"><NodeIcon node={node} size={18}/><span className="node-name">{node.title}</span></span>
                <span className="orbit-type">{nodeListKind(node)}{active.has(node.id) ? ' · Live' : ''}</span>
              </> : <>
                <span className="vertex-row" aria-hidden="true">
                  <span className="vertex-id" data-code={codes.get(node.id) ?? ''}/>
                  <span className="vertex-kind" data-code={nodeKindText(node, active.has(node.id))}/>
                </span>
                <span className="node-name">{node.title}</span>
              </>}
            </button>
          )
        })}
      </div>

      <div className="graph-toolbar" ref={filterRef} style={{ position: 'absolute', top: 12, left: 12, zIndex: 3 }}>
        <button
          type="button"
          className={filterOpen ? 'graph-tool on' : 'graph-tool'}
          aria-expanded={filterOpen}
          aria-haspopup="true"
          onClick={() => setFilterOpen((open) => !open)}
        >
          <Filter size={16} strokeWidth={2} />
          Filter
        </button>
        <div className="graph-toggle" role="group" aria-label="View">
          <button
            type="button"
            className={view === 'graph' ? 'on' : ''}
            aria-pressed={view === 'graph'}
            aria-label="Graph"
            onClick={() => openGraph()}
          >
            <Network size={16} strokeWidth={2} />
          </button>
          <button
            ref={listBtnRef}
            type="button"
            className={view === 'list' ? 'on' : ''}
            aria-pressed={view === 'list'}
            aria-label="List"
            aria-describedby={view === 'graph' && dense ? 'graph-dense-help' : undefined}
            onClick={() => openList()}
          >
            <List size={16} strokeWidth={2} />
            {dense || view === 'list' || narrow ? <span className="graph-toggle-label">List</span> : null}
          </button>
        </div>
        {!narrow && view === 'graph' && <button type="button" className={'graph-tool orbit-toggle'+(orbit?' on':'')}
          aria-pressed={orbit} onClick={orbit ? showOverview : showLocal}
          title={orbit?'Return to the complete project layout':'Focus on direct connections to the selected node'}>
          <Orbit size={16} strokeWidth={2}/>{orbit?'Overview':'Focus'}
        </button>}
        <span className="graph-count" title={orbit?'Direct connections':'Visible nodes'}>{connections?.total ?? visibleNodes.length}</span>
        {narrow && view === 'graph' ? (
          <button
            type="button"
            className="graph-tool"
            aria-pressed={scope === 'full'}
            onClick={() => (scope === 'local' ? showOverview() : showLocal())}
          >
            {scope === 'local' ? 'Overview' : 'Local'}
          </button>
        ) : null}
        {filterOpen ? (
          <div className="graph-filter" role="dialog" aria-label="Filter kinds">
            {KINDS.map((kind) => (
              <label key={kind} className="graph-filter-row">
                <input
                  type="checkbox"
                  checked={kinds[kind]}
                  onChange={() => setKinds((prev) => ({ ...prev, [kind]: !prev[kind] }))}
                />
                <span>{labels[kind]}</span>
              </label>
            ))}
          </div>
        ) : null}
      </div>

      {view === 'graph' && dense ? (
        <p className="graph-dense-help" id="graph-dense-help">
          Overview zoom. Press L or use List to browse nodes.
        </p>
      ) : null}

      {view === 'graph' && local && (
        <div className={orbit ? 'orbit-help' : 'graph-local-help'} id="graph-local-help">
          {connections ? connections.pages > 1 ? <div className="orbit-pages row">
            <button type="button" className="icon" aria-label="Previous connections" disabled={connections.index===0}
              onClick={()=>setPage({id:localFocus,index:connections.index-1})}><ChevronLeft size={16} strokeWidth={2}/></button>
            <span aria-live="polite">{connections.index+1} / {connections.pages}</span>
            <button type="button" className="icon" aria-label="Next connections" disabled={connections.index+1>=connections.pages}
              onClick={()=>setPage({id:localFocus,index:connections.index+1})}><ChevronRight size={16} strokeWidth={2}/></button>
          </div> : connections.total ? 'Select a connection · Open the center' : 'No visible connections'
            : 'Related nodes. Overview shows the full map.'}
        </div>
      )}

      {view === 'graph' ? (
        <>
          <div className="graph-zoom" style={{ position: 'absolute', left: 12, bottom: 12, zIndex: 3 }}>
            <button
              type="button"
              aria-label="Zoom out"
              onClick={() => zoomAt(size.w / 2, size.h / 2, camera.zoom / 1.15)}
            >
              <Minus size={16} strokeWidth={2} />
            </button>
            <span className="graph-zoom-value">{Math.round(camera.zoom * 100)}%</span>
            <button
              type="button"
              aria-label="Zoom in"
              onClick={() => zoomAt(size.w / 2, size.h / 2, camera.zoom * 1.15)}
            >
              <Plus size={16} strokeWidth={2} />
            </button>
          </div>
          <div className="graph-actions" style={{ position: 'absolute', right: 12, bottom: 12, zIndex: 3 }}>
            <button type="button" title="Center selected node" aria-label="Center selected node" onClick={focusSelection}>
              <Crosshair size={16} strokeWidth={2} />
            </button>
            <button type="button" title="Fit all nodes" aria-label="Fit" onClick={fit}>
              <Maximize2 size={16} strokeWidth={2} />
            </button>
            {!local && <button
              type="button"
              title="Reset saved positions"
              aria-label="Reset positions"
              onClick={() => {
                if (window.confirm('Reset all saved node positions in this project?')) {
                  fittedKeyRef.current = ''
                  userCamRef.current = false
                  onReset()
                }
              }}
            >
              <RotateCcw size={16} strokeWidth={2} />
            </button>}
          </div>
        </>
      ) : (
        <div
          className="graph-list"
          ref={listRef}
          style={{ position: 'absolute', inset: 0, zIndex: 2 }}
          onKeyDown={(event) => {
            if (event.key === 'Escape' && !filterOpen) {
              event.preventDefault()
              openGraph()
            }
          }}
        >
          <label className="graph-search">
            <Search size={16} strokeWidth={2} />
            <input
              ref={searchRef}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Search"
              aria-label="Search nodes"
              onKeyDown={(event) => {
                if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
                const next = event.key === 'ArrowDown' ? listRows[0] : listRows[listRows.length - 1]
                if (!next) return
                event.preventDefault()
                focusListRow(next.id)
              }}
            />
            {query ? (
              <button type="button" aria-label="Clear search" onClick={() => setQuery('')}>
                <X size={16} strokeWidth={2} />
              </button>
            ) : null}
          </label>
          <div className="graph-list-rows">
            <div role="listbox" aria-label="Nodes">
              {listRows.map((node, index) => {
                const tabStop = selectedInList ? node.id === selected : index === 0
                return (
                <button
                  key={node.id}
                  type="button"
                  role="option"
                  data-list={node.id}
                  tabIndex={tabStop ? 0 : -1}
                  aria-selected={node.id === selected}
                  className={`graph-list-item vertex-${node.kind}${node.team?.role === 'lead' ? ' team-lead' : ''}${node.team?.role === 'worker' ? ' team-worker' : ''}${node.id === selected ? ' selected' : ''}`}
                  onClick={() => onSelect(node.id)}
                  onDoubleClick={() => onOpen(node.id)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') {
                      event.preventDefault()
                      onOpen(node.id)
                      return
                    }
                    if (event.key === 'ArrowDown' || event.key === 'ArrowUp' || event.key === 'Home' || event.key === 'End') {
                      event.preventDefault()
                      const nextIndex =
                        event.key === 'Home' ? 0 : event.key === 'End' ? listRows.length - 1 : event.key === 'ArrowDown' ? index + 1 : index - 1
                      const next = listRows[nextIndex]
                      if (!next) return
                      focusListRow(next.id)
                    }
                  }}
                >
                  <span className="graph-list-id">{codes.get(node.id)}</span>
                  <span className="node-name">{node.title}</span>
                  <span className="graph-list-kind">{nodeListKind(node)}</span>
                  {linked.has(node.id) && node.id !== selected ? <span className="graph-list-link">Linked</span> : null}
                </button>
                )
              })}
            </div>
            {listRows.length === 0 ? (
              <div className="empty" role="status">{query.trim() ? 'No matching nodes' : 'No visible nodes'}</div>
            ) : null}
          </div>
        </div>
      )}
    </div>
  )
}
