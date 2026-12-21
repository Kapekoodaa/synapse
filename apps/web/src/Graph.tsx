import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { CSSProperties, KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent } from 'react'
import { Crosshair, Filter, List, Maximize2, Minus, Network, Plus, RotateCcw, Search, X } from 'lucide-react'
import type { Vertex, Edge } from './network'
import type { Point } from '../../../packages/shared/src/model'
import { labels } from './icons'
import { drawDense } from './dense'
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
const TRACE = '#7a8086'
const HOT = '#e85d04'
const FIELD = '#121416'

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

function pointOf(node: Vertex, draft: { id: string; point: Point } | null): Point {
  return draft && draft.id === node.id ? draft.point : node.point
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
  const { nodes, edges, selected, onSelect, onOpen, onMove, onReset, activeIds, reduceMotion } = props
  const rootRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const filterRef = useRef<HTMLDivElement>(null)
  const camRef = useRef<Camera>({ x: 0, y: 0, zoom: 1 })
  const sizeRef = useRef<Size>({ w: 960, h: 760 })
  const dragRef = useRef<Drag | null>(null)
  const draftRef = useRef<{ id: string; point: Point } | null>(null)
  const userCamRef = useRef(false)
  const fittedKeyRef = useRef('')
  const moveRaf = useRef(0)
  const pendingMove = useRef<Point | null>(null)
  const focusIdRef = useRef<string | null>(null)

  const [size, setSize] = useState<Size>({ w: 960, h: 760 })
  const [camera, setCamera] = useState<Camera>({ x: 0, y: 0, zoom: 1 })
  const [kinds, setKinds] = useState<KindMap>(allKinds)
  const [view, setView] = useState<'graph' | 'list'>('graph')
  const [filterOpen, setFilterOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [draft, setDraft] = useState<{ id: string; point: Point } | null>(null)
  const [reduced, setReduced] = useState(false)
  const [panning, setPanning] = useState(false)

  camRef.current = camera
  sizeRef.current = size

  const active = useMemo(() => new Set(activeIds), [activeIds])
  const byId = useMemo(() => new Map(nodes.map((node) => [node.id, node])), [nodes])
  const codes = useMemo(() => stampCodes(nodes), [nodes])
  const projectTitle = useMemo(() => nodes.find((node) => node.kind === 'project')?.title ?? 'Project', [nodes])
  const visibleNodes = useMemo(
    () => nodes.filter((node) => kinds[node.kind] || node.id === selected),
    [nodes, kinds, selected],
  )
  const visibleIds = useMemo(() => new Set(visibleNodes.map((node) => node.id)), [visibleNodes])
  const visibleEdges = useMemo(
    () => edges.filter((edge) => visibleIds.has(edge.from) && visibleIds.has(edge.to)),
    [edges, visibleIds],
  )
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

  const scale = camera.zoom
  const compact = scale < 0.9
  const inViewCount = useMemo(() => {
    const margin = Math.max(72, (CARD_W * scale) / 2 + 16)
    let count = 0
    for (const node of visibleNodes) {
      const p = toScreen(pointOf(node, draft), camera, size)
      if (inView(p, size, margin) || node.id === selected) count += 1
    }
    return count
  }, [camera, draft, scale, selected, size, visibleNodes])
  const dense = denseMode(camera.zoom, inViewCount)
  const motionOff = reduceMotion || reduced

  const applyCamera = useCallback((next: Camera, user: boolean) => {
    const zoom = clamp(next.zoom, ZOOM_MIN, ZOOM_MAX)
    const cam = { x: next.x, y: next.y, zoom }
    camRef.current = cam
    if (user) userCamRef.current = true
    setCamera(cam)
  }, [])

  const fit = useCallback(() => {
    userCamRef.current = false
    applyCamera(fitCamera(visibleNodes, sizeRef.current), false)
  }, [applyCamera, visibleNodes])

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
      const p = toScreen(pointOf(node, draftRef.current), cam, box)
      const hw = (CARD_W * cam.zoom) / 2
      const hh = (CARD_H * cam.zoom) / 2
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
    [applyCamera],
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
    const key = `${nodeKey}|${size.w}x${size.h}|${KINDS.filter((kind) => kinds[kind]).join(',')}`
    if (fittedKeyRef.current === key) return
    if (userCamRef.current && fittedKeyRef.current !== '') {
      fittedKeyRef.current = key
      return
    }
    fittedKeyRef.current = key
    applyCamera(fitCamera(visibleNodes, size), false)
  }, [applyCamera, kinds, nodeKey, size, visibleNodes])

  function focusSelection() {
    const node = byId.get(selected)
    if (!node) return
    if (!kinds[node.kind]) setKinds((current) => ({ ...current, [node.kind]: true }))
    applyCamera({ x: node.point.x, y: node.point.y, zoom: Math.max(camera.zoom, 1) }, true)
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
    ctx.fillStyle = FIELD
    ctx.fillRect(0, 0, size.w, size.h)

    const liveDraft = draftRef.current
    if (dense) {
      const points = new Map<string, Point>()
      for (const node of visibleNodes) points.set(node.id, toScreen(pointOf(node, liveDraft), camera, size))
      drawDense(ctx, visibleNodes, visibleEdges, points, selected, active, size)
      return
    }

    const halfW = (CARD_W * scale) / 2
    const halfH = (CARD_H * scale) / 2
    const quiet: Point[][] = []
    const hot: Point[][] = []
    for (const edge of visibleEdges) {
      const from = byId.get(edge.from)
      const to = byId.get(edge.to)
      if (!from || !to) continue
      const a = toScreen(pointOf(from, liveDraft), camera, size)
      const b = toScreen(pointOf(to, liveDraft), camera, size)
      if (hiddenEdge(a, b, size, halfW + 48)) continue
      const path = route(a, b, halfW, halfH)
      if (edge.from === selected || edge.to === selected) hot.push(path)
      else quiet.push(path)
    }

    ctx.save()
    ctx.lineJoin = 'miter'
    ctx.lineCap = 'butt'
    ctx.miterLimit = 2
    ctx.strokeStyle = TRACE
    ctx.lineWidth = 1.5
    for (const path of quiet) strokeRoute(ctx, path)
    ctx.strokeStyle = HOT
    ctx.lineWidth = 2
    for (const path of hot) strokeRoute(ctx, path)
    ctx.restore()
  }, [active, byId, camera, dense, draft, scale, selected, size, view, visibleEdges, visibleNodes])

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
    const denseNow = denseMode(cam.zoom, inViewCount)
    let best: Vertex | undefined
    let bestD = Infinity
    for (const node of visibleNodes) {
      const p = toScreen(pointOf(node, draftRef.current), cam, box)
      const half = hitHalf(node.kind, cam.zoom, denseNow)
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
    if (drag.moved && current && current.id === drag.id) {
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
    const start = pointOf(origin, draftRef.current)
    let best: Vertex | undefined
    let bestScore = Infinity
    for (const node of visibleNodes) {
      if (node.id === fromId) continue
      const p = pointOf(node, draftRef.current)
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
    if (dense) {
      const keep = new Set<string>([selected, ...active])
      if (draft) keep.add(draft.id)
      return visibleNodes.filter((node) => keep.has(node.id))
    }
    const margin = Math.max(72, (CARD_W * scale) / 2 + 16)
    const shown: Vertex[] = []
    for (const node of visibleNodes) {
      const p = toScreen(pointOf(node, draft), camera, size)
      if (inView(p, size, margin) || node.id === selected) shown.push(node)
      if (shown.length >= CARD_CAP && node.id !== selected) break
    }
    if (!shown.some((node) => node.id === selected)) {
      const current = visibleNodes.find((node) => node.id === selected)
      if (current) shown.push(current)
    }
    return shown
  }, [active, camera, dense, draft, scale, selected, size, view, visibleNodes])

  useLayoutEffect(() => {
    const id = focusIdRef.current
    if (!id) return
    const button = rootRef.current?.querySelector<HTMLButtonElement>(`[data-node="${CSS.escape(id)}"]`)
    if (!button) return
    focusIdRef.current = null
    button.focus()
  }, [camera, htmlNodes, selected])

  const graphClass = ['graph', view === 'list' ? 'list' : '', dense ? 'dots' : '', compact && !dense ? 'compact' : '', panning ? 'panning' : '', motionOff ? 'reduce' : '']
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
      onKeyDown={(event) => {
        if (view !== 'graph') return
        if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft' && event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
        const current = byId.get(selected)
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
          <span className="graph-title-kicker">Technical map</span>
          <strong className="graph-title-name">{projectTitle}</strong>
        </div>
      ) : null}

      <div className="graph-nodes" style={{ position: 'absolute', inset: 0, pointerEvents: 'none' }}>
        {htmlNodes.map((node) => {
          const p = toScreen(pointOf(node, draft), camera, size)
          const style: CSSProperties = {
            position: 'absolute',
            left: p.x,
            top: p.y,
            width: dense ? Math.max(CARD_W * scale, 112) : CARD_W * scale,
            height: dense ? Math.max(CARD_H * scale, 40) : CARD_H * scale,
            transform: 'translate(-50%, -50%)',
            pointerEvents: 'auto',
          }
          const cls = [
            'vertex',
            `vertex-${node.kind}`,
            node.id === selected ? 'selected' : '',
            linked.has(node.id) && node.id !== selected ? 'near' : '',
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
              aria-label={`${labels[node.kind]} ${node.title}`}
              aria-pressed={node.id === selected}
              title={node.filePath || node.title}
              onPointerDown={(event) => onNodeDown(event, node)}
              onClick={(event) => {
                // Assistive technology can activate a button without pointer events.
                if (event.detail === 0) onSelect(node.id)
              }}
              onDoubleClick={(event) => {
                event.stopPropagation()
                onOpen(node.id)
              }}
              onKeyDown={(event) => onNodeKey(event, node)}
            >
              <span className="vertex-row">
                <span className="vertex-id">{codes.get(node.id) ?? ''}</span>
                <span className="vertex-kind">{active.has(node.id) ? 'LIVE' : labels[node.kind].toUpperCase()}</span>
              </span>
              <span className="node-name">{node.title}</span>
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
          <Filter size={14} strokeWidth={1.75} />
          Filter
        </button>
        <div className="graph-toggle" role="group" aria-label="View">
          <button
            type="button"
            className={view === 'graph' ? 'on' : ''}
            aria-pressed={view === 'graph'}
            aria-label="Graph"
            onClick={() => setView('graph')}
          >
            <Network size={14} strokeWidth={1.75} />
          </button>
          <button
            type="button"
            className={view === 'list' ? 'on' : ''}
            aria-pressed={view === 'list'}
            aria-label="List"
            onClick={() => setView('list')}
          >
            <List size={14} strokeWidth={1.75} />
          </button>
        </div>
        <span className="graph-count">{visibleNodes.length}</span>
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

      {view === 'graph' ? (
        <>
          <div className="graph-zoom" style={{ position: 'absolute', left: 12, bottom: 12, zIndex: 3 }}>
            <button
              type="button"
              aria-label="Zoom out"
              onClick={() => zoomAt(size.w / 2, size.h / 2, camera.zoom / 1.15)}
            >
              <Minus size={14} strokeWidth={1.75} />
            </button>
            <span className="graph-zoom-value">{Math.round(camera.zoom * 100)}%</span>
            <button
              type="button"
              aria-label="Zoom in"
              onClick={() => zoomAt(size.w / 2, size.h / 2, camera.zoom * 1.15)}
            >
              <Plus size={14} strokeWidth={1.75} />
            </button>
          </div>
          <div className="graph-actions" style={{ position: 'absolute', right: 12, bottom: 12, zIndex: 3 }}>
            <button type="button" title="Center selected node" aria-label="Center selected node" onClick={focusSelection}>
              <Crosshair size={15} strokeWidth={1.75} />
            </button>
            <button type="button" title="Fit all nodes" aria-label="Fit" onClick={fit}>
              <Maximize2 size={14} strokeWidth={1.75} />
            </button>
            <button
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
              <RotateCcw size={14} strokeWidth={1.75} />
            </button>
          </div>
        </>
      ) : (
        <div className="graph-list" style={{ position: 'absolute', inset: 0, zIndex: 2 }}>
          <label className="graph-search">
            <Search size={14} strokeWidth={1.75} />
            <input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Search"
              aria-label="Search nodes"
            />
            {query ? (
              <button type="button" aria-label="Clear search" onClick={() => setQuery('')}>
                <X size={14} strokeWidth={1.75} />
              </button>
            ) : null}
          </label>
          <div className="graph-list-rows" role="listbox" aria-label="Nodes">
            {listRows.map((node) => (
              <button
                key={node.id}
                type="button"
                role="option"
                aria-selected={node.id === selected}
                className={node.id === selected ? 'graph-list-item selected' : 'graph-list-item'}
                onClick={() => onSelect(node.id)}
                onDoubleClick={() => onOpen(node.id)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') {
                    event.preventDefault()
                    onOpen(node.id)
                  }
                }}
              >
                <span className="graph-list-id">{codes.get(node.id)}</span>
                <span className="node-name">{node.title}</span>
                <span className="graph-list-kind">{labels[node.kind]}</span>
                {linked.has(node.id) && node.id !== selected ? <span className="graph-list-link">Linked</span> : null}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}
