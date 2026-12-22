import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest'
import type {Note} from '../packages/shared/src/model'
import {attach, MAX_INPUT} from '../packages/shared/src/context'

vi.mock('../apps/web/src/api', () => ({
  api: vi.fn(),
  ApiError: class ApiError extends Error {
    status = 500
  }
}))

vi.mock('../apps/web/src/runForm.css', () => ({}))

import {
  appendCodeExcerpt,
  filterContextNotes,
  initialNotes,
  isSendShortcut,
  parseRunDraft,
  readRunDraft,
  runDraftKey,
  writeRunDraft
} from '../apps/web/src/RunForm'

class MemoryStorage {
  private data = new Map<string, string>()
  get length(): number { return this.data.size }
  key(index: number): string | null { return [...this.data.keys()][index] ?? null }
  getItem(key: string): string | null { return this.data.get(key) ?? null }
  setItem(key: string, value: string): void { this.data.set(key, value) }
  removeItem(key: string): void { this.data.delete(key) }
  clear(): void { this.data.clear() }
}

function note(id: string, extra: Partial<Note> = {}): Note {
  return {
    id,
    projectId: 'p1',
    title: extra.title ?? id,
    path: extra.path ?? id + '.md',
    kind: extra.kind ?? 'note',
    body: extra.body ?? 'Body of ' + id,
    revision: extra.revision ?? 'rev-' + id,
    updated: 1,
    ...extra
  }
}

describe('run form helpers', () => {
  const storage = new MemoryStorage()

  beforeEach(() => {
    storage.clear()
    vi.stubGlobal('sessionStorage', storage)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('scopes drafts by project and ignores write access', () => {
    expect(runDraftKey('alpha')).toBe('synapse.run-draft.alpha')
    writeRunDraft('alpha', {
      prompt: 'Keep this',
      selected: ['n1'],
      provider: 'codex',
      openCodeModel: ''
    })
    writeRunDraft('beta', {
      prompt: 'Other project',
      selected: [],
      provider: 'grok',
      openCodeModel: ''
    })
    expect(readRunDraft('alpha')).toEqual({
      prompt: 'Keep this',
      selected: ['n1'],
      provider: 'codex',
      openCodeModel: ''
    })
    expect(readRunDraft('beta')?.prompt).toBe('Other project')
    expect(parseRunDraft(JSON.stringify({
      prompt: 'Hi',
      selected: [],
      openCodeModel: '',
      writable: true
    }))).toEqual({
      prompt: 'Hi',
      selected: [],
      provider: undefined,
      openCodeModel: ''
    })
  })

  it('rejects unsafe or empty stored drafts', () => {
    expect(parseRunDraft('not-json')).toBeNull()
    expect(parseRunDraft(JSON.stringify({prompt: 1, selected: [], openCodeModel: ''}))).toBeNull()
    expect(parseRunDraft(JSON.stringify({
      prompt: 'x'.repeat(40001),
      selected: [],
      openCodeModel: ''
    }))).toBeNull()
    writeRunDraft('alpha', {prompt: '  ', selected: [], openCodeModel: ''})
    expect(storage.getItem(runDraftKey('alpha'))).toBeNull()
  })

  it('merges requested context with a restored draft and filters foreign or missing notes', () => {
    const notes = [note('n1'), note('n2'), note('n3')]
    expect(initialNotes(['n2', 'n1', 'gone'], ['n2', 'n3', 'foreign'], notes)).toEqual(['n2', 'n1', 'n3'])
    expect(initialNotes([], ['n1'], notes)).toEqual(['n1'])
    expect(initialNotes([], [], notes)).toEqual([])
  })

  it('filters notes, tasks, and memories by title, path, or kind', () => {
    const notes = [
      note('n1', {title: 'Atlas', path: 'Notes/Atlas.md', kind: 'note'}),
      note('t1', {title: 'Ship form', path: 'Tasks/Ship.md', kind: 'task'}),
      note('m1', {title: 'Recall', path: 'Memory/Recall.md', kind: 'memory'})
    ]
    expect(filterContextNotes(notes, '', 'all').map(item => item.id)).toEqual(['n1', 't1', 'm1'])
    expect(filterContextNotes(notes, 'ship', 'all').map(item => item.id)).toEqual(['t1'])
    expect(filterContextNotes(notes, 'memory', 'all').map(item => item.id)).toEqual(['m1'])
    expect(filterContextNotes(notes, '', 'task').map(item => item.id)).toEqual(['t1'])
    expect(filterContextNotes(notes, 'atlas', 'task')).toEqual([])
  })

  it('appends a fenced excerpt without exceeding prompt limits', () => {
    const notes = [note('n1', {body: 'Reference'})]
    const fence = '```ts\nconst n = 1\n```'
    expect(appendCodeExcerpt('Look at this', fence, notes)).toEqual({
      prompt: 'Look at this\n\n' + fence,
      rejected: ''
    })
    expect(appendCodeExcerpt('', '   ', notes)).toEqual({prompt: '', rejected: ''})
    const huge = 'x'.repeat(39990)
    expect(appendCodeExcerpt(huge, fence, notes).rejected).toMatch(/40,000/)
    expect(appendCodeExcerpt(huge, fence, notes).prompt).toBe(huge)
    const bulky = [note('n1', {body: 'y'.repeat(MAX_INPUT)})]
    expect(attach('Hi', bulky).length).toBeGreaterThan(MAX_INPUT)
    expect(appendCodeExcerpt('Hi', fence, bulky).prompt).toBe('Hi')
  })

  it('sends on Ctrl+Enter or Cmd+Enter and ignores IME composition', () => {
    expect(isSendShortcut({key: 'Enter', ctrlKey: true, metaKey: false})).toBe(true)
    expect(isSendShortcut({key: 'Enter', ctrlKey: false, metaKey: true})).toBe(true)
    expect(isSendShortcut({key: 'Enter', ctrlKey: false, metaKey: false})).toBe(false)
    expect(isSendShortcut({key: 'Enter', ctrlKey: true, metaKey: false, shiftKey: true})).toBe(false)
    expect(isSendShortcut({key: 'Enter', ctrlKey: true, metaKey: false, isComposing: true})).toBe(false)
    expect(isSendShortcut({key: 'Enter', ctrlKey: true, metaKey: false, keyCode: 229})).toBe(false)
  })
})
