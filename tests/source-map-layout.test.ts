import {describe, expect, it} from 'vitest'
import {
  SOURCE_MAP_ORBIT_MIN_HEIGHT,
  SOURCE_MAP_ORBIT_MIN_WIDTH,
  boxInside,
  boxesOverlap,
  layoutSourceMap,
  type MapBox,
} from '../apps/web/src/sourceMapLayout'

function overlapsAny(hub: MapBox, nodes: MapBox[]): boolean {
  if (nodes.some((node) => boxesOverlap(hub, node))) return true
  for (let i = 0; i < nodes.length; i++) {
    for (let j = i + 1; j < nodes.length; j++) {
      if (boxesOverlap(nodes[i]!, nodes[j]!)) return true
    }
  }
  return false
}

function curveEnds(path: string): {start: {x: number; y: number}; end: {x: number; y: number}} {
  const nums = [...path.matchAll(/-?\d+(?:\.\d+)?/g)].map((match) => Number(match[0]))
  if (nums.length < 4) throw new Error(path)
  return {
    start: {x: nums[0]!, y: nums[1]!},
    end: {x: nums[nums.length - 2]!, y: nums[nums.length - 1]!},
  }
}

function onEdge(box: MapBox, point: {x: number; y: number}): boolean {
  const onVertical = (Math.abs(point.x - box.x) < 0.6 || Math.abs(point.x - (box.x + box.w)) < 0.6)
    && point.y >= box.y - 0.6 && point.y <= box.y + box.h + 0.6
  const onHorizontal = (Math.abs(point.y - box.y) < 0.6 || Math.abs(point.y - (box.y + box.h)) < 0.6)
    && point.x >= box.x - 0.6 && point.x <= box.x + box.w + 0.6
  return onVertical || onHorizontal
}

describe('layoutSourceMap', () => {
  it('centers a lone hub when there are no links', () => {
    const layout = layoutSourceMap(640, 400, 0)
    expect(layout.mode).toBe('solo')
    expect(layout.nodes).toEqual([])
    expect(layout.curves).toEqual([])
    expect(layout.hub.x + layout.hub.w / 2).toBeCloseTo(320, 0)
    expect(layout.hub.y + layout.hub.h / 2).toBeCloseTo(200, 0)
  })

  it('uses a readable orbit at the project-files map sizes', () => {
    for (const [width, height] of [[640, 420], [600, 380], [560, 340]] as const) {
      const layout = layoutSourceMap(width, height, 6)
      expect(layout.mode).toBe('orbit')
      expect(layout.nodes).toHaveLength(6)
      expect(layout.curves).toHaveLength(6)
      expect(overlapsAny(layout.hub, layout.nodes)).toBe(false)
      expect(boxInside(layout.hub, width, height, 8)).toBe(true)
      for (const node of layout.nodes) expect(boxInside(node, width, height, 8)).toBe(true)
      layout.curves.forEach((curve, i) => {
        const ends = curveEnds(curve)
        expect(onEdge(layout.hub, ends.start)).toBe(true)
        expect(onEdge(layout.nodes[i]!, ends.end)).toBe(true)
      })
    }
  })

  it('falls back to a connected vertical stack on small panes', () => {
    for (const [width, height] of [[480, 400], [420, 360], [320, 300], [640, 220]] as const) {
      const layout = layoutSourceMap(width, height, 6)
      expect(layout.mode).toBe('stack')
      expect(layout.height).toBeGreaterThanOrEqual(height)
      expect(overlapsAny(layout.hub, layout.nodes)).toBe(false)
      expect(layout.nodes[0]!.y).toBeGreaterThan(layout.hub.y + layout.hub.h)
      expect(layout.hub.x).toBe(layout.nodes[0]!.x)
      layout.curves.forEach((curve, i) => {
        const ends = curveEnds(curve)
        expect(onEdge(layout.hub, ends.start)).toBe(true)
        expect(onEdge(layout.nodes[i]!, ends.end)).toBe(true)
        expect(ends.end.x).toBeCloseTo(layout.nodes[i]!.x, 0)
      })
    }
  })

  it('keeps one to five neighbors separated in orbit', () => {
    for (let count = 1; count <= 5; count++) {
      const layout = layoutSourceMap(SOURCE_MAP_ORBIT_MIN_WIDTH + 40, SOURCE_MAP_ORBIT_MIN_HEIGHT + 80, count)
      expect(layout.mode).toBe('orbit')
      expect(layout.nodes).toHaveLength(count)
      expect(overlapsAny(layout.hub, layout.nodes)).toBe(false)
    }
  })

  it('grows the stacked stage so six cards can scroll', () => {
    const layout = layoutSourceMap(480, 280, 6)
    expect(layout.mode).toBe('stack')
    expect(layout.height).toBeGreaterThan(280)
    expect(layout.nodes.at(-1)!.y + layout.nodes.at(-1)!.h).toBeLessThanOrEqual(layout.height)
  })
})
