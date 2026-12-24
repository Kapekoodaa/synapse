import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import type { Edge, Vertex } from '../apps/web/src/network'
import {
  boxesOverlap,
  clipToWidth,
  connectionPage,
  gridConnector,
  layoutOrbit,
  isCompactGraph,
  layoutLocalGraph,
  localCardSize,
  localNeighborhood,
  nodesForKinds,
  type KindFlags,
} from '../apps/web/src/graphView'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')

const allKinds: KindFlags = {
  project: true,
  note: true,
  task: true,
  memory: true,
  session: true,
  agent: true,
  file: true,
}

function vertex(id: string, kind: Vertex['kind'], title = id): Vertex {
  return { id, kind, title, point: { x: 0, y: 0 }, projectId: 'p1' }
}

describe('graph kind filters', () => {
  it('hides unchecked kinds even when that node is selected', () => {
    const nodes = [vertex('p1', 'project', 'Atlas'), vertex('n1', 'note', 'Git parser'), vertex('t1', 'task', 'Test renames')]
    const visible = nodesForKinds(nodes, { ...allKinds, note: false })
    expect(visible.map((node) => node.id)).toEqual(['p1', 't1'])
    expect(visible.some((node) => node.id === 'n1')).toBe(false)
  })
})

describe('focused project connections', () => {
  it('keeps the hub and pages every neighbor once, without changing saved points', () => {
    const nodes = [vertex('s','session'),...Array.from({length:14},(_,i)=>vertex('file'+i,'file'))]
    const before = structuredClone(nodes)
    const shown = [0,1,2].map(n=>connectionPage(nodes,'s',n))
    expect(shown.map(p=>p.nodes.length)).toEqual([7,7,3])
    expect(shown.every(p=>p.nodes[0].id==='s' && p.pages===3)).toBe(true)
    const ids = shown.flatMap(p=>p.nodes.slice(1).map(n=>n.id))
    expect(new Set(ids)).toEqual(new Set(nodes.slice(1).map(n=>n.id)))
    expect(connectionPage(nodes,'s',10).index).toBe(2)
    expect(connectionPage(nodes,'s',-2).index).toBe(0)
    expect(nodes).toEqual(before)
  })

  it('centers large and small neighborhoods between the map controls',()=>{
    for (const [w,h] of [[561,421],[612,510],[736,620],[948,856],[1400,920]]) {
      for (let count=0;count<=6;count++) {
        const nodes = [vertex('s','session'),...Array.from({length:count},(_,i)=>vertex('n'+i,'note'))]
        const layout = layoutOrbit(nodes,'s',{w,h})
        expect(layout.orbit?.curves).toHaveLength(count)
        expect(layout.points.get('s')).toEqual({x:0,y:0})
        const boxes = nodes.map(n=>({...layout.points.get(n.id)!,...localCardSize(layout,n.id,'s')}))
        for (const [i,box] of boxes.entries()) {
          expect(Math.abs(box.x) + box.w/2).toBeLessThan(w/2-8)
          expect(Math.abs(box.y) + box.h/2).toBeLessThan(h/2-54)
          for (const other of boxes.slice(0,i)) expect(boxesOverlap(box,other)).toBe(false)
        }
      }
    }
  })
})

describe('compact local graph', () => {
  it.each([310, 550])('keeps focus connections outside card interiors at width %i', (w) => {
    const nodes = [vertex('p', 'project', 'Atlas'), ...Array.from({length:7}, (_,i)=>vertex(String(i),'note',String(i)))]
    const grid = layoutLocalGraph(nodes, 'p', {w,h:720})
    for (const [id, point] of grid.points) {
      if (id === 'p') continue
      const path = gridConnector({x:0,y:0}, point, grid, 1)
      for (const [key, center] of grid.points) {
        const size = localCardSize(grid, key, 'p')
        path.slice(1).forEach((end,i)=>{
          const start = path[i]!
          const outsideX = Math.min(start.x,end.x)>=center.x+size.w/2 || Math.max(start.x,end.x)<=center.x-size.w/2
          const outsideY = Math.min(start.y,end.y)>=center.y+size.h/2 || Math.max(start.y,end.y)<=center.y-size.h/2
          expect(outsideX || outsideY).toBe(true)
        })
      }
    }
  })
  it('treats widths up to 560 CSS px as compact', () => {
    expect(isCompactGraph(390)).toBe(true)
    expect(isCompactGraph(560)).toBe(true)
    expect(isCompactGraph(561)).toBe(false)
    expect(isCompactGraph(1280)).toBe(false)
  })

  it('keeps the selected node and its directly related neighbors', () => {
    const nodes = [
      vertex('p1', 'project', 'Atlas'),
      vertex('n1', 'note', 'Git parser'),
      vertex('n2', 'note', 'Change list'),
      vertex('n3', 'note', 'Unrelated'),
    ]
    const edges: Edge[] = [
      { from: 'p1', to: 'n1', kind: 'contains' },
      { from: 'n1', to: 'n2', kind: 'wiki' },
    ]
    expect(localNeighborhood(nodes, edges, 'n1').map((node) => node.id).sort()).toEqual(['n1', 'n2', 'p1'])
  })

  it('lays related cards without overlap and keeps the selected name card wide', () => {
    const nodes = [
      vertex('n1', 'note', 'Git parser'),
      vertex('p1', 'project', 'Atlas'),
      vertex('n2', 'note', 'Change list'),
      vertex('t1', 'task', 'Test renames'),
    ]
    const size = { w: 390, h: 720 }
    const layout = layoutLocalGraph(nodes, 'n1', size)
    expect(layout.selectedW).toBeGreaterThanOrEqual(280)
    expect(layout.points.get('n1')).toEqual({ x: 0, y: 0 })
    const boxes = nodes.map((node) => {
      const point = layout.points.get(node.id)
      const card = localCardSize(layout, node.id, 'n1')
      if (!point) throw new Error(`missing ${node.id}`)
      return { id: node.id, x: point.x, y: point.y, w: card.w, h: card.h }
    })
    for (let i = 0; i < boxes.length; i += 1) {
      for (let j = i + 1; j < boxes.length; j += 1) {
        const a = boxes[i]
        const b = boxes[j]
        if (!a || !b) continue
        expect(boxesOverlap(a, b), `${a.id} overlaps ${b.id}`).toBe(false)
      }
    }
  })
})

describe('dense titles and palette', () => {
  it('keeps short titles and truncates long titles to the available width', () => {
    const measure = (text: string): number => text.length * 7
    expect(clipToWidth('Atlas', 80, measure)).toBe('Atlas')
    const clipped = clipToWidth('Playwright-Long-Label-Shoreline-interview-notes', 80, measure)
    expect(clipped.endsWith('…')).toBe(true)
    expect(measure(clipped)).toBeLessThanOrEqual(80)
    expect(clipped.length).toBeLessThan('Playwright-Long-Label-Shoreline-interview-notes'.length)
  })

  it('removes the legacy dense orange palette', () => {
    const dense = readFileSync(join(root, 'apps/web/src/dense.ts'), 'utf8')
    expect(dense).not.toMatch(/#e85d04/i)
    expect(dense).not.toMatch(/ORANGE/)
    expect(dense).toContain('#c2ef85')
  })
})
