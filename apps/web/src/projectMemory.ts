import type { Entry, Note, Session } from '../../../packages/shared/src/model'

// Only use visible, completed replies. Never mine tool output or code fences.
export function takeaways(text: string) {
  const result = { decisions: [] as string[], tests: [] as string[], next: [] as string[] }
  let fence = ''
  for (const raw of text.slice(0, 6000).split('\n')) {
    const marker = raw.trim().match(/^(```|~~~)/)?.[0]
    if (marker) {
      if (!fence || marker === fence) fence = fence ? '' : marker
      continue
    }
    if (fence) continue
    const line = raw
      .replace(/^\s*(?:[-*+] |\d+[.)] |#+ )?/, '')
      .replaceAll('**', '')
      .trim()
      .slice(0, 320)
    const category =
      /^(?:decision|decided|we (?:chose|decided)|chose|switched to|instead of|rejected|trade-?off)\b/i.test(
        line,
      )
        ? 'decisions'
        : /^(?:tests?|tested|checks?|verified|validation|verification|\d+ tests? (?:passed|failed))\b/i.test(
              line,
            )
          ? 'tests'
          : /^(?:next|remaining|todo|blocked|follow-up|open issue|known issue|unresolved)\b/i.test(line)
            ? 'next'
            : null
    if (category && result[category].length < 4 && !result[category].includes(line))
      result[category].push(line)
  }
  return result
}

export function memoryProposal(session: Session, events: Entry[]) {
  if (session.status !== 'complete') return ''
  const last = events.findLast((e) => e.sessionId === session.id && (e.type === 'user' || e.type === 'agent'))
  if (last?.type !== 'agent') return ''
  const { decisions, next } = takeaways(last.text)
  if (!decisions.length && !next.length) return ''
  return ['# ' + session.title, ...decisions, ...next].join('\n\n')
}

const words = (value: string) => new Set(value.toLowerCase().match(/[\p{L}\p{N}_-]{4,}/gu) ?? [])
export function memoryIndex(notes: Note[], sessions: Session[], projectId: string) {
  const sources = new Map<string, Session>()
  const touched = new Map<string, number>()
  for (const s of sessions) {
    if (s.projectId !== projectId) continue
    sources.set(s.id, s)
    for (const path of s.changedFiles ?? []) touched.set(path, Math.max(touched.get(path) ?? 0, s.updated))
  }
  return notes
    .filter((n) => n.projectId === projectId && n.kind === 'memory')
    .map((note) => {
      const paths = note.source ? (sources.get(note.source)?.changedFiles ?? []) : []
      const changed = paths.find((path) => (touched.get(path) ?? 0) > note.updated)
      return {
        note,
        changed,
        title: words(note.title),
        body: words(note.body.slice(0, 2000) + ' ' + paths.slice(0, 20).join(' ')),
      }
    })
}

export function recall(index: ReturnType<typeof memoryIndex>, prompt: string, selected: string[]) {
  const query = [...words(prompt.slice(0, 2000))]
    .filter(
      (w) =>
        ![
          'this',
          'that',
          'with',
          'from',
          'please',
          'should',
          'have',
          'into',
          'about',
          'project',
          'work',
          'what',
          'your',
          'file',
          'check',
        ].includes(w),
    )
    .slice(0, 40)
  if (!query.length) return []
  return index
    .filter((m) => !selected.includes(m.note.id))
    .map((m) => {
      const matches = query.filter((w) => m.title.has(w) || m.body.has(w))
      return { ...m, matches, score: matches.reduce((n, w) => n + (m.title.has(w) ? 3 : 1), 0) }
    })
    .filter((m) => m.score > 0)
    .sort((a, b) => b.score - a.score || b.note.updated - a.note.updated)
    .slice(0, 3)
}
