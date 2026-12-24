import { expect, it, vi } from 'vitest'
import { DatabaseSync } from 'node:sqlite'
import { saveComposer } from '../apps/server/src/composerDrafts'
import { createComposers } from '../apps/web/src/composerDrafts'
import { handoffBrief } from '../apps/web/src/sessionWorkspace'
import { memoryIndex, memoryProposal, recall } from '../apps/web/src/projectMemory'
import type { Session, Entry, Note } from '../packages/shared/src/model'

const session: Session = {
  id: 'a',
  title: 'Review parser',
  provider: 'codex',
  status: 'complete',
  model: '',
  externalId: 'hidden',
  location: '/private',
  projectId: 'p',
  context: [],
  writable: false,
  updated: 1,
  changedFiles: ['parser.ts', '../private'],
}
const events: Entry[] = [
  { id: 1, sessionId: 'a', type: 'user', text: 'Original hidden', time: 1 },
  { id: 2, sessionId: 'a', type: 'user', text: 'Continue', time: 2 },
  { id: 3, sessionId: 'a', type: 'tool', text: 'Test: hidden', time: 3 },
  {
    id: 4,
    sessionId: 'a',
    type: 'agent',
    text: 'Decision: Keep the parser\nTests: 4 passed\nNext: Add examples\n```\nDecision: fake\n```',
    time: 4,
  },
]
it('hands off verified boundaries and only suggests visible decision text', () => {
  const brief = handoffBrief(session, events)
  expect(brief).toContain('Verification reported\n- Tests: 4 passed')
  expect(brief).toContain('parser.ts')
  expect(brief).not.toMatch(/hidden|private/)
  expect(memoryProposal(session, events)).toBe(
    '# Review parser\n\nDecision: Keep the parser\n\nNext: Add examples',
  )
  expect(memoryProposal({ ...session, status: 'running' }, events)).toBe('')
})
it('recalls only matching project memories and warns on later file reports', () => {
  const note: Note = {
    id: 'm',
    source: 'a',
    title: 'Parser',
    path: 'a.md',
    kind: 'memory',
    updated: 2,
    body: 'Unicode support',
    revision: 'r',
    projectId: 'p',
  }
  const index = memoryIndex(
    [note, { ...note, id: 'other', projectId: 'q' }],
    [session, { ...session, id: 'b', updated: 3 }],
    'p',
  )
  expect(recall(index, 'Unicode', []).map((m) => m.changed)).toEqual(['parser.ts'])
  expect(recall(index, 'Unicode', ['m'])).toEqual([])
  expect(recall(index, 'unrelated', [])).toEqual([])
})
it('rejects stale overwrites and permission fields in the saved profile', () => {
  const db = new DatabaseSync(':memory:')
  try {
    db.exec('CREATE TABLE composers(key TEXT PRIMARY KEY, version TEXT, value TEXT)')
    const draft = {
      prompt: 'text',
      selected: [],
      openCodeModel: '',
      workers: [
        { role: 'one', brief: '' },
        { role: 'two', brief: '' },
      ],
    }
    const input = { key: 'synapse.run-draft.a', value: JSON.stringify(draft), version: '' }
    const { version } = saveComposer(db, input)
    expect(() => saveComposer(db, { ...input, value: null })).toThrow(/another window/)
    expect(() =>
      saveComposer(db, { ...input, version, value: JSON.stringify({ ...draft, writable: true }) }),
    ).toThrow()
    draft.workers[0] = Object.assign(draft.workers[0], { writable: true })
    expect(() => saveComposer(db, { ...input, version, value: JSON.stringify(draft) })).toThrow()
    expect(saveComposer(db, { ...input, version, value: null })).toEqual({ version: '' })
  } finally {
    db.close()
  }
})
it('serializes in-flight saves and clears an accepted prompt after its write', async () => {
  const send = vi.fn(async () => ({ version: 'v2' }))
  const store = createComposers([], send, () => {
    throw Error('unexpected conflict')
  })
  store.setItem('a', 'first')
  store.setItem('a', 'second')
  store.removeItem('a')
  await vi.waitFor(() => expect(send).toHaveBeenLastCalledWith('a', 'v2', null))
  expect(send).toHaveBeenCalledTimes(2)
})

it('blocks backup on failed saves and retries the last revision explicitly', async () => {
  const warn = vi.fn()
  const send = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValue({ version: 'v2' })
  const drafts = createComposers([], send, warn)
  drafts.setItem('a', 'keep me')
  await expect(drafts.settle()).rejects.toThrow('Pending prompt')
  expect(warn).toHaveBeenCalledOnce()
  await drafts.settle()
  expect(send).toHaveBeenLastCalledWith('a', '', 'keep me')
})
