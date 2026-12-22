import type {Entry} from '../../../packages/shared/src/model'

export type SearchableEntry = {id: number; text: string}

export type ConversationFindAction = 'next' | 'previous' | 'close'

export function isSearchableEntry(entry: Entry): boolean {
  return entry.type === 'user' || entry.type === 'agent'
}

export function searchableConversation(entries: readonly Entry[]): SearchableEntry[] {
  const out: SearchableEntry[] = []
  for (const entry of entries) {
    if (!isSearchableEntry(entry)) continue
    out.push({id: entry.id, text: entry.text})
  }
  return out
}

export function sameSearchableConversation(
  left: readonly SearchableEntry[],
  right: readonly SearchableEntry[],
): boolean {
  if (left === right) return true
  if (left.length !== right.length) return false
  for (let i = 0; i < left.length; i++) {
    const a = left[i]!
    const b = right[i]!
    if (a.id !== b.id || a.text !== b.text) return false
  }
  return true
}

export function findSearchableMatches(entries: readonly SearchableEntry[], query: string): number[] {
  if (!query) return []
  const needle = query.toLowerCase()
  const matches: number[] = []
  for (const entry of entries) {
    if (entry.text.toLowerCase().includes(needle)) matches.push(entry.id)
  }
  return matches
}

export function findConversationMatches(entries: readonly Entry[], query: string): number[] {
  return findSearchableMatches(searchableConversation(entries), query)
}

export function retainConversationMatch(
  matches: readonly number[],
  currentId: number | null,
): number | null {
  if (matches.length === 0) return null
  if (currentId !== null && matches.includes(currentId)) return currentId
  return matches[0] ?? null
}

export function stepConversationMatch(
  matches: readonly number[],
  currentId: number | null,
  direction: 1 | -1,
): number | null {
  if (matches.length === 0) return null
  const index = currentId === null ? -1 : matches.indexOf(currentId)
  if (index < 0) return direction === 1 ? (matches[0] ?? null) : (matches[matches.length - 1] ?? null)
  const next = (index + direction + matches.length) % matches.length
  return matches[next] ?? null
}

export function conversationMatchPosition(
  matches: readonly number[],
  currentId: number | null,
): {current: number; total: number} {
  const total = matches.length
  if (total === 0 || currentId === null) return {current: 0, total}
  const index = matches.indexOf(currentId)
  return {current: index < 0 ? 0 : index + 1, total}
}

export function conversationFindStatus(query: string, current: number, total: number): string {
  if (!query) return ''
  if (total === 0) return 'No matches'
  const noun = total === 1 ? 'message' : 'messages'
  return `${current} of ${total} ${noun}`
}

export function conversationFindAction(event: {
  key: string
  shiftKey?: boolean
  isComposing?: boolean
  keyCode?: number
}): ConversationFindAction | null {
  if (event.isComposing || event.keyCode === 229) return null
  if (event.key === 'Escape') return 'close'
  if (event.key === 'Enter') return event.shiftKey ? 'previous' : 'next'
  return null
}
