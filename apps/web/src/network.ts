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

const GAP = 136
const TURN = 2.399963229728653
const SPIRAL_LIMIT = 100000
const FILE_CAP = 300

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

function cell(p: Point): string {
  return `${Math.floor(p.x / GAP)},${Math.floor(p.y / GAP)}`
}

function originKey(p: Point): string {
  return `${p.x},${p.y}`
}

function free(grid: Map<string, Point[]>, p: Point): boolean {
  const cx = Math.floor(p.x / GAP)
  const cy = Math.floor(p.y / GAP)
  for (let dx = -1; dx <= 1; dx += 1) {
    for (let dy = -1; dy <= 1; dy += 1) {
      const list = grid.get(`${cx + dx},${cy + dy}`)
      if (!list) continue
      for (const q of list) {
        const x = p.x - q.x
        const y = p.y - q.y
        if (x * x + y * y < GAP * GAP) return false
      }
    }
  }
  return true
}

function occupy(grid: Map<string, Point[]>, p: Point): void {
  const k = cell(p)
  const list = grid.get(k)
  if (list) list.push(p)
  else grid.set(k, [p])
}

function spiralPoint(origin: Point, i: number): Point {
  const r = GAP * Math.sqrt(i)
  const a = i * TURN
  return { x: Math.round(origin.x + r * Math.cos(a)), y: Math.round(origin.y + r * Math.sin(a)) }
}

function findSpot(grid: Map<string, Point[]>, origin: Point, start: number): { point: Point; index: number } {
  const spiralEnd = start + SPIRAL_LIMIT
  for (let i = start; i < spiralEnd; i += 1) {
    const point = spiralPoint(origin, i)
    if (free(grid, point)) return { point, index: i }
  }
  const lineEnd = spiralEnd + SPIRAL_LIMIT
  for (let i = spiralEnd; i < lineEnd; i += 1) {
    const point = { x: origin.x + i * GAP, y: origin.y }
    if (free(grid, point)) return { point, index: i }
  }
  return { point: { x: origin.x + lineEnd * GAP, y: origin.y + lineEnd * GAP }, index: lineEnd }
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
  for (const group of groups.values()) {
    const first = group[0]
    if (first === undefined) continue
    let pick = first
    for (const id of group) if (betterHub(id, pick, degree, byId, adj, keyNotes)) pick = id
    add(project.id, pick, 'contains')
    adj.get(project.id)?.push(pick)
    adj.get(pick)?.push(project.id)
  }
  for (const list of adj.values()) list.sort()

  const placed = new Map<string, Point>()
  const grid = new Map<string, Point[]>()
  for (const node of nodes) {
    const saved = positions[node.id]
    if (!saved) continue
    placed.set(node.id, saved)
    occupy(grid, saved)
  }
  if (!placed.has(project.id)) {
    const origin = { x: 0, y: 0 }
    placed.set(project.id, origin)
    occupy(grid, origin)
  }

  const nextIndex = new Map<string, number>()
  // A separate spiral per tiny cluster can rescan the entire dense center of a
  // large vault. Breadth-first ordering on a shared spiral keeps that work bounded.
  const dense = nodes.length > 450
  const center = placed.get(project.id) ?? { x: 0, y: 0 }
  const queue = [project.id]
  const walked = new Set<string>([project.id])
  let head = 0
  while (head < queue.length) {
    const id = queue[head]
    head += 1
    if (id === undefined) continue
    const origin = dense ? center : placed.get(id) ?? center
    const key = originKey(origin)
    for (const next of adj.get(id) ?? []) {
      if (!walked.has(next)) {
        walked.add(next)
        queue.push(next)
      }
      if (placed.has(next)) continue
      const start = nextIndex.get(key) ?? 1
      const spot = findSpot(grid, origin, start)
      nextIndex.set(key, spot.index + 1)
      placed.set(next, spot.point)
      occupy(grid, spot.point)
    }
  }

  const home = placed.get(project.id) ?? { x: 0, y: 0 }
  let cursor = 1
  for (const node of nodes) {
    if (placed.has(node.id)) continue
    const spot = findSpot(grid, home, cursor)
    cursor += 1
    placed.set(node.id, spot.point)
    occupy(grid, spot.point)
  }

  return { nodes: nodes.map((node) => ({ ...node, point: placed.get(node.id) ?? { x: 0, y: 0 } })), edges }
}
