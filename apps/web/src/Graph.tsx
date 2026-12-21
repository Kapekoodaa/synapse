import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { CSSProperties, KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent } from 'react'
import { Crosshair, Filter, List, Maximize2, Minus, Network, Plus, RotateCcw, Search, X } from 'lucide-react'
import { drawDense } from './dense'
import type { Vertex, Edge } from './network'
import type { Point } from '../../../packages/shared/src/model'
import { NodeIcon, colors, labels } from './icons'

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
type NodeStyle = CSSProperties & { '--node-color': string }
type Star = { x: number; y: number; r: number; a: number }
type Drag =
  | { mode: 'pan'; px: number; py: number; cx: number; cy: number }
  | { mode: 'node'; id: string; px: number; py: number; start: Point; moved: boolean }

const KINDS: Vertex['kind'][] = ['project', 'note', 'task', 'memory', 'session', 'agent', 'file']
const ZOOM_MIN = 0.002
const ZOOM_MAX = 3
const DOT_ZOOM = 0.38
const LABEL_ZOOM = 0.43
const DRAG_PX = 4
const STARS = makeStars(140)

function clamp(n: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, n))
}

function hash(text: string): number {
  let h = 2166136261
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return h >>> 0
}

function makeStars(count: number): Star[] {
  const out: Star[] = []
  let s = 1
  const rnd = (): number => {
    s = (s * 16807) % 2147483647
    return (s - 1) / 2147483646
  }
  for (let i = 0; i < count; i += 1) {
    out.push({ x: rnd(), y: rnd(), r: 0.35 + rnd() * 1.05, a: 0.12 + rnd() * 0.38 })
  }
  return out
}

function rgba(hex: string, a: number): string {
  const raw = hex.startsWith('#') ? hex.slice(1) : hex
  const full = raw.length === 3 ? raw.split('').map((c) => c + c).join('') : raw
  const n = Number.parseInt(full, 16)
  if (!Number.isFinite(n)) return `rgba(181,151,255,${a})`
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`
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
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const node of nodes) {
    minX = Math.min(minX, node.point.x)
    minY = Math.min(minY, node.point.y)
    maxX = Math.max(maxX, node.point.x)
    maxY = Math.max(maxY, node.point.y)
  }
  const pad = Math.min(84, Math.max(59, size.w * 0.085))
  const bw = Math.max(maxX - minX, 160)
  const bh = Math.max(maxY - minY, 120)
  const zoom = clamp(Math.min(1.38, (size.w - pad * 2) / bw, (size.h - 176) / bh), ZOOM_MIN, ZOOM_MAX)
  return { x: (minX + maxX) / 2, y: (minY + maxY) / 2, zoom }
}

function quadPoint(a: Point, c: Point, b: Point, t: number): Point {
  const u = 1 - t
  return {
    x: u * u * a.x + 2 * u * t * c.x + t * t * b.x,
    y: u * u * a.y + 2 * u * t * c.y + t * t * b.y,
  }
}

function curveControl(a: Point, b: Point, key: string): Point {
  const dx = b.x - a.x
  const dy = b.y - a.y
  const len = Math.hypot(dx, dy) || 1
  const bend = Math.min(56, len * 0.16)
  const sign = hash(key) % 2 === 0 ? 1 : -1
  return {
    x: (a.x + b.x) / 2 + (-dy / len) * bend * sign,
    y: (a.y + b.y) / 2 + (dx / len) * bend * sign,
  }
}

function inView(p: Point, size: Size, margin: number): boolean {
  return p.x >= -margin && p.y >= -margin && p.x <= size.w + margin && p.y <= size.h + margin
}

function nodeScale(zoom: number): number {
  return clamp(0.67 + zoom * 0.33, 0.78, 1.2)
}

function allKinds(): KindMap {
  return { project: true, note: true, task: true, memory: true, session: true, agent: true, file:true }
}

function pointOf(node: Vertex, draft: { id: string; point: Point } | null): Point {
  return draft && draft.id === node.id ? draft.point : node.point
}

export function Graph(props: GraphProps) {
  const { nodes, edges, selected, onSelect, onOpen, onMove, onReset, activeIds, reduceMotion, noGlow } = props
  const rootRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const filterRef = useRef<HTMLDivElement>(null)
  const camRef = useRef<Camera>({ x: 0, y: 0, zoom: 1 })
  const sizeRef = useRef<Size>({ w: 960, h: 760 })
  const dragRef = useRef<Drag | null>(null)
  const userCamRef = useRef(false)
  const fittedKeyRef = useRef('')
  const timeRef = useRef(0)

  const [size, setSize] = useState<Size>({ w: 960, h: 760 })
  const [camera, setCamera] = useState<Camera>({ x: 0, y: 0, zoom: 1 })
  const [kinds, setKinds] = useState<KindMap>(allKinds)
  const [view, setView] = useState<'graph' | 'list'>('graph')
  const [filterOpen, setFilterOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [draft, setDraft] = useState<{ id: string; point: Point } | null>(null)
  const [reduced, setReduced] = useState(false)
  const [hidden, setHidden] = useState(false)

  camRef.current = camera
  sizeRef.current = size

  const active = useMemo(() => new Set(activeIds), [activeIds])
  const byId = useMemo(() => new Map(nodes.map((node) => [node.id, node])), [nodes])
  const visibleNodes = useMemo(() => nodes.filter((node) => kinds[node.kind]), [nodes, kinds])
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

  const dots = camera.zoom < DOT_ZOOM || (visibleNodes.length > 280 && camera.zoom < 0.72)
  const showLabels = camera.zoom >= LABEL_ZOOM && !dots
  const scale = nodeScale(camera.zoom)
  const animate = active.size > 0 && !(dots && visibleNodes.length > 420) && visibleNodes.length < 450 && !reduceMotion && !reduced && !hidden && view === 'graph'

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
    const syncHidden = (): void => setHidden(document.visibilityState === 'hidden')
    syncMotion()
    syncHidden()
    motion.addEventListener('change', syncMotion)
    document.addEventListener('visibilitychange', syncHidden)
    return () => {
      motion.removeEventListener('change', syncMotion)
      document.removeEventListener('visibilitychange', syncHidden)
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
    if (!kinds[node.kind]) setKinds((current) => ({...current,[node.kind]:true}))
    applyCamera({ x: node.point.x, y: node.point.y, zoom: Math.max(camera.zoom, 1.15) }, true)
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
    ctx.fillStyle = '#0c0d12'
    ctx.fillRect(0, 0, size.w, size.h)

    for (const star of STARS) {
      ctx.beginPath()
      ctx.fillStyle = `rgba(238,238,244,${star.a})`
      ctx.arc(star.x * size.w, star.y * size.h, star.r, 0, Math.PI * 2)
      ctx.fill()
    }

    const project = visibleNodes.find((node) => node.kind === 'project')
    if (project && !noGlow) {
      const home = toScreen(pointOf(project, draft), camera, size)
      const haze = ctx.createRadialGradient(home.x, home.y, 12, home.x, home.y, Math.max(size.w, size.h) * 0.42)
      haze.addColorStop(0, 'rgba(181,151,255,0.16)')
      haze.addColorStop(0.45, 'rgba(181,151,255,0.05)')
      haze.addColorStop(1, 'rgba(12,13,18,0)')
      ctx.fillStyle = haze
      ctx.fillRect(0, 0, size.w, size.h)
    }

    if (dots && visibleNodes.length > 420) {
      const points = new Map(visibleNodes.map(node => [node.id,toScreen(pointOf(node,draft),camera,size)]))
      drawDense(ctx,visibleNodes,visibleEdges,points,selected,active,size)
      return
    }
    const glow = !noGlow && visibleEdges.length < 220 && camera.zoom > 0.34
    const time = timeRef.current
    for (let i = 0; i < visibleEdges.length; i += 1) {
      const edge = visibleEdges[i]
      const from = byId.get(edge.from)
      const to = byId.get(edge.to)
      if (!from || !to) continue
      const a = toScreen(pointOf(from, draft), camera, size)
      const b = toScreen(pointOf(to, draft), camera, size)
      if (!inView(a, size, 80) && !inView(b, size, 80)) continue
      const key = `${edge.kind}:${edge.from}:${edge.to}`
      const c = curveControl(a, b, key)
      const hot = edge.from === selected || edge.to === selected
      const live = active.has(edge.from) || active.has(edge.to)
      const colorA = colors[from.kind]
      const colorB = colors[to.kind]
      const grad = ctx.createLinearGradient(a.x, a.y, b.x, b.y)
      grad.addColorStop(0, rgba(colorA, hot ? 0.95 : 0.55))
      grad.addColorStop(1, rgba(colorB, hot ? 0.95 : 0.55))
      ctx.save()
      ctx.strokeStyle = grad
      ctx.lineWidth = hot ? 1.7 : edge.kind === 'contains' ? 1.25 : 1
      ctx.lineCap = 'round'
      if (edge.kind === 'agent') ctx.setLineDash([3.5, 5.5])
      if (glow) {
        ctx.shadowBlur = hot ? 12 : live ? 9 : 6
        ctx.shadowColor = rgba(hot ? colorA : colorB, hot ? 0.55 : 0.28)
      }
      ctx.beginPath()
      ctx.moveTo(a.x, a.y)
      ctx.quadraticCurveTo(c.x, c.y, b.x, b.y)
      ctx.stroke()
      ctx.restore()

      const few = i % 4 === 0 || hot
      if (few && camera.zoom > 0.28) {
        const t = live && animate ? (time / 1400 + (hash(key) % 100) / 100) % 1 : 0.38
        const p = quadPoint(a, c, b, t)
        ctx.beginPath()
        ctx.fillStyle = rgba(hot ? colorA : colorB, hot ? 0.95 : 0.7)
        ctx.shadowBlur = glow ? 8 : 0
        ctx.shadowColor = rgba(colorA, 0.6)
        ctx.arc(p.x, p.y, hot ? 2.3 : 1.6, 0, Math.PI * 2)
        ctx.fill()
        ctx.shadowBlur = 0
      }
    }

    if (dots) {
      for (const node of visibleNodes) {
        const p = toScreen(pointOf(node, draft), camera, size)
        if (!inView(p, size, 16)) continue
        const r = node.kind === 'project' ? 7 : node.kind === 'agent' ? 5.5 : 4
        const on = node.id === selected
        const live = active.has(node.id)
        const pulse = live && animate ? 0.82 + 0.18 * Math.sin(time / 280) : 1
        ctx.beginPath()
        ctx.fillStyle = colors[node.kind]
        ctx.globalAlpha = on ? 1 : 0.88
        ctx.shadowBlur = noGlow || visibleNodes.length > 300 ? 0 : on || live ? 12 : 6
        ctx.shadowColor = rgba(colors[node.kind], 0.55)
        ctx.arc(p.x, p.y, r * pulse, 0, Math.PI * 2)
        ctx.fill()
        if (on) {
          ctx.globalAlpha = 1
          ctx.strokeStyle = '#eeeef4'
          ctx.lineWidth = 1.4
          ctx.stroke()
        }
        ctx.globalAlpha = 1
        ctx.shadowBlur = 0
      }
    }
  }, [
    active,
    animate,
    noGlow,
    byId,
    camera,
    dots,
    draft,
    selected,
    size,
    view,
    visibleEdges,
    visibleNodes,
  ])

  useLayoutEffect(() => {
    paint()
    if (!animate) return
    let frame = 0
    const loop = (now: number) => {
      if (now - timeRef.current >= 40) {
        timeRef.current = now
        paint()
      }
      frame = window.requestAnimationFrame(loop)
    }
    frame = window.requestAnimationFrame(loop)
    return () => window.cancelAnimationFrame(frame)
  }, [paint, animate])

  const localPoint = (event: { clientX: number; clientY: number }): Point => {
    const el = rootRef.current
    if (!el) return { x: 0, y: 0 }
    const rect = el.getBoundingClientRect()
    return { x: event.clientX - rect.left, y: event.clientY - rect.top }
  }

  const nearest = (sx: number, sy: number): Vertex | undefined => {
    let best: Vertex | undefined
    let bestD = 18
    for (const node of visibleNodes) {
      const p = toScreen(pointOf(node, draft), camRef.current, sizeRef.current)
      const d = Math.hypot(p.x - sx, p.y - sy)
      if (d < bestD) {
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
    if (target.closest('button, input, .graph-toolbar, .graph-zoom, .graph-actions, .graph-legend, .graph-filter, .graph-list')) {
      return
    }
    const p = localPoint(event)
    dragRef.current = { mode: 'pan', px: p.x, py: p.y, cx: camRef.current.x, cy: camRef.current.y }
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
    const drag = dragRef.current
    if (!drag) return
    const p = localPoint(event)
    if (drag.mode === 'pan') {
      const dx = p.x - drag.px
      const dy = p.y - drag.py
      if (Math.hypot(dx, dy) < 1) return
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
    setDraft({
      id: drag.id,
      point: {
        x: drag.start.x + dx / camRef.current.zoom,
        y: drag.start.y + dy / camRef.current.zoom,
      },
    })
  }

  const onPointerUp = (event: ReactPointerEvent<HTMLDivElement>): void => {
    const drag = dragRef.current
    dragRef.current = null
    if (!drag) return
    if (drag.mode === 'pan') {
      const p = localPoint(event)
      if (dots && Math.hypot(p.x - drag.px, p.y - drag.py) < DRAG_PX) {
        const hit = nearest(p.x, p.y)
        if (hit) onSelect(hit.id)
      }
      return
    }
    if (drag.moved && draft && draft.id === drag.id) {
      onMove(drag.id, draft.point)
    } else {
      onSelect(drag.id)
    }
    setDraft(null)
  }

  const onCanvasDouble = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (!dots || view !== 'graph') return
    const p = localPoint(event)
    const hit = nearest(p.x, p.y)
    if (hit) onOpen(hit.id)
  }

  const moveFocus = (fromId: string, dx: number, dy: number): void => {
    const origin = byId.get(fromId)
    if (!origin) return
    const start = pointOf(origin, draft)
    let best: Vertex | undefined
    let bestScore = Infinity
    for (const node of visibleNodes) {
      if (node.id === fromId) continue
      const p = pointOf(node, draft)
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
    onSelect(best.id)
    const button = rootRef.current?.querySelector<HTMLButtonElement>(`[data-node="${CSS.escape(best.id)}"]`)
    button?.focus()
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
      moveFocus(node.id, 1, 0)
    } else if (event.key === 'ArrowLeft') {
      event.preventDefault()
      moveFocus(node.id, -1, 0)
    } else if (event.key === 'ArrowDown') {
      event.preventDefault()
      moveFocus(node.id, 0, 1)
    } else if (event.key === 'ArrowUp') {
      event.preventDefault()
      moveFocus(node.id, 0, -1)
    }
  }

  const htmlNodes = useMemo(() => {
    if (view !== 'graph') return []
    const margin = 72
    return visibleNodes.filter((node) => {
      if (dots && node.id !== selected && !active.has(node.id)) return false
      const p = toScreen(pointOf(node, draft), camera, size)
      return inView(p, size, margin) || node.id === selected
    })
  }, [active, camera, dots, draft, selected, size, view, visibleNodes])

  const graphClass = [
    'graph',
    view === 'list' ? 'list' : '',
    dots ? 'dots' : '',
    showLabels ? 'labels' : '',
    dragRef.current?.mode === 'pan' ? 'panning' : '',
  ]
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
      onDoubleClick={onCanvasDouble}
    >
      <canvas
        ref={canvasRef}
        className="graph-canvas"
        aria-hidden="true"
        style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', display: view === 'graph' ? 'block' : 'none' }}
      />

      <div className="graph-nodes" style={{ position: 'absolute', inset: 0, pointerEvents: 'none' }}>
        {htmlNodes.map((node) => {
          const p = toScreen(pointOf(node, draft), camera, size)
          const style: NodeStyle = {
            position: 'absolute',
            left: p.x,
            top: p.y,
            width: 44,
            height: 44,
            transform: `translate(-50%, -50%) scale(${scale})`,
            pointerEvents: 'auto',
            '--node-color': colors[node.kind],
          }
          const cls = [
            'vertex',
            `vertex-${node.kind}`,
            node.id === selected ? 'selected' : '',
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
              onDoubleClick={(event) => {
                event.stopPropagation()
                onOpen(node.id)
              }}
              onKeyDown={(event) => onNodeKey(event, node)}
            >
              <span className="orb">
                <NodeIcon node={node} size={node.kind === 'project' ? 23 : 17} />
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
                <span className="graph-swatch" style={{ background: colors[kind] }} />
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
            <button type="button" title="Reset saved positions" aria-label="Reset positions" onClick={() => {
              if (window.confirm('Reset all saved node positions in this project?')) {
                fittedKeyRef.current = ''
                userCamRef.current = false
                onReset()
              }
            }}>
              <RotateCcw size={14} strokeWidth={1.75} />
            </button>
          </div>
          <div className="graph-legend" style={{ position: 'absolute', left: '50%', bottom: 12, transform: 'translateX(-50%)', zIndex: 3 }}>
            {KINDS.filter((kind) => kinds[kind]).map((kind) => (
              <span key={kind} className="graph-legend-item">
                <span className="graph-swatch" style={{ background: colors[kind] }} />
                {labels[kind]}
              </span>
            ))}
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
            {listRows.map((node) => {
              const style: NodeStyle = { '--node-color': colors[node.kind] }
              return (
                <button
                  key={node.id}
                  type="button"
                  role="option"
                  aria-selected={node.id === selected}
                  className={node.id === selected ? 'graph-list-item selected' : 'graph-list-item'}
                  style={style}
                  onClick={() => onSelect(node.id)}
                  onDoubleClick={() => onOpen(node.id)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') {
                      event.preventDefault()
                      onOpen(node.id)
                    }
                  }}
                >
                  <span className="orb">
                    <NodeIcon node={node} size={16} />
                  </span>
                  <span className="node-name">{node.title}</span>
                  <span className="graph-list-kind">{labels[node.kind]}</span>
                  {linked.has(node.id) && node.id !== selected ? <span className="graph-list-link">Linked</span> : null}
                </button>
              )
            })}
          </div>
        </div>
      )}
    </div>
  )
}
