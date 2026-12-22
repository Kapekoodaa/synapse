import {describe, expect, it} from 'vitest'
import {fileLeaf, handoffPrompt, recentGroups} from '../apps/web/src/sessionWorkspace'
import {names, type Entry, type Session} from '../packages/shared/src/model'

function session(overrides: Partial<Session> = {}): Session {
  return {
    id: 'sess-main',
    projectId: 'welcome',
    title: 'Parser review',
    provider: 'codex',
    model: 'test',
    externalId: 'thr-secret-external',
    status: 'complete',
    context: ['note-1'],
    updated: 10,
    writable: false,
    location: 'C:\\project',
    ...overrides,
  }
}

function entry(overrides: Partial<Entry> & Pick<Entry, 'id' | 'type' | 'text'>): Entry {
  return {
    sessionId: 'sess-main',
    time: overrides.id,
    ...overrides,
  }
}

describe('recentGroups', () => {
  it('returns no groups when every session is archived and idle', () => {
    expect(recentGroups([
      session({id: 'a', archived: true, updated: 3}),
      session({id: 'b', archived: true, pinned: true, updated: 4}),
    ])).toEqual([])
  })

  it('orders approval, running, pinned, then recent and skips archived idle sessions', () => {
    const groups = recentGroups([
      session({id: 'recent-old', title: 'Older recent', updated: 1}),
      session({id: 'pinned', title: 'Pinned work', pinned: true, updated: 2}),
      session({id: 'archived', title: 'Hidden', archived: true, updated: 9}),
      session({id: 'running', title: 'Live turn', status: 'running', updated: 3}),
      session({id: 'waiting', title: 'Needs approval', status: 'waiting', pinned: true, updated: 4}),
      session({id: 'recent-new', title: 'Newer recent', updated: 8}),
    ])

    expect(groups.map(group => group.label)).toEqual(['Approval needed', 'Running', 'Pinned', 'Recent'])
    expect(groups[0].items.map(item => item.id)).toEqual(['waiting'])
    expect(groups[1].items.map(item => item.id)).toEqual(['running'])
    expect(groups[2].items.map(item => item.id)).toEqual(['pinned'])
    expect(groups[3].items.map(item => item.id)).toEqual(['recent-new', 'recent-old'])
  })

  it('keeps waiting and running sessions even when they were archived, and caps recent history', () => {
    const recent = Array.from({length: 10}, (_, index) =>
      session({id: 'recent-' + index, title: 'Recent ' + index, updated: index + 1}))
    const groups = recentGroups([
      session({id: 'wait-archived', status: 'waiting', archived: true, updated: 50}),
      session({id: 'run-archived', status: 'running', archived: true, updated: 40}),
      ...recent,
    ], 3)

    expect(groups.find(group => group.label === 'Approval needed')?.items.map(item => item.id)).toEqual(['wait-archived'])
    expect(groups.find(group => group.label === 'Running')?.items.map(item => item.id)).toEqual(['run-archived'])
    expect(groups.find(group => group.label === 'Recent')?.items.map(item => item.id)).toEqual([
      'recent-9', 'recent-8', 'recent-7',
    ])
  })

  it('sorts each group by updated time and leaves pinned sessions out of recent', () => {
    const groups = recentGroups([
      session({id: 'pin-old', pinned: true, updated: 1}),
      session({id: 'pin-new', pinned: true, updated: 5}),
      session({id: 'wait-old', status: 'waiting', updated: 2}),
      session({id: 'wait-new', status: 'waiting', updated: 6}),
    ])
    expect(groups.find(group => group.label === 'Pinned')?.items.map(item => item.id)).toEqual(['pin-new', 'pin-old'])
    expect(groups.find(group => group.label === 'Approval needed')?.items.map(item => item.id)).toEqual(['wait-new', 'wait-old'])
    expect(groups.some(group => group.label === 'Recent')).toBe(false)
  })
})

describe('handoffPrompt', () => {
  const current = session({
    id: 'sess-main',
    title: 'Handoff source',
    provider: 'opencode',
    externalId: 'thr-do-not-forward',
  })

  it('copies only the last visible user and agent pair', () => {
    const prompt = handoffPrompt(current, [
      entry({id: 1, type: 'user', text: 'EARLIER-USER-REQUEST'}),
      entry({id: 2, type: 'agent', text: 'EARLIER-AGENT-REPLY'}),
      entry({id: 3, type: 'tool', text: 'TOOL-OUTPUT-SECRET'}),
      entry({id: 4, type: 'user', text: 'LAST-USER-REQUEST-VISIBLE'}),
      entry({id: 5, type: 'approval', text: 'APPROVAL-PAYLOAD-HIDDEN'}),
      entry({id: 6, type: 'info', text: 'INFO-HIDDEN'}),
      entry({id: 7, type: 'agent', text: 'LAST-AGENT-REPLY-VISIBLE'}),
      entry({id: 8, type: 'diff', text: 'DIFF-HIDDEN'}),
      entry({id: 9, type: 'error', text: 'ERROR-HIDDEN'}),
      entry({id: 10, sessionId: 'sess-other', type: 'user', text: 'OTHER-SESSION-USER'}),
      entry({id: 11, sessionId: 'sess-other', type: 'agent', text: 'OTHER-SESSION-AGENT'}),
    ])

    expect(prompt).toBe([
      'Continue work on “Handoff source” from ' + names.opencode + '.',
      'Last request\nLAST-USER-REQUEST-VISIBLE',
      'Last response\nLAST-AGENT-REPLY-VISIBLE',
      'Check the current project state before making changes.',
    ].join('\n\n'))
    expect(prompt).not.toContain('EARLIER-USER-REQUEST')
    expect(prompt).not.toContain('EARLIER-AGENT-REPLY')
    expect(prompt).not.toContain('TOOL-OUTPUT-SECRET')
    expect(prompt).not.toContain('APPROVAL-PAYLOAD-HIDDEN')
    expect(prompt).not.toContain('INFO-HIDDEN')
    expect(prompt).not.toContain('DIFF-HIDDEN')
    expect(prompt).not.toContain('ERROR-HIDDEN')
    expect(prompt).not.toContain('OTHER-SESSION-USER')
    expect(prompt).not.toContain('sess-main')
    expect(prompt).not.toContain('thr-do-not-forward')
    expect(prompt).not.toContain('note-1')
  })

  it('omits a last response that arrived before the latest user request', () => {
    const prompt = handoffPrompt(current, [
      entry({id: 1, type: 'user', text: 'First request'}),
      entry({id: 2, type: 'agent', text: 'First reply'}),
      entry({id: 3, type: 'user', text: 'Unanswered follow-up'}),
      entry({id: 4, type: 'tool', text: 'ls -la'}),
    ])
    expect(prompt).toContain('Last request\nUnanswered follow-up')
    expect(prompt).not.toContain('Last response')
    expect(prompt).not.toContain('First reply')
    expect(prompt).not.toContain('ls -la')
  })

  it('still builds a starter prompt when the transcript has no visible turns', () => {
    expect(handoffPrompt(current, [
      entry({id: 1, type: 'tool', text: 'hidden tool'}),
      entry({id: 2, type: 'approval', text: 'hidden approval'}),
    ])).toBe([
      'Continue work on “Handoff source” from ' + names.opencode + '.',
      'Check the current project state before making changes.',
    ].join('\n\n'))
  })

  it('copies the last agent reply when the transcript has no user turn', () => {
    const prompt = handoffPrompt(current, [
      entry({id: 1, type: 'tool', text: 'hidden tool'}),
      entry({id: 2, type: 'agent', text: 'AGENT-ONLY-REPLY'}),
    ])
    expect(prompt).toContain('Last response\nAGENT-ONLY-REPLY')
    expect(prompt).not.toContain('Last request')
    expect(prompt).not.toContain('hidden tool')
  })

  it('excerpts long visible turns and keeps the 6,000 character boundary intact', () => {
    const exact = 'a'.repeat(6000)
    const overflow = 'b'.repeat(6001)
    const kept = handoffPrompt(current, [
      entry({id: 1, type: 'user', text: exact}),
      entry({id: 2, type: 'agent', text: 'Short reply'}),
    ])
    expect(kept).toContain('Last request\n' + exact)
    expect(kept).not.toContain('[Excerpt ends here]')

    const clipped = handoffPrompt(current, [
      entry({id: 1, type: 'user', text: overflow}),
      entry({id: 2, type: 'agent', text: overflow}),
    ])
    expect(clipped).toContain('Last request\n' + 'b'.repeat(6000) + '\n[Excerpt ends here]')
    expect(clipped).toContain('Last response\n' + 'b'.repeat(6000) + '\n[Excerpt ends here]')
    expect(clipped).not.toContain('b'.repeat(6001))
  })
})

describe('fileLeaf', () => {
  it('returns the last path segment for POSIX and Windows separators', () => {
    expect(fileLeaf('src/app.ts')).toBe('app.ts')
    expect(fileLeaf('src\\nested\\app.ts')).toBe('app.ts')
    expect(fileLeaf('app.ts')).toBe('app.ts')
    expect(fileLeaf('')).toBe('')
  })
})
