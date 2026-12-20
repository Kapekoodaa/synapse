import { network } from '../apps/web/src/network'
import type { Note, Point, Project } from '../packages/shared/src/model'

const project: Project = { id: 'p', name: 'Bench', root: '/', vault: '/', description: '', remote: '', remotePath: '' }
const sizes = [100, 1000, 10000] as const

function note(id: string, body: string): Note {
  return { id, projectId: 'p', title: id, path: `${id}.md`, kind: 'note', body, revision: '1', updated: 0 }
}

function star(n: number): Note[] {
  const notes = [note('hub', '')]
  for (let i = 1; i < n; i += 1) notes.push(note(`leaf${i}`, '[[hub]]'))
  return notes
}

function hierarchy(n: number): Note[] {
  const notes: Note[] = []
  for (let i = 0; i < n; i += 1) {
    const parent = `n${Math.floor(i / 7) * 7}`
    const id = `n${i}`
    notes.push(note(id, i % 7 === 0 ? (i === 0 ? '' : '[[n0]]') : `[[${parent}]]`))
  }
  return notes
}

function assert(ok: boolean, msg: string): void {
  if (!ok) throw new Error(msg)
}

function degree(edges: { from: string; to: string }[], id: string): number {
  let d = 0
  for (const e of edges) if (e.from === id || e.to === id) d += 1
  return d
}

function check(shape: 'star' | 'hierarchy', notes: Note[], pin: Record<string, Point>): void {
  const n = notes.length
  const hub = shape === 'star' ? 'hub' : 'n0'
  const groups = shape === 'star' ? 1 : Math.ceil(n / 7)
  const wiki = shape === 'star' ? n - 1 : n - 1
  const hubWiki = shape === 'star' ? n - 1 : Math.min(6, n - 1) + Math.max(0, groups - 1)
  const a = network(project, notes, [], pin)
  const b = network(project, notes, [], pin)
  assert(a.nodes.length === n + 4, `${shape} node count`)
  assert(a.edges.filter((e) => e.kind === 'wiki').length === wiki, `${shape} wiki count`)
  assert(a.edges.filter((e) => e.kind === 'contains').length === 4, `${shape} contains count`)
  assert(a.edges.some((e) => e.kind === 'contains' && e.from === 'p' && e.to === hub), `${shape} hub`)
  assert(degree(a.edges, hub) === hubWiki + 1, `${shape} hub degree`)
  const ids = new Set<string>()
  const spots = new Set<string>()
  for (const node of a.nodes) {
    assert(Number.isFinite(node.point.x) && Number.isFinite(node.point.y), `${shape} finite`)
    ids.add(node.id)
    spots.add(`${node.point.x},${node.point.y}`)
    const saved = pin[node.id]
    if (saved) assert(node.point.x === saved.x && node.point.y === saved.y, `${shape} pin ${node.id}`)
  }
  assert(ids.size === a.nodes.length, `${shape} unique ids`)
  assert(spots.size === a.nodes.length, `${shape} unique points`)
  for (const src of notes) {
    if (!src.body) continue
    const target = src.body.slice(2, -2)
    assert(a.edges.some((e) => e.kind === 'wiki' && e.from === src.id && e.to === target), `${shape} edge ${src.id}`)
  }
  assert(JSON.stringify(a) === JSON.stringify(b), `${shape} stable`)
}

function bench(shape: 'star' | 'hierarchy', n: number): void {
  const notes = shape === 'star' ? star(n) : hierarchy(n)
  const pinId = shape === 'star' ? 'hub' : 'n0'
  check(shape, notes, { [pinId]: { x: 24, y: 48 } })
  const t0 = performance.now()
  network(project, notes, [], {})
  const first = Math.round(performance.now() - t0)
  const samples: number[] = []
  for (let i = 0; i < 4; i += 1) {
    const t = performance.now()
    network(project, notes, [], {})
    samples.push(performance.now() - t)
  }
  samples.sort((a, b) => a - b)
  const median = Math.round(((samples[1] ?? 0) + (samples[2] ?? 0)) / 2)
  console.log(`${shape} ${n} first=${first}ms median=${median}ms`)
}

for (const n of sizes) {
  bench('star', n)
  bench('hierarchy', n)
}
