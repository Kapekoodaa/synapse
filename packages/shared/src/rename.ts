import { parseLinks } from './links'
import type { Note } from './model'
import { indexNotes, lookupNote, normalizePath, type NoteIndex } from './noteIndex'

export type RenameEdit = { id: string; path: string; revision: string; body: string }

// Preserve the destination of every previously unique wiki link. This covers
// inbound links, moved notes with relative links and newly shadowed basenames.
// Leave ambiguous text, aliases, anchors and code spans alone.
export function planRename(notes: Note[], id: string, newPath: string): RenameEdit[] {
  const target = notes.find(note => note.id === id)
  if (!target || normalizePath(target.path).toLowerCase() === normalizePath(newPath).toLowerCase()) return []

  const project = notes.filter(note => note.projectId === target.projectId)
  const moved = {...target, path: newPath}
  const before = indexNotes(project)
  const after = indexNotes(project.map(note => note.id === id ? moved : note))
  const edits: RenameEdit[] = []
  for (const note of project) {
    const source = note.id === id ? moved : note
    const parts: string[] = []
    let cursor = 0
    for (const link of parseLinks(note.body)) {
      const hit = lookupNote(before, link.target, note)
      if (!hit || lookupNote(after, link.target, source)?.id === hit.id) continue
      const dest = hit.id === id ? moved : hit
      const replacement = chooseTarget(after, source, dest, link.target)
      if (!replacement) throw new Error('Cannot preserve a wiki link in ' + note.path + '. Choose another name.')
      // Replace just the trimmed target. Keep the original .md suffix and
      // everything after it, including spacing, heading and display text.
      const raw = note.body.slice(link.start + 2, link.end - 2)
      const start = link.start + 2 + raw.length - raw.trimStart().length
      parts.push(note.body.slice(cursor, start), replacement)
      cursor = start + link.target.length
    }
    if (!parts.length) continue
    parts.push(note.body.slice(cursor))
    edits.push({id: note.id, path: source.path, revision: note.revision, body: parts.join('')})
  }
  return edits
}

function chooseTarget(index: NoteIndex, source: Note, dest: Note, written: string) {
  const full = normalizePath(dest.path)
  const base = full.slice(full.lastIndexOf('/') + 1)
  const relative = relativePath(source.path, full)
  const candidates = !written.includes('/') ? [base, full, relative]
    : /^\.{1,2}\//.test(written) ? [relative, full, base] : [full, relative, base]
  return candidates.find(path =>
    path && !/[\[\]#|\r\n]/.test(path) && lookupNote(index, path, source)?.id === dest.id)
}

function relativePath(source: string, dest: string): string {
  const from = source.split('/').slice(0, -1)
  const to = dest.split('/')
  let shared = 0
  while (shared < from.length && shared < to.length - 1 &&
    from[shared].toLowerCase() === to[shared].toLowerCase()) shared++
  return '../'.repeat(from.length - shared) + to.slice(shared).join('/')
}
