import type { Point } from '../../../packages/shared/src/model'

const EPS = 1e-6
const CARD_HALF_W = 84
const CARD_HALF_H = 32
const PITCH_X = 224
const PITCH_Y = 116
const GRID_TOL = 0.18

function finite(n: number, fallback = 0): number {
  return Number.isFinite(n) ? n : fallback
}

function nearly(a: number, b: number): boolean {
  return Math.abs(a - b) <= EPS
}

function sign(n: number): number {
  return n < 0 ? -1 : 1
}

function clamp(n: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, n))
}

function pitchOf(half: number, pitchAtZoom1: number, halfAtZoom1: number): number {
  if (half <= EPS) return pitchAtZoom1
  return half * (pitchAtZoom1 / halfAtZoom1)
}

function onGrid(delta: number, pitch: number): boolean {
  if (pitch <= EPS) return false
  const steps = delta / pitch
  return Math.abs(steps - Math.round(steps)) <= GRID_TOL
}

function simplify(points: Point[]): Point[] {
  const out: Point[] = []
  for (const point of points) {
    const prev = out[out.length - 1]
    if (prev && nearly(prev.x, point.x) && nearly(prev.y, point.y)) continue
    out.push({ x: point.x, y: point.y })
  }
  let i = 1
  while (i < out.length - 1) {
    const a = out[i - 1]
    const b = out[i]
    const c = out[i + 1]
    if (!a || !b || !c) break
    const vertical = nearly(a.x, b.x) && nearly(b.x, c.x)
    const horizontal = nearly(a.y, b.y) && nearly(b.y, c.y)
    if (vertical || horizontal) out.splice(i, 1)
    else i += 1
  }
  if (out.length === 0) return [{ x: 0, y: 0 }, { x: 0, y: 0 }]
  if (out.length === 1) {
    const only = out[0] ?? { x: 0, y: 0 }
    return [only, { x: only.x, y: only.y }]
  }
  return out
}

function stub(center: Point, halfWidth: number, halfHeight: number): Point[] {
  const pad = Math.max(4, Math.min(Math.max(halfWidth, 1), Math.max(halfHeight, 1)) * 0.25)
  const x = center.x + halfWidth
  return [
    { x, y: center.y - pad },
    { x: x + pad, y: center.y - pad },
    { x: x + pad, y: center.y + pad },
    { x, y: center.y + pad },
  ]
}

function detour(a: Point, b: Point, halfWidth: number, halfHeight: number): Point[] {
  const pad = Math.max(6, Math.min(halfWidth || 8, halfHeight || 8) * 0.4)
  if (Math.abs(b.x - a.x) >= Math.abs(b.y - a.y)) {
    const yOut = Math.min(a.y, b.y) - halfHeight - pad
    return simplify([
      { x: a.x, y: a.y - halfHeight },
      { x: a.x, y: yOut },
      { x: b.x, y: yOut },
      { x: b.x, y: b.y - halfHeight },
    ])
  }
  const xOut = Math.max(a.x, b.x) + halfWidth + pad
  return simplify([
    { x: a.x + halfWidth, y: a.y },
    { x: xOut, y: a.y },
    { x: xOut, y: b.y },
    { x: b.x + halfWidth, y: b.y },
  ])
}

function gapChannel(exitA: number, exitB: number, origin: number, pitch: number): number {
  const lo = Math.min(exitA, exitB)
  const hi = Math.max(exitA, exitB)
  const mid = (exitA + exitB) / 2
  if (hi - lo <= EPS || pitch <= EPS) return mid
  let best = mid
  let bestD = Infinity
  const k0 = Math.round((mid - origin) / pitch - 0.5)
  for (let k = k0 - 3; k <= k0 + 3; k += 1) {
    const gap = origin + (k + 0.5) * pitch
    if (gap <= lo + EPS || gap >= hi - EPS) continue
    const d = Math.abs(gap - mid)
    if (d < bestD - EPS || (nearly(d, bestD) && gap < best)) {
      best = gap
      bestD = d
    }
  }
  return best
}

function preferHorizontal(
  dx: number,
  dy: number,
  gapX: number,
  gapY: number,
  pitchX: number,
  pitchY: number,
): boolean {
  if (gapX > EPS && gapY <= EPS) return true
  if (gapY > EPS && gapX <= EPS) return false
  const gridX = onGrid(dx, pitchX)
  const gridY = onGrid(dy, pitchY)
  if (gridX && gridY) {
    const nx = Math.max(0, Math.round(Math.abs(dx) / pitchX))
    const ny = Math.max(0, Math.round(Math.abs(dy) / pitchY))
    if (nx === 1 && ny !== 1) return true
    if (ny === 1 && nx !== 1) return false
    if (nx !== ny) return nx < ny
  }
  return Math.abs(dx) >= Math.abs(dy)
}

function horizontalDogleg(
  a: Point,
  b: Point,
  halfWidth: number,
  pitchX: number,
  snap: boolean,
): Point[] {
  const sx = sign(b.x - a.x)
  const start = { x: a.x + sx * halfWidth, y: a.y }
  const end = { x: b.x - sx * halfWidth, y: b.y }
  let mx = (start.x + end.x) / 2
  if (snap) mx = gapChannel(start.x, end.x, a.x, pitchX)
  mx = clamp(mx, Math.min(start.x, end.x), Math.max(start.x, end.x))
  return simplify([start, { x: mx, y: start.y }, { x: mx, y: end.y }, end])
}

function verticalDogleg(
  a: Point,
  b: Point,
  halfHeight: number,
  pitchY: number,
  snap: boolean,
): Point[] {
  const sy = sign(b.y - a.y)
  const start = { x: a.x, y: a.y + sy * halfHeight }
  const end = { x: b.x, y: b.y - sy * halfHeight }
  let my = (start.y + end.y) / 2
  if (snap) my = gapChannel(start.y, end.y, a.y, pitchY)
  my = clamp(my, Math.min(start.y, end.y), Math.max(start.y, end.y))
  return simplify([start, { x: start.x, y: my }, { x: end.x, y: my }, end])
}

export function route(a: Point, b: Point, halfWidth: number, halfHeight: number): Point[] {
  const hw = Math.max(0, finite(halfWidth))
  const hh = Math.max(0, finite(halfHeight))
  const start = { x: finite(a.x), y: finite(a.y) }
  const end = { x: finite(b.x), y: finite(b.y) }
  const dx = end.x - start.x
  const dy = end.y - start.y
  const pitchX = pitchOf(hw, PITCH_X, CARD_HALF_W)
  const pitchY = pitchOf(hh, PITCH_Y, CARD_HALF_H)

  if (Math.abs(dx) <= EPS && Math.abs(dy) <= EPS) return stub(start, hw, hh)

  const alignedX = Math.abs(dx) <= EPS
  const alignedY = Math.abs(dy) <= EPS
  const gapX = Math.abs(dx) - 2 * hw
  const gapY = Math.abs(dy) - 2 * hh

  if (alignedY && gapX > EPS) {
    const sx = sign(dx)
    return [
      { x: start.x + sx * hw, y: start.y },
      { x: end.x - sx * hw, y: end.y },
    ]
  }
  if (alignedX && gapY > EPS) {
    const sy = sign(dy)
    return [
      { x: start.x, y: start.y + sy * hh },
      { x: end.x, y: end.y - sy * hh },
    ]
  }

  if (gapX <= EPS && gapY <= EPS) return detour(start, end, hw, hh)

  const horizontal = preferHorizontal(dx, dy, gapX, gapY, pitchX, pitchY)
  if (horizontal && gapX > EPS) {
    return horizontalDogleg(start, end, hw, pitchX, onGrid(dx, pitchX))
  }
  if (gapY > EPS) {
    return verticalDogleg(start, end, hh, pitchY, onGrid(dy, pitchY))
  }
  if (gapX > EPS) {
    return horizontalDogleg(start, end, hw, pitchX, onGrid(dx, pitchX))
  }
  return detour(start, end, hw, hh)
}
