import type { Note } from './model'

export type NoteIndex = {
  byPath: Map<string, Note[]>
  byBase: Map<string, Note[]>
  byLocal: Map<string, Note[]>
}

export function normalizePath(path: string): string {
  let p = path.replace(/\\/g, '/').trim()
  while (p.startsWith('./')) p = p.slice(2)
  p = p.replace(/^\/+/, '')
  if (p.toLowerCase().endsWith('.md')) p = p.slice(0, -3)
  return p
}

function pathKey(path: string): string {
  return normalizePath(path).toLowerCase()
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
