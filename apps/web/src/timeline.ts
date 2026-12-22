import type {Entry} from '../../../packages/shared/src/model'

type TimelineRow =
  | {type:'message'; entry:Entry}
  | {type:'tools'; entries:Entry[]}

// A tool event is a provider update. One operation may have several updates.
// Preserve their order and never fold an error or request into a disclosure.
export function timeline(entries: readonly Entry[]) {
  const rows: TimelineRow[] = []
  let latestDiff: number | undefined
  let approval: number | undefined
  let turnStart: number | undefined
  for (const entry of entries) {
    if (entry.type === 'tool') {
      const row = rows.at(-1)
      if (row?.type === 'tools' && row.entries[0].sessionId === entry.sessionId) row.entries.push(entry)
      else rows.push({type:'tools', entries:[entry]})
      continue
    }
    if (entry.type === 'user') {
      turnStart = entry.time
      approval = undefined
    }
    if (entry.type === 'diff') latestDiff = entry.id
    if (entry.type === 'approval') approval = entry.id
    rows.push({type:'message', entry})
  }
  return {rows, latestDiff, approval, turnStart}
}

export function elapsedTime(start: number, now: number): string {
  const seconds = Math.max(0, Math.floor((now - start) / 1000))
  const hours = Math.floor(seconds / 3600)
  const minutes = Math.floor(seconds / 60) % 60
  const pad = (n: number) => String(n).padStart(2, '0')
  return (hours ? hours + ':' + pad(minutes) : String(minutes)) + ':' + pad(seconds % 60)
}
