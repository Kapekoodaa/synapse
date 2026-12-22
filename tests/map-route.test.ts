import { describe, expect, it } from 'vitest'
import { route } from '../apps/web/src/route'
import type { Point } from '../packages/shared/src/model'

const HW = 84
const HH = 32
const EPS = 1e-6

function onEdge(point: Point, center: Point, halfWidth: number, halfHeight: number): boolean {
  const dx = Math.abs(point.x - center.x)
  const dy = Math.abs(point.y - center.y)
  const onVertical = Math.abs(dx - halfWidth) <= 1e-4 && dy <= halfHeight + 1e-4
  const onHorizontal = Math.abs(dy - halfHeight) <= 1e-4 && dx <= halfWidth + 1e-4
  return onVertical || onHorizontal
}

function orthogonal(points: Point[]): boolean {
  for (let i = 1; i < points.length; i += 1) {
    const a = points[i - 1]
    const b = points[i]
    if (!a || !b) return false
    if (Math.abs(a.x - b.x) > EPS && Math.abs(a.y - b.y) > EPS) return false
  }
  return true
}

function expectRoute(points: Point[], a: Point, b: Point, halfWidth = HW, halfHeight = HH): void {
  expect(points.length).toBeGreaterThanOrEqual(2)
  const start = points[0]
  const end = points[points.length - 1]
  expect(start).toBeDefined()
  expect(end).toBeDefined()
  if (!start || !end) return
  expect(onEdge(start, a, halfWidth, halfHeight)).toBe(true)
  expect(onEdge(end, b, halfWidth, halfHeight)).toBe(true)
  expect(orthogonal(points)).toBe(true)
  for (const point of points) {
    expect(Number.isFinite(point.x)).toBe(true)
    expect(Number.isFinite(point.y)).toBe(true)
  }
}

function segmentCrossesInterior(
  a: Point,
  b: Point,
  center: Point,
  halfWidth: number,
  halfHeight: number,
): boolean {
  const left = center.x - halfWidth + 0.5
  const right = center.x + halfWidth - 0.5
  const top = center.y - halfHeight + 0.5
  const bottom = center.y + halfHeight - 0.5
  if (Math.abs(a.x - b.x) <= EPS) {
    if (a.x <= left || a.x >= right) return false
    const y0 = Math.min(a.y, b.y)
    const y1 = Math.max(a.y, b.y)
    return y0 < bottom && y1 > top
  }
  if (Math.abs(a.y - b.y) <= EPS) {
    if (a.y <= top || a.y >= bottom) return false
    const x0 = Math.min(a.x, b.x)
    const x1 = Math.max(a.x, b.x)
    return x0 < right && x1 > left
  }
  return true
}

function crossesAny(points: Point[], cards: Point[]): boolean {
  for (let i = 1; i < points.length; i += 1) {
    const a = points[i - 1]
    const b = points[i]
    if (!a || !b) continue
    for (const card of cards) {
      if (segmentCrossesInterior(a, b, card, HW, HH)) return true
    }
  }
  return false
}

describe('map route', () => {
  it('places endpoints on card edges', () => {
    const a = { x: 0, y: 0 }
    const b = { x: 224, y: 116 }
    const points = route(a, b, HW, HH)
    expectRoute(points, a, b)
    expect(points[0]?.x).toBe(HW)
    expect(points[0]?.y).toBe(0)
    expect(points[points.length - 1]?.x).toBe(224 - HW)
    expect(points[points.length - 1]?.y).toBe(116)
  })

  it('uses a straight aligned gap on the same row and column', () => {
    const row = route({ x: 0, y: 40 }, { x: 224, y: 40 }, HW, HH)
    expectRoute(row, { x: 0, y: 40 }, { x: 224, y: 40 })
    expect(row).toHaveLength(2)
    expect(row[0]?.y).toBe(40)
    expect(row[1]?.y).toBe(40)
    expect(row[0]?.x).toBe(HW)
    expect(row[1]?.x).toBe(224 - HW)

    const col = route({ x: -30, y: 0 }, { x: -30, y: 232 }, HW, HH)
    expectRoute(col, { x: -30, y: 0 }, { x: -30, y: 232 })
    expect(col).toHaveLength(2)
    expect(col[0]?.x).toBe(-30)
    expect(col[1]?.x).toBe(-30)
    expect(col[0]?.y).toBe(HH)
    expect(col[1]?.y).toBe(232 - HH)
  })

  it('routes near overlaps without leaving the edges undefined', () => {
    const overlap = route({ x: 0, y: 0 }, { x: 24, y: 10 }, HW, HH)
    expectRoute(overlap, { x: 0, y: 0 }, { x: 24, y: 10 })

    const tight = route({ x: 0, y: 0 }, { x: 170, y: 12 }, HW, HH)
    expectRoute(tight, { x: 0, y: 0 }, { x: 170, y: 12 })
    expect(tight[0]?.x).toBe(HW)

    const stacked = route({ x: 8, y: 0 }, { x: 0, y: 70 }, HW, HH)
    expectRoute(stacked, { x: 8, y: 0 }, { x: 0, y: 70 })
  })

  it('keeps reverse direction endpoints on the opposite cards', () => {
    const a = { x: 10, y: 20 }
    const b = { x: 234, y: 136 }
    const forward = route(a, b, HW, HH)
    const reverse = route(b, a, HW, HH)
    expectRoute(forward, a, b)
    expectRoute(reverse, b, a)
    expect(forward[0]).toEqual(reverse[reverse.length - 1])
    expect(forward[forward.length - 1]).toEqual(reverse[0])
  })

  it('covers all quadrants with orthogonal doglegs', () => {
    const origin = { x: 400, y: 300 }
    const deltas = [
      [224, 116],
      [-224, 116],
      [224, -116],
      [-224, -116],
      [448, 116],
      [-448, -232],
    ] as const
    for (const [dx, dy] of deltas) {
      const target = { x: origin.x + dx, y: origin.y + dy }
      const points = route(origin, target, HW, HH)
      expectRoute(points, origin, target)
      expect(points.length).toBeGreaterThanOrEqual(3)
    }
  })

  it('handles degenerate identical, tiny, and touching plates', () => {
    const same = { x: 12, y: -8 }
    const identical = route(same, { x: 12, y: -8 }, HW, HH)
    expectRoute(identical, same, same)

    const tiny = route({ x: 0, y: 0 }, { x: 1e-9, y: -1e-9 }, HW, HH)
    expectRoute(tiny, { x: 0, y: 0 }, { x: 1e-9, y: -1e-9 })

    const touching = route({ x: 0, y: 0 }, { x: 168, y: 0 }, HW, HH)
    expectRoute(touching, { x: 0, y: 0 }, { x: 168, y: 0 })

    const zero = route({ x: 0, y: 0 }, { x: 40, y: 10 }, 0, 0)
    expectRoute(zero, { x: 0, y: 0 }, { x: 40, y: 10 }, 0, 0)
  })

  it('favors aligned grid gaps on multi-step routes', () => {
    const oneByTwo = route({ x: 0, y: 0 }, { x: 224, y: 232 }, HW, HH)
    expectRoute(oneByTwo, { x: 0, y: 0 }, { x: 224, y: 232 })
    expect(crossesAny(oneByTwo, [{ x: 0, y: 116 }, { x: 224, y: 116 }, { x: 0, y: 232 }])).toBe(false)
    const midX = oneByTwo.find((point, index) => index > 0 && Math.abs(point.x - (oneByTwo[0]?.x ?? 0)) > EPS)
    expect(midX?.x).toBeGreaterThan(HW)
    expect(midX?.x).toBeLessThan(224 - HW)

    const twoByOne = route({ x: 0, y: 0 }, { x: 448, y: 116 }, HW, HH)
    expectRoute(twoByOne, { x: 0, y: 0 }, { x: 448, y: 116 })
    expect(crossesAny(twoByOne, [{ x: 224, y: 0 }, { x: 224, y: 116 }, { x: 448, y: 0 }])).toBe(false)

    const zoomed = route({ x: 0, y: 0 }, { x: 112, y: 116 }, 42, 16)
    expectRoute(zoomed, { x: 0, y: 0 }, { x: 112, y: 116 }, 42, 16)
  })
})
