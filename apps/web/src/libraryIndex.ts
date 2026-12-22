import type {Kind, Note} from '../../../packages/shared/src/model'

export type LibrarySort = 'recent' | 'name'
export type TaskFilter = 'all' | 'open' | 'done'

export type IndexedNote = {
  note: Note
  title: string
  path: string
  body: string
  folder: string
}

export type LibraryHit = {
  note: Note
  excerpt: string
}

export type FolderNode = {
  path: string
  name: string
  depth: number
  hasChildren: boolean
}

export type VisibleWindow = {
  start: number
  end: number
  padTop: number
  padBottom: number
}

export const LIBRARY_ROW = 58
export const LIBRARY_VIRTUALIZE_AFTER = 64
export const LIBRARY_EXCERPT = 148

export function kindLabel(kind: Kind): string {
  return kind === 'task' ? 'Tasks' : kind === 'memory' ? 'Memory' : 'Notes'
}

export function newLabel(kind: Kind): string {
  return kind === 'task' ? 'New task' : kind === 'memory' ? 'New memory' : 'New note'
}

export function emptyLibraryLabel(kind: Kind): string {
  return kind === 'task' ? 'No tasks yet' : kind === 'memory' ? 'No memory yet' : 'No notes yet'
}

export function allScopeLabel(kind: Kind): string {
  return kind === 'task' ? 'All tasks' : kind === 'memory' ? 'All memory' : 'All notes'
}

export function normalizeNotePath(path: string): string {
  return path.replace(/\\/g, '/').replace(/^\/+/, '')
}

export function noteFolder(path: string): string {
  const normalized = normalizeNotePath(path)
  const slash = normalized.lastIndexOf('/')
  return slash === -1 ? '' : normalized.slice(0, slash)
}

export function folderName(path: string): string {
  const slash = path.lastIndexOf('/')
  return slash === -1 ? path : path.slice(slash + 1)
}

export function parentFolder(path: string): string {
  const slash = path.lastIndexOf('/')
  return slash === -1 ? '' : path.slice(0, slash)
}

export function folderAncestors(folder: string): string[] {
  if (!folder) return []
  const parts = folder.split('/').filter(Boolean)
  const out: string[] = []
  for (let i = 1; i <= parts.length; i += 1) out.push(parts.slice(0, i).join('/'))
  return out
}

export function inFolderScope(path: string, folder: string): boolean {
  if (!folder) return true
  const dir = noteFolder(path)
  return dir === folder || dir.startsWith(folder + '/')
}

export function collectFolders(notes: readonly Note[]): string[] {
  const set = new Set<string>()
  for (const note of notes) {
    let folder = noteFolder(note.path)
    while (folder) {
      set.add(folder)
      folder = parentFolder(folder)
    }
  }
  return [...set].sort((a, b) => a.localeCompare(b, undefined, {sensitivity: 'base'}))
}

export function childFolders(folders: readonly string[], parent: string): string[] {
  return folders.filter(folder => parentFolder(folder) === parent)
}

export function flattenFolders(folders: readonly string[], expanded: ReadonlySet<string>): FolderNode[] {
  const children = new Map<string, string[]>()
  for (const folder of folders) {
    const parent = parentFolder(folder)
    const list = children.get(parent)
    if (list) list.push(folder)
    else children.set(parent, [folder])
  }
  for (const list of children.values()) {
    list.sort((a, b) => folderName(a).localeCompare(folderName(b), undefined, {sensitivity: 'base'}))
  }

  const out: FolderNode[] = []
  const walk = (parent: string, depth: number): void => {
    for (const path of children.get(parent) ?? []) {
      const kids = children.get(path) ?? []
      out.push({path, name: folderName(path), depth, hasChildren: kids.length > 0})
      if (kids.length > 0 && expanded.has(path)) walk(path, depth + 1)
    }
  }
  walk('', 0)
  return out
}

export function indexLibrary(notes: readonly Note[], kind: Kind): IndexedNote[] {
  const out: IndexedNote[] = []
  for (const note of notes) {
    if (note.kind !== kind) continue
    const path = normalizeNotePath(note.path)
    out.push({
      note,
      title: note.title.toLowerCase(),
      path: path.toLowerCase(),
      body: note.body.toLowerCase(),
      folder: noteFolder(path),
    })
  }
  return out
}

export function plainBody(body: string): string {
  return body
    .replace(/\r\n/g, '\n')
    .replace(/```[\s\S]*?```|~~~[\s\S]*?~~~/g, ' ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/\[\[([^\]|#]+)(?:#[^\]|]+)?(?:\|[^\]]+)?\]\]/g, '$1')
    .replace(/[*_~]+/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

function clipExcerpt(text: string, start: number, end: number): string {
  const slice = text.slice(start, end).trim()
  if (!slice) return ''
  return `${start > 0 ? '…' : ''}${slice}${end < text.length ? '…' : ''}`
}

// Only called for rows in the current window. Don't parse entire files to draw one line.
export function libraryPreview(note: Pick<Note, 'body' | 'title'>): string {
  let start = note.body.slice(0, 1024).trimStart()
  const heading = /^#{1,6}[ \t]+([^\r\n]+)/.exec(start)
  if (heading && heading[1].trim().toLowerCase() === note.title.trim().toLowerCase()) {
    start = start.slice(heading[0].length).trimStart()
  }
  const text = plainBody(start.replace(/^[-*+]\s+(?:\[[ xX]\]\s+)?/, ''))
  return clipExcerpt(text, 0, LIBRARY_EXCERPT)
}

export function localizedExcerpt(body: string, query: string, width = LIBRARY_EXCERPT): string {
  const text = plainBody(body)
  if (!text) return ''
  const q = query.trim()
  if (!q) return ''
  const lower = text.toLowerCase()
  const needle = q.toLowerCase()
  const at = lower.indexOf(needle)
  if (at < 0) {
    return clipExcerpt(text, 0, Math.min(text.length, width))
  }
  const pad = Math.max(24, Math.floor((width - needle.length) / 2))
  let start = Math.max(0, at - pad)
  let end = Math.min(text.length, at + needle.length + pad)
  if (end - start < width) {
    end = Math.min(text.length, start + width)
    start = Math.max(0, end - width)
  }
  return clipExcerpt(text, start, end)
}

export function matchesIndexed(entry: IndexedNote, query: string): boolean {
  const q = query.trim().toLowerCase()
  if (!q) return true
  return entry.title.includes(q) || entry.path.includes(q) || entry.body.includes(q)
}

export function matchesTaskFilter(note: Note, filter: TaskFilter): boolean {
  if (note.kind !== 'task' || filter === 'all') return true
  const done = !!note.done
  return filter === 'done' ? done : !done
}

export function compareNotes(a: Note, b: Note, sort: LibrarySort): number {
  if (sort === 'recent' && b.updated !== a.updated) return b.updated - a.updated
  const byTitle = a.title.localeCompare(b.title, undefined, {sensitivity: 'base'})
  if (byTitle !== 0) return byTitle
  return normalizeNotePath(a.path).localeCompare(normalizeNotePath(b.path), undefined, {sensitivity: 'base'})
}

export function filterLibrary(
  indexed: readonly IndexedNote[],
  opts: {folder: string; query: string; taskFilter: TaskFilter; sort: LibrarySort},
): LibraryHit[] {
  const query = opts.query.trim()
  const hits: LibraryHit[] = []
  for (const entry of indexed) {
    if (!matchesTaskFilter(entry.note, opts.taskFilter)) continue
    if (!inFolderScope(entry.note.path, opts.folder)) continue
    if (!matchesIndexed(entry, query)) continue
    hits.push({
      note: entry.note,
      excerpt: query ? localizedExcerpt(entry.note.body, query) : '',
    })
  }
  hits.sort((a, b) => compareNotes(a.note, b.note, opts.sort))
  return hits
}

export function shouldVirtualize(count: number, threshold = LIBRARY_VIRTUALIZE_AFTER): boolean {
  return count > threshold
}

export function visibleWindow(
  total: number,
  scrollTop: number,
  viewHeight: number,
  rowHeight = LIBRARY_ROW,
  overscan = 8,
): VisibleWindow {
  if (total <= 0 || rowHeight <= 0) return {start: 0, end: 0, padTop: 0, padBottom: 0}
  const height = viewHeight > 0 ? viewHeight : rowHeight * 12
  const start = Math.max(0, Math.floor(Math.max(0, scrollTop) / rowHeight) - overscan)
  const span = Math.ceil(height / rowHeight) + overscan * 2
  const end = Math.min(total, start + Math.max(span, 1))
  return {
    start,
    end,
    padTop: start * rowHeight,
    padBottom: Math.max(0, total - end) * rowHeight,
  }
}

export function clampIndex(index: number, total: number): number {
  if (total <= 0) return 0
  if (index < 0) return 0
  if (index >= total) return total - 1
  return index
}
