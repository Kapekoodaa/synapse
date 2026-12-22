import {afterEach, describe, expect, it} from 'vitest'
import {
  beginFollowUpSend,
  clearAcceptedFollowUp,
  draftKey,
  draftTooLarge,
  endFollowUpSend,
  followUpSendPending,
  insertSnippet,
  onFollowUpSendSettled,
  parseDraft,
  readDraft,
  resetFollowUpSendState,
  resolveDraftContext,
  sessionEscapeIntent,
  sessionOverlaySelector,
  shouldClearSentPrompt,
  writeDraft,
  type DraftStore,
} from '../apps/web/src/sessionDraft'

class MemoryStorage implements DraftStore {
  private data = new Map<string, string>()
  getItem(key: string): string | null {
    return this.data.get(key) ?? null
  }
  setItem(key: string, value: string): void {
    this.data.set(key, value)
  }
  removeItem(key: string): void {
    this.data.delete(key)
  }
}

afterEach(() => {
  resetFollowUpSendState()
})

describe('session drafts', () => {
  it('reads a legacy plain-text follow-up and writes JSON drafts', () => {
    const store = new MemoryStorage()
    store.setItem(draftKey('s1'), 'Continue the recovered thread.')
    expect(readDraft('s1', store)).toEqual({prompt: 'Continue the recovered thread.', context: null})
    writeDraft('s1', {prompt: 'Next turn', context: ['n1', 'n2']}, store)
    expect(readDraft('s1', store)).toEqual({prompt: 'Next turn', context: ['n1', 'n2']})
    writeDraft('s1', {prompt: '', context: null}, store)
    expect(store.getItem(draftKey('s1'))).toBeNull()
  })

  it('keeps an explicit empty note list so reopening does not restore session notes', () => {
    const store = new MemoryStorage()
    writeDraft('s1', {prompt: '', context: []}, store)
    expect(readDraft('s1', store)).toEqual({prompt: '', context: []})
    expect(resolveDraftContext(readDraft('s1', store).context, ['n1', 'n2'])).toEqual([])
    expect(resolveDraftContext(null, ['n1', 'n2'])).toEqual(['n1', 'n2'])
    expect(parseDraft(JSON.stringify({prompt: '', context: []}))).toEqual({prompt: '', context: []})
  })

  it('keeps a raw prompt that happens to start with a brace', () => {
    expect(parseDraft('{not json')).toEqual({prompt: '{not json', context: null})
  })

  it('inserts a fenced excerpt as ordinary prompt text and rejects overflow', () => {
    const excerpt = '```ts\nconst n = 1\n```'
    expect(insertSnippet('', excerpt)).toEqual({prompt: excerpt})
    expect(insertSnippet('Look at this', excerpt)).toEqual({prompt: 'Look at this\n\n' + excerpt})
    expect(insertSnippet('Look at this\n', excerpt)).toEqual({prompt: 'Look at this\n' + excerpt})
    expect(insertSnippet('x'.repeat(39990), excerpt)).toEqual({
      error: 'Error: The follow-up would exceed 40,000 characters.',
    })
    expect(insertSnippet('keep', '   ')).toEqual({error: 'Error: The attached excerpt is empty.'})
  })

  it('clears a sent prompt only when the composer still holds that text', () => {
    expect(shouldClearSentPrompt('hello', 'hello')).toBe(true)
    expect(shouldClearSentPrompt('hello world', 'hello')).toBe(false)
  })

  it('clears an accepted follow-up after leaving, without dropping newer text or notes', () => {
    const store = new MemoryStorage()
    writeDraft('s1', {prompt: 'Send this', context: ['n1']}, store)
    clearAcceptedFollowUp('s1', 'Send this', store)
    expect(readDraft('s1', store)).toEqual({prompt: '', context: ['n1']})

    writeDraft('s1', {prompt: 'Send this', context: ['n1']}, store)
    writeDraft('s1', {prompt: 'Typed while sending', context: ['n1']}, store)
    clearAcceptedFollowUp('s1', 'Send this', store)
    expect(readDraft('s1', store)).toEqual({prompt: 'Typed while sending', context: ['n1']})

    writeDraft('s1', {prompt: 'Send this', context: ['n2']}, store)
    clearAcceptedFollowUp('s1', 'Send this', store)
    expect(readDraft('s1', store)).toEqual({prompt: '', context: ['n2']})
  })

  it('only notifies the current session listener, and allows retyping a previous request', () => {
    const store = new MemoryStorage()
    const received: (string | undefined)[] = []
    const unsubscribe = onFollowUpSendSettled('s1', value => {received.push(value)})
    beginFollowUpSend('s1')
    endFollowUpSend('s2', 'different session')
    endFollowUpSend('s1', 'Run tests')
    unsubscribe()
    endFollowUpSend('s1', 'later')
    expect(received).toEqual(['Run tests'])
    writeDraft('s1', {prompt: 'Run tests', context: []}, store)
    clearAcceptedFollowUp('s1', 'Run tests', store)
    writeDraft('s1', {prompt: 'Run tests', context: []}, store)
    expect(readDraft('s1', store).prompt).toBe('Run tests')
  })

  it('keeps a failed follow-up draft and blocks a duplicate send until the first settles', () => {
    const store = new MemoryStorage()
    writeDraft('s1', {prompt: 'Retry me', context: []}, store)
    expect(beginFollowUpSend('s1')).toBe(true)
    expect(beginFollowUpSend('s1')).toBe(false)
    expect(followUpSendPending('s1')).toBe(true)
    expect(readDraft('s1', store)).toEqual({prompt: 'Retry me', context: []})

    let settled = 0
    const stop = onFollowUpSendSettled('s1', () => {
      settled += 1
    })
    endFollowUpSend('s1')
    stop()
    expect(settled).toBe(1)
    expect(followUpSendPending('s1')).toBe(false)
    expect(beginFollowUpSend('s1')).toBe(true)
    endFollowUpSend('s1')
    expect(readDraft('s1', store)).toEqual({prompt: 'Retry me', context: []})
  })

  it('flags oversized prompts, previews and note counts', () => {
    expect(draftTooLarge('ok', 'ok', 1)).toBe(false)
    expect(draftTooLarge('x'.repeat(40001), 'x', 0)).toBe(true)
    expect(draftTooLarge('ok', 'y'.repeat(80001), 0)).toBe(true)
    expect(draftTooLarge('ok', 'ok', 51)).toBe(true)
  })
})

describe('session escape', () => {
  const live = {
    key: 'Escape',
    composing: false,
    defaultPrevented: false,
    overlayOpen: false,
    chooserOpen: false,
    live: true,
    busy: false,
  }

  it('stops a live turn only when no overlay or chooser is holding Escape', () => {
    expect(sessionEscapeIntent(live)).toBe('stop')
    expect(sessionEscapeIntent({...live, overlayOpen: true})).toBe('ignore')
    expect(sessionEscapeIntent({...live, chooserOpen: true})).toBe('dismiss-chooser')
    expect(sessionEscapeIntent({...live, overlayOpen: true, chooserOpen: true})).toBe('ignore')
    expect(sessionEscapeIntent({...live, defaultPrevented: true})).toBe('ignore')
    expect(sessionEscapeIntent({...live, composing: true})).toBe('ignore')
    expect(sessionEscapeIntent({...live, busy: true})).toBe('ignore')
    expect(sessionEscapeIntent({...live, live: false})).toBe('ignore')
    expect(sessionEscapeIntent({...live, live: false, chooserOpen: true})).toBe('dismiss-chooser')
  })

  it('treats dialogs, popovers, sidebars and thread review as overlay layers', () => {
    expect(sessionOverlaySelector).toContain('[role="dialog"]')
    expect(sessionOverlaySelector).toContain('[aria-modal="true"]')
    expect(sessionOverlaySelector).toContain('.thread-review')
    expect(sessionOverlaySelector).toContain('[popover]:popover-open')
    expect(sessionOverlaySelector).toContain('[role="menu"]')
  })
})
