export type MapBox = {x: number; y: number; w: number; h: number}

export type MapMode = 'solo' | 'orbit' | 'stack'

export type SourceMapLayout = {
  mode: MapMode
  width: number
  height: number
  hub: MapBox
  nodes: MapBox[]
  curves: string[]
}

export const SOURCE_MAP_ORBIT_MIN_WIDTH = 540
export const SOURCE_MAP_ORBIT_MIN_HEIGHT = 248
export const SOURCE_MAP_TALL_ORBIT_HEIGHT = 352

const PAD = 14
const CARD_H = 58
const HUB_H = 64
const STACK_GAP = 16
const STACK_GUTTER = 22
const CURVE_GAP = 26

type Side = 'left' | 'right' | 'top' | 'bottom'

export function boxesOverlap(a: MapBox, b: MapBox, gap = 0): boolean {
  return a.x < b.x + b.w + gap && a.x + a.w + gap > b.x && a.y < b.y + b.h + gap && a.y + a.h + gap > b.y
}

export function boxInside(box: MapBox, width: number, height: number, pad = 0): boolean {
  return box.x >= pad - 0.5 && box.y >= pad - 0.5 && box.x + box.w <= width - pad + 0.5 && box.y + box.h <= height - pad + 0.5
}

export function layoutSourceMap(width: number, height: number, count: number): SourceMapLayout {
  const w = Math.max(0, Math.floor(width))
  const h = Math.max(0, Math.round(height))
  const n = Math.max(0, Math.min(6, Math.floor(count)))
  if (n === 0) return soloLayout(w, h)
  if (w >= SOURCE_MAP_ORBIT_MIN_WIDTH && h >= SOURCE_MAP_ORBIT_MIN_HEIGHT) {
    const orbit = orbitLayout(w, h, n)
    if (orbit) return orbit
  }
  return stackLayout(w, h, n)
}

function soloLayout(width: number, height: number): SourceMapLayout {
  const hub = sizedHub(width)
  return {
    mode: 'solo',
    width,
    height: Math.max(height, hub.h + PAD * 2),
    hub: {
      ...hub,
      x: round((width - hub.w) / 2),
      y: round((Math.max(height, hub.h + PAD * 2) - hub.h) / 2),
    },
    nodes: [],
    curves: [],
  }
}

function stackLayout(width: number, height: number, count: number): SourceMapLayout {
  const gutter = Math.min(STACK_GUTTER, Math.max(16, width * 0.06))
  const cardW = Math.max(148, width - PAD * 2 - gutter)
  const cardX = round(PAD + gutter)
  const hubBox: MapBox = {
    x: cardX,
    y: PAD,
    w: cardW,
    h: HUB_H,
  }
  const stageH = Math.max(height, PAD * 2 + hubBox.h + STACK_GAP + count * CARD_H + Math.max(0, count - 1) * STACK_GAP)
  const nodes: MapBox[] = []
  for (let i = 0; i < count; i++) {
    nodes.push({
      x: cardX,
      y: round(PAD + hubBox.h + STACK_GAP + i * (CARD_H + STACK_GAP)),
      w: cardW,
      h: CARD_H,
    })
  }
  return {
    mode: 'stack',
    width,
    height: stageH,
    hub: hubBox,
    nodes,
    curves: nodes.map((node) => stackCurve(hubBox, node, width)),
  }
}

function orbitLayout(width: number, height: number, count: number): SourceMapLayout | null {
  const tall = height >= SOURCE_MAP_TALL_ORBIT_HEIGHT && count >= 3
  const sides = orbitSides(count, tall)
  const leftCount = sides.filter((side) => side === 'left').length
  const rightCount = sides.filter((side) => side === 'right').length
  const cardW = orbitCardWidth(width)
  const hub = sizedHub(width)
  const leftX = PAD
  const rightX = width - PAD - cardW
  const hubX = round((width - hub.w) / 2)
  if (leftCount && leftX + cardW + CURVE_GAP > hubX) return null
  if (rightCount && hubX + hub.w + CURVE_GAP > rightX) return null
  if (cardW < 124 || hub.w < 132) return null

  // Use the available height for the curved links. Each side is centered on
  // its own, so a single neighbor never floats above or below the hub.
  const insetY = Math.max(PAD, Math.round(height * .06))
  const centerY = height / 2
  const sideSpan = Math.min(280, (height - 2*insetY - CARD_H) * (tall ? .62 : 1))
  const columnY = (index: number, rows: number) => round(centerY - CARD_H/2
    + (rows <= 1 ? 0 : (index / (rows - 1) - .5) * sideSpan))
  const hubBox: MapBox = {
    x: hubX,
    y: round(centerY - hub.h / 2),
    w: hub.w,
    h: hub.h,
  }

  const nodes: MapBox[] = Array.from({length: count}, () => ({x: 0, y: 0, w: cardW, h: CARD_H}))
  let leftI = 0
  let rightI = 0
  for (let i = 0; i < count; i++) {
    const side = sides[i]
    if (side === 'left') {
      nodes[i] = {x: leftX, y: columnY(leftI, leftCount), w: cardW, h: CARD_H}
      leftI += 1
    } else if (side === 'right') {
      nodes[i] = {x: rightX, y: columnY(rightI, rightCount), w: cardW, h: CARD_H}
      rightI += 1
    } else if (side === 'top') {
      nodes[i] = {x: round((width - cardW) / 2), y: insetY, w: cardW, h: CARD_H}
    } else {
      nodes[i] = {x: round((width - cardW) / 2), y: height - insetY - CARD_H, w: cardW, h: CARD_H}
    }
  }

  if (nodes.some((node) => boxesOverlap(node, hubBox, 8))) return null
  for (let i = 0; i < nodes.length; i++) {
    for (let j = i + 1; j < nodes.length; j++) {
      if (boxesOverlap(nodes[i]!, nodes[j]!, 6)) return null
    }
    if (!boxInside(nodes[i]!, width, height, PAD - 1)) return null
  }
  if (!boxInside(hubBox, width, height, PAD - 1)) return null

  return {
    mode: 'orbit',
    width,
    height,
    hub: hubBox,
    nodes,
    curves: nodes.map((node, i) => orbitCurve(hubBox, node, sides[i]!, i)),
  }
}

function orbitSides(count: number, tall: boolean): Side[] {
  if (count === 1) return ['right']
  if (count === 2) return ['left', 'right']
  if (!tall) {
    const sides: Side[] = []
    const left = Math.floor(count / 2)
    for (let i = 0; i < left; i++) sides.push('left')
    for (let i = 0; i < count - left; i++) sides.push('right')
    return sides
  }
  if (count === 3) return ['left', 'top', 'right']
  if (count === 4) return ['left', 'right', 'top', 'bottom']
  if (count === 5) return ['left', 'left', 'top', 'right', 'right']
  return ['left', 'left', 'top', 'right', 'right', 'bottom']
}

function orbitCardWidth(width: number): number {
  const hub = sizedHub(width).w
  const room = width - PAD * 2 - hub - CURVE_GAP * 2
  return Math.floor(Math.max(124, Math.min(176, room / 2)))
}

function sizedHub(width: number): {w: number; h: number} {
  return {w: round(Math.max(132, Math.min(176, width * 0.28))), h: HUB_H}
}

function orbitCurve(hub: MapBox, node: MapBox, side: Side, index: number): string {
  const start = hubAnchor(hub, node, side)
  const end = nodeAnchor(node, side)
  const bend = (index % 2 === 0 ? 1 : -1) * 10
  if (side === 'left' || side === 'right') {
    const midX = (start.x + end.x) / 2
    return cubic(start, {x: midX, y: start.y + bend * 0.15}, {x: midX, y: end.y - bend * 0.15}, end)
  }
  const midY = (start.y + end.y) / 2
  return cubic(start, {x: start.x + bend, y: midY}, {x: end.x - bend, y: midY}, end)
}

function stackCurve(hub: MapBox, node: MapBox, width: number): string {
  const spineX = Math.max(6, Math.min(hub.x - 12, width * 0.04 + 8))
  const start = {x: hub.x + 18, y: hub.y + hub.h}
  const end = {x: node.x, y: node.y + node.h / 2}
  const joinY = Math.min(end.y, start.y + 14)
  return `M ${round(start.x)} ${round(start.y)} C ${round(start.x)} ${round(start.y + 10)}, ${round(spineX)} ${round(joinY)}, ${round(spineX)} ${round(end.y)} L ${round(end.x)} ${round(end.y)}`
}

function hubAnchor(hub: MapBox, node: MapBox, side: Side): {x: number; y: number} {
  if (side === 'left') return {x: hub.x, y: clamp(node.y + node.h / 2, hub.y + 10, hub.y + hub.h - 10)}
  if (side === 'right') return {x: hub.x + hub.w, y: clamp(node.y + node.h / 2, hub.y + 10, hub.y + hub.h - 10)}
  if (side === 'top') return {x: hub.x + hub.w / 2, y: hub.y}
  return {x: hub.x + hub.w / 2, y: hub.y + hub.h}
}

function nodeAnchor(node: MapBox, side: Side): {x: number; y: number} {
  if (side === 'left') return {x: node.x + node.w, y: node.y + node.h / 2}
  if (side === 'right') return {x: node.x, y: node.y + node.h / 2}
  if (side === 'top') return {x: node.x + node.w / 2, y: node.y + node.h}
  return {x: node.x + node.w / 2, y: node.y}
}

function cubic(
  start: {x: number; y: number},
  c1: {x: number; y: number},
  c2: {x: number; y: number},
  end: {x: number; y: number},
): string {
  return `M ${round(start.x)} ${round(start.y)} C ${round(c1.x)} ${round(c1.y)}, ${round(c2.x)} ${round(c2.y)}, ${round(end.x)} ${round(end.y)}`
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

function round(value: number): number {
  return Math.round(value * 2) / 2
}
