import {describe, expect, it} from 'vitest'
import type {Entry} from '../packages/shared/src/model'
import {
  conversationFindAction,
  conversationFindStatus,
  conversationMatchPosition,
  findConversationMatches,
  retainConversationMatch,
  sameSearchableConversation,
  searchableConversation,
  stepConversationMatch,
} from '../apps/web/src/findMessages'

function entry(id: number, type: Entry['type'], text: string): Entry {
  return {id, sessionId: 's1', time: id, type, text}
}

const transcript: Entry[] = [
  entry(1, 'user', 'Find the retry helper in apps/server.'),
  entry(2, 'tool', 'rg retry apps/server'),
  entry(3, 'agent', 'The retry helper lives in apps/server/src/runs.ts.'),
  entry(4, 'approval', 'Allow write to runs.ts?'),
  entry(5, 'info', 'Turn started'),
  entry(6, 'agent', 'Retry uses a bounded backoff. Retry again after exit.'),
  entry(7, 'error', 'Retry failed'),
  entry(8, 'diff', 'retry helper patch'),
  entry(9, 'user', 'Keep the literal token a.b and the path C:\\tmp.'),
]

describe('conversation search matching', () => {
  it('searches only saved user and agent messages', () => {
    expect(searchableConversation(transcript).map(item => item.id)).toEqual([1, 3, 6, 9])
    expect(findConversationMatches(transcript, 'retry')).toEqual([1, 3, 6])
    expect(findConversationMatches(transcript, 'Allow write')).toEqual([])
    expect(findConversationMatches(transcript, 'Turn started')).toEqual([])
    expect(findConversationMatches(transcript, 'patch')).toEqual([])
  })

  it('matches a literal case-insensitive substring and groups hits by message', () => {
    expect(findConversationMatches(transcript, 'RETRY')).toEqual([1, 3, 6])
    expect(findConversationMatches(transcript, 'retry')).toHaveLength(3)
    expect(findConversationMatches(transcript, 'a.b')).toEqual([9])
    expect(findConversationMatches(transcript, 'axb')).toEqual([])
    expect(findConversationMatches(transcript, 'C:\\tmp')).toEqual([9])
    expect(findConversationMatches(transcript, '.*')).toEqual([])
    expect(findConversationMatches(transcript, '(')).toEqual([])
  })

  it('returns no matches for an empty query or a miss', () => {
    expect(findConversationMatches(transcript, '')).toEqual([])
    expect(findConversationMatches(transcript, 'missing phrase')).toEqual([])
    expect(findConversationMatches([], 'retry')).toEqual([])
  })

  it('treats a later copy of the same searchable text as unchanged', () => {
    const first = searchableConversation(transcript)
    const replay = searchableConversation([
      ...transcript,
      entry(10, 'tool', 'retry helper still hidden'),
    ])
    const appended = searchableConversation([
      ...transcript,
      entry(11, 'agent', 'A later retry note.'),
    ])
    expect(sameSearchableConversation(first, replay)).toBe(true)
    expect(sameSearchableConversation(first, appended)).toBe(false)
  })
})

describe('conversation search traversal', () => {
  const matches = [1, 3, 6]

  it('starts at the first match and wraps next and previous', () => {
    expect(retainConversationMatch(matches, null)).toBe(1)
    expect(stepConversationMatch(matches, 1, 1)).toBe(3)
    expect(stepConversationMatch(matches, 3, 1)).toBe(6)
    expect(stepConversationMatch(matches, 6, 1)).toBe(1)
    expect(stepConversationMatch(matches, 1, -1)).toBe(6)
    expect(stepConversationMatch(matches, 6, -1)).toBe(3)
  })

  it('keeps the current message when later matches are appended', () => {
    const current = retainConversationMatch(matches, 3)
    const nextMatches = findConversationMatches(
      [...transcript, entry(12, 'user', 'Please retry the packaging check.')],
      'retry',
    )
    expect(nextMatches).toEqual([1, 3, 6, 12])
    expect(retainConversationMatch(nextMatches, current)).toBe(3)
    expect(conversationMatchPosition(nextMatches, 3)).toEqual({current: 2, total: 4})
  })

  it('falls back to the first remaining match when the current message drops out', () => {
    expect(retainConversationMatch([1, 6], 3)).toBe(1)
    expect(retainConversationMatch([], 3)).toBeNull()
    expect(stepConversationMatch([], 3, 1)).toBeNull()
  })

  it('reports matched messages as current and total', () => {
    expect(conversationMatchPosition(matches, 3)).toEqual({current: 2, total: 3})
    expect(conversationFindStatus('retry', 2, 3)).toBe('2 of 3 messages')
    expect(conversationFindStatus('retry', 1, 1)).toBe('1 of 1 message')
    expect(conversationFindStatus('retry', 0, 0)).toBe('No matches')
    expect(conversationFindStatus('', 0, 0)).toBe('')
  })

  it('maps Enter, Shift+Enter and Escape, and ignores IME composition', () => {
    expect(conversationFindAction({key: 'Enter'})).toBe('next')
    expect(conversationFindAction({key: 'Enter', shiftKey: true})).toBe('previous')
    expect(conversationFindAction({key: 'Escape'})).toBe('close')
    expect(conversationFindAction({key: 'Enter', isComposing: true})).toBeNull()
    expect(conversationFindAction({key: 'Escape', isComposing: true})).toBeNull()
    expect(conversationFindAction({key: 'Enter', keyCode: 229})).toBeNull()
    expect(conversationFindAction({key: 'a'})).toBeNull()
  })
})
