import {composerStore} from './composerDrafts'
export const PROMPT_LIMIT = 40000
export const NOTE_LIMIT = 50
export const INPUT_LIMIT = 80000

export type SessionDraft = {
  prompt: string
  context: string[] | null
}

export type DraftStore = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>

export type SessionEscapeIntent = 'ignore' | 'dismiss-chooser' | 'stop'

export const draftKey = (id: string) => 'synapse-followup:' + id

export const sessionOverlaySelector = [
  '[role="dialog"]',
  '[aria-modal="true"]',
  'dialog[open]',
  '.dialog',
  '.thread-review',
  '[popover]:popover-open',
  '[role="menu"]',
  '.popover',
].join(',')

const emptyDraft = (): SessionDraft => ({prompt: '', context: null})
const pendingFollowUps = new Set<string>()
const followUpListeners = new Map<string, Set<(sent?: string) => void>>()

function browserStore(): DraftStore | null {
  try {
    return composerStore()
  } catch {
    return null
  }
}

export function parseDraft(raw: string | null): SessionDraft {
  if (!raw) return emptyDraft()
  if (raw.startsWith('{')) {
    try {
      const value = JSON.parse(raw) as {prompt?: unknown; context?: unknown}
      if (value && typeof value === 'object' && typeof value.prompt === 'string') {
        const context = Array.isArray(value.context)
          ? value.context.filter((id): id is string => typeof id === 'string')
          : null
        return {prompt: value.prompt, context}
      }
    } catch {
      /* legacy plain-text drafts can start with { */
    }
  }
  return {prompt: raw, context: null}
}

export function resolveDraftContext(context: string[] | null, sessionContext: string[]): string[] {
  return context ?? sessionContext
}

export function readDraft(id: string, store: DraftStore | null = browserStore()): SessionDraft {
  if (!store) return emptyDraft()
  try {
    return parseDraft(store.getItem(draftKey(id)))
  } catch {
    return emptyDraft()
  }
}

export function writeDraft(id: string, draft: SessionDraft, store: DraftStore | null = browserStore()): void {
  if (!store) return
  try {
    if (!draft.prompt && draft.context === null) {
      store.removeItem(draftKey(id))
      return
    }
    store.setItem(draftKey(id), JSON.stringify({prompt: draft.prompt, context: draft.context}))
  } catch {
    /* private mode or quota */
  }
}

export function insertSnippet(prompt: string, snippet: string, limit = PROMPT_LIMIT): {prompt: string} | {error: string} {
  const piece = snippet.replace(/\r\n/g, '\n').replace(/\s+$/u, '')
  if (!piece) return {error: 'Error: The attached excerpt is empty.'}
  const next = !prompt ? piece : prompt.endsWith('\n') ? prompt + piece : prompt + '\n\n' + piece
  if (next.length > limit) return {error: 'Error: The follow-up would exceed 40,000 characters.'}
  return {prompt: next}
}

export function draftTooLarge(prompt: string, preview: string, noteCount: number): boolean {
  return preview.length > INPUT_LIMIT || prompt.trim().length > PROMPT_LIMIT || noteCount > NOTE_LIMIT
}

export function shouldClearSentPrompt(current: string, sent: string): boolean {
  return current === sent
}

export function clearAcceptedFollowUp(
  id: string,
  sentPrompt: string,
  store: DraftStore | null = browserStore(),
): void {
  const draft = readDraft(id, store)
  if (!shouldClearSentPrompt(draft.prompt, sentPrompt)) return
  writeDraft(id, {prompt: '', context: draft.context}, store)
}

export function beginFollowUpSend(id: string): boolean {
  if (pendingFollowUps.has(id)) return false
  pendingFollowUps.add(id)
  return true
}

export function endFollowUpSend(id: string, sent?: string): void {
  pendingFollowUps.delete(id)
  const listeners = followUpListeners.get(id)
  if (!listeners) return
  for (const listener of [...listeners]) listener(sent)
}

export function followUpSendPending(id: string): boolean {
  return pendingFollowUps.has(id)
}

export function onFollowUpSendSettled(id: string, listener: (sent?: string) => void): () => void {
  let listeners = followUpListeners.get(id)
  if (!listeners) {
    listeners = new Set()
    followUpListeners.set(id, listeners)
  }
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
    if (listeners.size === 0) followUpListeners.delete(id)
  }
}

export function resetFollowUpSendState(): void {
  pendingFollowUps.clear()
  followUpListeners.clear()
}

export function sessionEscapeIntent(input: {
  key: string
  composing: boolean
  defaultPrevented: boolean
  overlayOpen: boolean
  chooserOpen: boolean
  live: boolean
  busy: boolean
}): SessionEscapeIntent {
  if (input.key !== 'Escape' || input.composing || input.defaultPrevented) return 'ignore'
  if (input.overlayOpen) return 'ignore'
  if (input.chooserOpen) return 'dismiss-chooser'
  if (input.live && !input.busy) return 'stop'
  return 'ignore'
}
