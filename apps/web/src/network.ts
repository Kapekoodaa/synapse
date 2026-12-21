import type { Note, Point, Project, Session } from '../../../packages/shared/src/model'
import { names, providers } from '../../../packages/shared/src/model'
import { parseLinks } from '../../../packages/shared/src/links'

export type Vertex = { id: string; kind: 'project' | 'note' | 'memory' | 'task' | 'session' | 'agent' | 'file'; title: string; point: Point; projectId: string; filePath?: string }
export type Edge = { from: string; to: string; kind: 'wiki' | 'contains' | 'context' | 'agent' | 'source' | 'changed' }

type NoteIndex = {
  byPath: Map<string, Note[]>
  byBase: Map<string, Note[]>
  byLocal: Map<string, Note[]>
}

const CARD_W = 168
const CARD_H = 64
const COL = 224
const ROW = 130
const CLEAR_X = Math.max(224, CARD_W)
const CLEAR_Y = Math.max(116, CARD_H)
const FILE_CAP = 300

type Cell = { c: number; r: number }

function pathKey(path: string): string {
  let p = path.replace(/\\/g, '/').trim()
  while (p.startsWith('./')) p = p.slice(2)
  p = p.replace(/^\/+/, '')
  if (p.toLowerCase().endsWith('.md')) p = p.slice(0, -3)
  return p.toLowerCase()
}

function folderOf(path: string): string {
  const key = pathKey(path)
  const i = key.lastIndexOf('/')
  return i === -1 ? '' : key.slice(0, i)
}

function baseOf(path: string): string {
  const key = pathKey(path)
  const i = key.lastIndexOf('/')
  return i === -1 ? key : key.slice(i + 1)
}

function cleanTarget(target: string): string {
  const pipe = target.indexOf('|')
  const raw = pipe === -1 ? target : target.slice(0, pipe)
  const hash = raw.indexOf('#')
  return pathKey(hash === -1 ? raw : raw.slice(0, hash))
}

function joinPath(folder: string, rel: string): string {
  const out: string[] = []
  for (const part of `${folder}/${rel}`.split('/')) {
    if (!part || part === '.') continue
    if (part === '..') out.pop()
    else out.push(part)
  }
  return out.join('/')
}

function pushNote(map: Map<string, Note[]>, key: string, note: Note): void {
  const list = map.get(key)
  if (list) list.push(note)
  else map.set(key, [note])
}

export function indexNotes(notes: Note[]): NoteIndex {
  const byPath = new Map<string, Note[]>()
  const byBase = new Map<string, Note[]>()
  const byLocal = new Map<string, Note[]>()
  for (const note of notes) {
    const path = pathKey(note.path)
    const folder = folderOf(note.path)
    const base = baseOf(note.path)
    pushNote(byPath, path, note)
    pushNote(byBase, base, note)
    pushNote(byLocal, `${folder}\0${base}`, note)
  }
  return { byPath, byBase, byLocal }
}

function only(matches: Note[] | undefined): Note | undefined {
  if (!matches || matches.length !== 1) return undefined
  return matches[0]
}

export function lookupNote(index: NoteIndex, target: string, from?: Note): Note | undefined {
  const key = cleanTarget(target)
  if (!key) return undefined
  if (key.includes('/')) {
    const direct = index.byPath.get(key) ?? []
    if (direct.length === 1) return direct[0]
    if (direct.length > 1) return undefined
    if (!from) return undefined
    return only(index.byPath.get(joinPath(folderOf(from.path), key)))
  }
  if (from) {
    const local = index.byLocal.get(`${folderOf(from.path)}\0${key}`) ?? []
    if (local.length === 1) return local[0]
    if (local.length > 1) return undefined
  }
  return only(index.byBase.get(key))
}

export function resolveNote(target: string, notes: Note[], from?: Note): Note | undefined {
  return lookupNote(indexNotes(notes), target, from)
}

function cellKey(c: number, r: number): string {
  return `${c},${r}`
}

function bucketKey(p: Point): string {
  return `${Math.floor(p.x / CLEAR_X)},${Math.floor(p.y / CLEAR_Y)}`
}

function collides(a: Point, b: Point): boolean {
  return Math.abs(a.x - b.x) < CLEAR_X && Math.abs(a.y - b.y) < CLEAR_Y
}

function occupy(grid: Map<string, Point[]>, p: Point): void {
  const key = bucketKey(p)
  const list = grid.get(key)
  if (list) list.push(p)
  else grid.set(key, [p])
}

function blocked(grid: Map<string, Point[]>, p: Point): boolean {
  const cx = Math.floor(p.x / CLEAR_X)
  const cy = Math.floor(p.y / CLEAR_Y)
  for (let dx = -1; dx <= 1; dx += 1) {
    for (let dy = -1; dy <= 1; dy += 1) {
      const list = grid.get(`${cx + dx},${cy + dy}`)
      if (!list) continue
      for (const q of list) if (collides(p, q)) return true
    }
  }
  return false
}

function pointAt(origin: Point, c: number, r: number): Point {
  return { x: origin.x + c * COL, y: origin.y + r * ROW }
}

function nearestCell(origin: Point, p: Point): Cell {
  return {
    c: Math.round((p.x - origin.x) / COL),
    r: Math.round((p.y - origin.y) / ROW),
  }
}

function ringCells(c0: number, r0: number, rad: number): Cell[] {
  if (rad === 0) return [{ c: c0, r: r0 }]
  const out: Cell[] = []
  for (let dc = -rad; dc <= rad; dc += 1) out.push({ c: c0 + dc, r: r0 - rad })
  for (let dr = -rad + 1; dr <= rad; dr += 1) out.push({ c: c0 + rad, r: r0 + dr })
  for (let dc = rad - 1; dc >= -rad; dc -= 1) out.push({ c: c0 + dc, r: r0 + rad })
  for (let dr = rad - 1; dr >= -rad + 1; dr -= 1) out.push({ c: c0 - rad, r: r0 + dr })
  return out
}

function cellFree(
  origin: Point,
  cell: Cell,
  taken: Set<string>,
  grid: Map<string, Point[]>,
): boolean {
  if (taken.has(cellKey(cell.c, cell.r))) return false
  return !blocked(grid, pointAt(origin, cell.c, cell.r))
}

function takeCell(
  origin: Point,
  cell: Cell,
  taken: Set<string>,
  grid: Map<string, Point[]>,
): Point {
  const point = pointAt(origin, cell.c, cell.r)
  taken.add(cellKey(cell.c, cell.r))
  occupy(grid, point)
  return point
}

function nextFreeCell(
  origin: Point,
  start: Cell,
  taken: Set<string>,
  grid: Map<string, Point[]>,
  cursor: { rad: number; index: number },
): Cell {
  for (;;) {
    const ring = ringCells(start.c, start.r, cursor.rad)
    while (cursor.index < ring.length) {
      const cell = ring[cursor.index]
      cursor.index += 1
      if (cell && cellFree(origin, cell, taken, grid)) return cell
    }
    cursor.rad += 1
    cursor.index = 0
    if (cursor.rad > 100000) return { c: start.c + cursor.rad, r: start.r + cursor.rad }
  }
}

function clusterOrder(members: string[], hub: string, adj: Map<string, string[]>): string[] {
  const allow = new Set(members)
  const order: string[] = []
  const seen = new Set<string>([hub])
  const queue = [hub]
  let head = 0
  while (head < queue.length) {
    const id = queue[head]
    head += 1
    if (id === undefined) continue
    order.push(id)
    for (const next of adj.get(id) ?? []) {
      if (!allow.has(next) || seen.has(next)) continue
      seen.add(next)
      queue.push(next)
    }
  }
  const rest = members.filter((id) => !seen.has(id)).sort()
  for (const id of rest) order.push(id)
  return order
}

function layoutNodes(
  projectId: string,
  nodes: Vertex[],
  clusters: { hub: string; members: string[] }[],
  adj: Map<string, string[]>,
  positions: Record<string, Point>,
): Map<string, Point> {
  const placed = new Map<string, Point>()
  const grid = new Map<string, Point[]>()
  const taken = new Set<string>()
  for (const node of nodes) {
    const saved = positions[node.id]
    if (!saved) continue
    const point = { x: saved.x, y: saved.y }
    placed.set(node.id, point)
    occupy(grid, point)
  }
  if (!placed.has(projectId)) {
    const originPoint = { x: 0, y: 0 }
    placed.set(projectId, originPoint)
    occupy(grid, originPoint)
  }

  const origin = placed.get(projectId) ?? { x: 0, y: 0 }
  taken.add(cellKey(0, 0))
  for (const node of nodes) {
    const point = placed.get(node.id)
    if (!point) continue
    const cell = nearestCell(origin, point)
    if (pointAt(origin, cell.c, cell.r).x === point.x && pointAt(origin, cell.c, cell.r).y === point.y) {
      taken.add(cellKey(cell.c, cell.r))
    }
  }

  const ordered = clusters.slice().sort((a, b) => (a.hub < b.hub ? -1 : a.hub > b.hub ? 1 : 0))
  const hubWalk = { rad: 0, index: 0 }
  const hubCell = new Map<string, Cell>()

  for (const cluster of ordered) {
    const savedHub = placed.get(cluster.hub)
    if (savedHub) {
      hubCell.set(cluster.hub, nearestCell(origin, savedHub))
      continue
    }
    const cell = nextFreeCell(origin, { c: 0, r: 0 }, taken, grid, hubWalk)
    placed.set(cluster.hub, takeCell(origin, cell, taken, grid))
    hubCell.set(cluster.hub, cell)
  }

  for (const cluster of ordered) {
    const start = hubCell.get(cluster.hub) ?? { c: 0, r: 0 }
    const walk = { rad: 0, index: 0 }
    for (const id of clusterOrder(cluster.members, cluster.hub, adj)) {
      if (placed.has(id)) continue
      const cell = nextFreeCell(origin, start, taken, grid, walk)
      placed.set(id, takeCell(origin, cell, taken, grid))
    }
  }

  for (const node of nodes) {
    if (placed.has(node.id)) continue
    const cell = nextFreeCell(origin, { c: 0, r: 0 }, taken, grid, hubWalk)
    placed.set(node.id, takeCell(origin, cell, taken, grid))
  }

  return placed
}

function findRoot(parent: Map<string, string>, id: string): string {
  let cur = parent.get(id) ?? id
  const trail: string[] = []
  while ((parent.get(cur) ?? cur) !== cur) {
    trail.push(cur)
    cur = parent.get(cur) ?? cur
  }
  for (const node of trail) parent.set(node, cur)
  parent.set(id, cur)
  return cur
}

function kindRank(kind: Vertex['kind'] | undefined): number {
  if (kind === 'note') return 2
  if (kind === 'task' || kind === 'memory') return 1
  return 0
}

function betterHub(
  a: string,
  b: string,
  degree: Map<string, number>,
  byId: Map<string, Vertex>,
  adj: Map<string, string[]>,
  keyNotes: Set<string>,
): boolean {
  const da = degree.get(a) ?? 0
  const db = degree.get(b) ?? 0
  if (da !== db) return da > db
  const ka = kindRank(byId.get(a)?.kind)
  const kb = kindRank(byId.get(b)?.kind)
  if (ka !== kb) return ka > kb
  const la = (adj.get(a) ?? []).some((id) => keyNotes.has(id)) ? 1 : 0
  const lb = (adj.get(b) ?? []).some((id) => keyNotes.has(id)) ? 1 : 0
  if (la !== lb) return la > lb
  return a < b
}

function reservedIds(projectId: string): Set<string> {
  const ids = new Set<string>([projectId])
  for (const provider of providers) ids.add(`${projectId}:${provider}`)
  return ids
}

function changedFilesOf(session: Session): readonly string[] {
  const files = session.changedFiles
  return files ?? []
}

function reportedPath(path: string): string {
  return path
}

function fileVertexId(projectId: string, path: string): string {
  // A bounded ID keeps Unicode paths and slashes out of route parameters.
  let a = 2166136261, b = 5381
  for (let i=0;i<path.length;i++){
    a=Math.imul(a ^ path.charCodeAt(i),16777619)
    b=Math.imul(b,33) ^ path.charCodeAt(i)
  }
  return projectId+':file:'+(a>>>0).toString(36)+'-'+(b>>>0).toString(36)
}

function fileTitle(path: string): string {
  const normalized = path.replace(/\\/g, '/')
  const i = normalized.lastIndexOf('/')
  const base = i === -1 ? normalized : normalized.slice(i + 1)
  return base || path
}

function collectChangedFiles(sessions: Session[], projectId: string, reserved: Set<string>): string[] {
  const paths: string[] = []
  const seen = new Set<string>()
  const seenSessions = new Set<string>()
  collect: for (const session of sessions) {
    if (session.projectId !== projectId) continue
    if (reserved.has(session.id) || seenSessions.has(session.id)) continue
    seenSessions.add(session.id)
    for (const raw of changedFilesOf(session)) {
      const path = reportedPath(raw)
      if (!path || seen.has(path)) continue
      seen.add(path)
      paths.push(path)
      if (paths.length >= FILE_CAP) break collect
    }
  }
  return paths
}

export function network(project: Project, notes: Note[], sessions: Session[], positions: Record<string, Point>): { nodes: Vertex[]; edges: Edge[] } {
  const reserved = reservedIds(project.id)
  const used = new Set<string>([project.id])
  const previewFiles = collectChangedFiles(sessions, project.id, reserved)
  for (const path of previewFiles) reserved.add(fileVertexId(project.id, path))

  const projectNotes: Note[] = []
  const projectSessions: Session[] = []
  for (const note of notes) {
    if (note.projectId !== project.id) continue
    if (reserved.has(note.id) || used.has(note.id)) continue
    used.add(note.id)
    projectNotes.push(note)
  }
  for (const session of sessions) {
    if (session.projectId !== project.id) continue
    if (reserved.has(session.id) || used.has(session.id)) continue
    used.add(session.id)
    projectSessions.push(session)
  }

  const filePaths = previewFiles
  const sessionFiles = new Map(projectSessions.map(s=>[s.id,changedFilesOf(s)]))
  const noteIndex = indexNotes(projectNotes)
  const noteIds = new Set(projectNotes.map((n) => n.id))
  const sessionIds = new Set(projectSessions.map((s) => s.id))
  const fileIds = new Set(filePaths.map((path) => fileVertexId(project.id, path)))
  const nodes: Vertex[] = [{ id: project.id, kind: 'project', title: project.name, point: { x: 0, y: 0 }, projectId: project.id }]
  for (const note of projectNotes) {
    nodes.push({ id: note.id, kind: note.kind, title: note.title, point: { x: 0, y: 0 }, projectId: project.id })
  }
  for (const session of projectSessions) {
    nodes.push({ id: session.id, kind: 'session', title: session.title, point: { x: 0, y: 0 }, projectId: project.id })
  }
  for (const provider of providers) {
    nodes.push({ id: `${project.id}:${provider}`, kind: 'agent', title: names[provider], point: { x: 0, y: 0 }, projectId: project.id })
  }
  for (const path of filePaths) {
    const id = fileVertexId(project.id, path)
    if (used.has(id)) continue
    used.add(id)
    nodes.push({ id, kind: 'file', title: fileTitle(path), point: { x: 0, y: 0 }, projectId: project.id, filePath: path })
  }

  const edges: Edge[] = []
  const seen = new Set<string>()
  const add = (from: string, to: string, kind: Edge['kind']): void => {
    if (from === to) return
    const key = `${kind}\0${from}\0${to}`
    if (seen.has(key)) return
    seen.add(key)
    edges.push({ from, to, kind })
  }

  for (const note of projectNotes) {
    for (const link of parseLinks(note.body)) {
      const hit = lookupNote(noteIndex, link.target, note)
      if (hit) add(note.id, hit.id, 'wiki')
    }
    if (note.source && sessionIds.has(note.source)) add(note.source, note.id, 'source')
  }
  for (const session of projectSessions) {
    for (const id of session.context) if (noteIds.has(id)) add(session.id, id, 'context')
    add(session.id, `${project.id}:${session.provider}`, 'agent')
  }
  for (const session of projectSessions) {
    for (const path of sessionFiles.get(session.id) ?? []) {
      const id = fileVertexId(project.id, path)
      if (fileIds.has(id)) add(session.id, id, 'changed')
    }
  }

  const ids = nodes.filter((n) => n.id !== project.id).map((n) => n.id)
  const parent = new Map(ids.map((id) => [id, id]))
  const degree = new Map<string, number>()
  const adj = new Map<string, string[]>()
  for (const node of nodes) adj.set(node.id, [])
  for (const edge of edges) {
    degree.set(edge.from, (degree.get(edge.from) ?? 0) + 1)
    degree.set(edge.to, (degree.get(edge.to) ?? 0) + 1)
    adj.get(edge.from)?.push(edge.to)
    adj.get(edge.to)?.push(edge.from)
    if (parent.has(edge.from) && parent.has(edge.to)) {
      const a = findRoot(parent, edge.from)
      const b = findRoot(parent, edge.to)
      if (a !== b) parent.set(a, b)
    }
  }

  const groups = new Map<string, string[]>()
  for (const id of ids) {
    const root = findRoot(parent, id)
    const group = groups.get(root)
    if (group) group.push(id)
    else groups.set(root, [id])
  }

  const byId = new Map(nodes.map((n) => [n.id, n]))
  const keyNotes = new Set(projectNotes.filter((n) => n.kind === 'note').map((n) => n.id))
  const clusters: { hub: string; members: string[] }[] = []
  for (const group of groups.values()) {
    const first = group[0]
    if (first === undefined) continue
    let pick = first
    for (const id of group) if (betterHub(id, pick, degree, byId, adj, keyNotes)) pick = id
    add(project.id, pick, 'contains')
    adj.get(project.id)?.push(pick)
    adj.get(pick)?.push(project.id)
    clusters.push({ hub: pick, members: group })
  }
  for (const list of adj.values()) list.sort()

  const placed = layoutNodes(project.id, nodes, clusters, adj, positions)
  return { nodes: nodes.map((node) => ({ ...node, point: placed.get(node.id) ?? { x: 0, y: 0 } })), edges }
}
