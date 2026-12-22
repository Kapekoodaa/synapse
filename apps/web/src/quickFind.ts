import type { Note } from '../../../packages/shared/src/model'
import type { Vertex } from './network'
import { labels } from './icons'

export type Hit = { id: string; title: string; kind: string; hint: string }

const CAP = 40

function nodeHit(node: Vertex): Hit {
  return { id: node.id, title: node.title, kind: labels[node.kind], hint: node.filePath ?? node.kind }
}

function noteHit(note: Note): Hit {
  return { id: note.id, title: note.title, kind: labels[note.kind], hint: note.path }
}

function take(out: Hit[], bucket: Hit[]): void {
  for (const hit of bucket) {
    if (out.length >= CAP) return
    out.push(hit)
  }
}

export function quickFind(nodes: Vertex[], notes: Note[], query: string): Hit[] {
  const q = query.trim().toLowerCase()
  if (!q) {
    return nodes.slice(0, CAP).map(nodeHit)
  }

  const exact: Hit[] = []
  const prefix: Hit[] = []
  const substring: Hit[] = []
  const kindHits: Hit[] = []
  const seen = new Set<string>()

  for (const node of nodes) {
    const title = node.title.toLowerCase()
    let bucket: Hit[] | undefined
    if (title === q) bucket = exact
    else if (title.startsWith(q)) bucket = prefix
    else if (title.includes(q)) bucket = substring
    else if (labels[node.kind].toLowerCase().includes(q)) bucket = kindHits
    if (!bucket || bucket.length >= CAP) continue
    bucket.push(nodeHit(node))
    seen.add(node.id)
    if (exact.length >= CAP) break
  }

  const out: Hit[] = []
  take(out, exact)
  take(out, prefix)
  take(out, substring)
  take(out, kindHits)
  if (out.length >= CAP) return out

  for (const note of notes) {
    if (out.length >= CAP) break
    if (seen.has(note.id)) continue
    if (!note.body.toLowerCase().includes(q)) continue
    out.push(noteHit(note))
    seen.add(note.id)
  }
  return out
}
