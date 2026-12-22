import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Draft, DraftRecord, Note } from '../packages/shared/src/model'
import { bodyHash } from '../apps/server/src/files'
import {
  clearServerDraft,
  commitDraft,
  DraftConflictError,
  draftFrozen,
  flushPendingDrafts,
  holdLocal,
  openDraft,
  persistDraft,
  recoverServerDraft,
  registerDraftFlusher,
  releaseLocalDraft,
  resetDraftRuntime,
} from '../apps/web/src/drafts'

vi.mock('../apps/web/src/api', () => ({
  api: (path: string, input?: DraftRecord, options?: {keepalive?: boolean}) => {
    const id = path.slice('drafts/'.length)
    return input ? server.save(id, input.version, input.draft, !!options?.keepalive) : server.load(id)
  },
}))

class MemoryStorage {
  private data = new Map<string, string>()
  get length(): number { return this.data.size }
  key(index: number): string | null { return [...this.data.keys()][index] ?? null }
  getItem(key: string): string | null { return this.data.get(key) ?? null }
  setItem(key: string, value: string): void { this.data.set(key, value) }
  removeItem(key: string): void { this.data.delete(key) }
  clear(): void { this.data.clear() }
}

class Conflict extends Error {
  readonly status = 409
  constructor() { super('The draft changed in another window.') }
}

class FakeDrafts {
  records = new Map<string, DraftRecord>()
  loads = 0
  saves: Array<{ id: string; version: string; draft: Draft | null; hide: boolean }> = []
  failLoad = false
  delaySave: Promise<void> | null = null
  nextVersion = 1

  pauseWrites() {
    let resume!: () => void
    this.delaySave = new Promise<void>(resolve => { resume = resolve })
    return resume
  }

  current(id: string): DraftRecord {
    return this.records.get(id) ?? { version: '', draft: null }
  }

  async load(id: string): Promise<DraftRecord> {
    this.loads += 1
    if (this.failLoad) throw new Error('load failed')
    return structuredClone(this.current(id))
  }

  async save(id: string, version: string, draft: Draft | null, hide: boolean): Promise<DraftRecord> {
    this.saves.push({ id, version, draft, hide })
    if (this.delaySave) await this.delaySave
    const current = this.current(id)
    if (current.version !== version) throw new Conflict()
    const next = draft
      ? { version: 'v' + this.nextVersion++, draft: structuredClone(draft) }
      : { version: '', draft: null }
    this.records.set(id, next)
    return structuredClone(next)
  }
}

const storage = new MemoryStorage()
const heldDraft = (id: string) => JSON.parse(storage.getItem('synapse.draft.' + id) ?? 'null') as (Draft & {version: string}) | null
const note = (id: string, extra: Partial<Note> = {}): Note => ({
  id,
  projectId: 'p1',
  title: id,
  path: id + '.md',
  kind: 'note',
  body: 'saved',
  revision: 'r1',
  updated: 1,
  ...extra,
})

const draft = (body: string, extra: Partial<Draft> = {}): Draft => ({
  body,
  kind: 'note',
  done: false,
  revision: 'r1',
  ...extra,
})

let server: FakeDrafts

beforeEach(() => {
  storage.clear()
  vi.stubGlobal('sessionStorage', storage)
  resetDraftRuntime()
  server = new FakeDrafts()
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  resetDraftRuntime()
  storage.clear()
})

describe('draft recovery', () => {
  it('upgrades an unsent local draft only over an unchanged file and task state', async () => {
    const base = bodyHash('saved')
    for (const id of ['same', 'external', 'metadata']) {
      storage.setItem('synapse.draft.' + id, JSON.stringify(draft('old client', {revision:base})))
      const current = note(id, id === 'external' ? {body:'external'} : id === 'metadata' ? {kind:'task'} : {})
      const view = await openDraft(id, current)
      expect(view.body).toBe('old client')
      expect(view.fileConflict).toBe(id !== 'same')
      expect(heldDraft(id)?.revision).toBe(id === 'same' ? current.revision : base)
    }
  })

  it('reopens a local revert instead of resurrecting the previous autosave', async () => {
    const id = 'revert'
    await openDraft(id, note(id))
    await persistDraft(id, draft('older unsaved text'))
    holdLocal(id, draft('saved'))
    resetDraftRuntime()
    server.failLoad = true
    expect(await openDraft(id, note(id))).toMatchObject({body:'saved', dirty:true})
    server.failLoad = false
    expect(await openDraft(id, note(id))).toMatchObject({body:'saved', dirty:true, stored:false})
    await flushPendingDrafts()
    expect(server.current(id).draft?.body).toBe('saved')
  })

  it('waits for autosave before committing and invalidates queued pagehide writes', async () => {
    const id = 'commit'
    await openDraft(id, note(id))
    const resume = server.pauseWrites()
    const writing = persistDraft(id, draft('edited'))
    await vi.waitFor(() => expect(server.saves).toHaveLength(1))
    const saving = commitDraft(id, async version => {
      expect(version).toBe('v1')
      server.records.delete(id)
      return 'saved'
    })
    const hiding = persistDraft(id, draft('edited'), true)
    resume()
    await writing
    expect(await saving).toBe('saved')
    expect(await hiding).toBe('skip')
    expect(heldDraft(id)).toBeNull()
    expect(server.current(id).draft).toBeNull()
    expect(server.saves).toHaveLength(1)
  })

  it('freezes the current tab if another draft wins before a file commit', async () => {
    const id = 'early'
    await openDraft(id, note(id))
    holdLocal(id, draft('typed'))
    await expect(commitDraft(id, async () => {
      throw Object.assign(new Conflict(), {conflict:'draft'})
    })).rejects.toBeInstanceOf(DraftConflictError)
    expect(heldDraft(id)?.body).toBe('typed')
    expect(draftFrozen(id)).toBe(true)
    expect(server.saves).toHaveLength(0)
  })

  it('autosaves a dirty draft and restores it after reload', async () => {
    const id = 'n-autosave'
    const opened = await openDraft(id, note(id))
    expect(opened.dirty).toBe(false)
    expect(await persistDraft(id, draft('local text'))).toBe('ok')
    expect(server.current(id).draft?.body).toBe('local text')

    resetDraftRuntime()
    const reloaded = await openDraft(id, note(id))
    expect(reloaded.body).toBe('local text')
    expect(reloaded.dirty).toBe(true)
    expect(reloaded.draftConflict).toBe(false)
    expect(await persistDraft(id, draft('local text edited'))).toBe('ok')
    expect(server.current(id).draft?.body).toBe('local text edited')
  })

  it('recovers a server draft after restart with empty local storage', async () => {
    const id = 'n-restart'
    server.records.set(id, { version: 'v-server', draft: draft('from server') })
    const view = await openDraft(id, note(id))
    expect(view.body).toBe('from server')
    expect(view.stored).toBe(true)
    expect(view.draftConflict).toBe(false)
    expect(await persistDraft(id, draft('from server plus'))).toBe('ok')
    expect(server.current(id).draft?.body).toBe('from server plus')
  })

  it('keeps both drafts after a 409 and stops later writes, clears, and hide flushes', async () => {
    const id = 'n-conflict'
    await openDraft(id, note(id))
    server.records.set(id, { version: 'v-a', draft: draft('TEXT-A') })

    expect(await persistDraft(id, draft('TEXT-B'))).toBe('stale')
    expect(draftFrozen(id)).toBe(true)
    expect(heldDraft(id)?.body).toBe('TEXT-B')
    expect(server.current(id).draft?.body).toBe('TEXT-A')

    const writes = server.saves.length
    expect(await persistDraft(id, draft('TEXT-B2'))).toBe('skip')
    expect(await persistDraft(id, draft('TEXT-B2'), true)).toBe('skip')
    expect(await clearServerDraft(id)).toBe('skip')
    expect(server.saves.length).toBe(writes)
    expect(server.current(id).draft?.body).toBe('TEXT-A')
    expect(heldDraft(id)?.body).toBe('TEXT-B2')
  })

  it('does not adopt a fresh server version for stale local data after reload', async () => {
    const id = 'n-reload'
    await openDraft(id, note(id))
    holdLocal(id, draft('TEXT-B'))
    server.records.set(id, { version: 'v-a', draft: draft('TEXT-A') })

    resetDraftRuntime()
    const view = await openDraft(id, note(id))
    expect(view.body).toBe('TEXT-B')
    expect(view.draftConflict).toBe(true)
    expect(draftFrozen(id)).toBe(true)

    expect(await persistDraft(id, draft('TEXT-B'))).toBe('skip')
    expect(server.saves).toEqual([])
    expect(server.current(id)).toEqual({ version: 'v-a', draft: draft('TEXT-A') })
  })

  it('recovers the server draft only after an explicit choice', async () => {
    const id = 'n-recover'
    await openDraft(id, note(id))
    server.records.set(id, { version: 'v-a', draft: draft('TEXT-A') })
    expect(await persistDraft(id, draft('TEXT-B'))).toBe('stale')

    const view = await recoverServerDraft(id, note(id))
    expect(view.body).toBe('TEXT-A')
    expect(view.draftConflict).toBe(false)
    expect(draftFrozen(id)).toBe(false)
    expect(heldDraft(id)?.body).toBe('TEXT-A')
    expect(await persistDraft(id, draft('TEXT-A edited'))).toBe('ok')
    expect(server.current(id).draft?.body).toBe('TEXT-A edited')
  })

  it('keeps the server draft when the local copy is released for a separate note', async () => {
    const id = 'n-copy'
    await openDraft(id, note(id))
    server.records.set(id, { version: 'v-a', draft: draft('TEXT-A') })
    expect(await persistDraft(id, draft('TEXT-B'))).toBe('stale')
    releaseLocalDraft(id)
    expect(heldDraft(id)).toBeNull()
    expect(server.current(id).draft?.body).toBe('TEXT-A')
    expect(server.saves.filter(item => item.draft === null)).toEqual([])
  })

  it('does not write after a failed load, even if local text exists', async () => {
    const id = 'n-load-fail'
    holdLocal(id, draft('TEXT-B'))
    server.failLoad = true
    const view = await openDraft(id, note(id))
    expect(view.body).toBe('TEXT-B')
    expect(view.loadError).toBe('load failed')
    expect(await persistDraft(id, draft('TEXT-B'))).toBe('skip')
    expect(server.saves).toEqual([])
    await expect(flushPendingDrafts()).rejects.toThrow('Draft load failed')
  })

  it('keeps unsent typing when an earlier write finishes before the next debounce', async () => {
    const id = 'typed-ahead'
    await openDraft(id, note(id))
    const resume = server.pauseWrites()
    const pending = persistDraft(id, draft('one'))
    await vi.waitFor(() => expect(server.saves).toHaveLength(1))
    holdLocal(id, draft('one two'))
    resume()
    expect(await pending).toBe('skip')
    expect(heldDraft(id)).toMatchObject({body: 'one two', version: 'v1'})
    resetDraftRuntime()
    expect(await openDraft(id, note(id))).toMatchObject({body: 'one two', stored: false, draftConflict: false})
    await flushPendingDrafts()
    expect(server.current(id).draft?.body).toBe('one two')
  })

  it('keeps typing during a clear and uses its new version', async () => {
    const id = 'clear-ahead'
    await openDraft(id, note(id))
    await persistDraft(id, draft('first edit'))
    const resume = server.pauseWrites()
    const pending = clearServerDraft(id)
    await vi.waitFor(() => expect(server.saves).toHaveLength(2))
    holdLocal(id, draft('second edit', {revision:'r2'}))
    resume()
    await pending
    expect(heldDraft(id)).toMatchObject({body: 'second edit', version: ''})
    await flushPendingDrafts()
    expect(server.current(id).draft?.body).toBe('second edit')
  })

  it('requires a retry after a failed load and never clears an unseen draft', async () => {
    const id = 'retry'
    server.records.set(id, {version:'v-other', draft:draft('from another window')})
    server.failLoad = true
    await openDraft(id, note(id))
    holdLocal(id, draft('local only'))
    await expect(clearServerDraft(id)).rejects.toThrow('Retry loading')
    expect(heldDraft(id)?.body).toBe('local only')
    server.failLoad = false
    expect(await openDraft(id, note(id))).toMatchObject({body:'local only', draftConflict:true})
    expect(server.current(id).draft?.body).toBe('from another window')
    releaseLocalDraft(id)
    await flushPendingDrafts()
    expect(server.saves).toHaveLength(0)
  })

  it('skips superseded and duplicate writes, including on hide and backup', async () => {
    const id = 'dedup'
    await openDraft(id, note(id))
    const earlier = persistDraft(id, draft('obsolete'))
    const latest = persistDraft(id, draft('latest'))
    expect(await earlier).toBe('skip')
    expect(await latest).toBe('ok')
    await persistDraft(id, draft('latest'), true)
    await flushPendingDrafts()
    expect(server.saves).toHaveLength(1)
    server.records.set(id, {version:'v-other', draft:draft('new in another window')})
    resetDraftRuntime()
    expect(await openDraft(id, note(id))).toMatchObject({body:'new in another window', stored:true, draftConflict:false})
  })

  it('flushes even when session storage is full', async () => {
    const id = 'quota'
    await openDraft(id, note(id))
    vi.spyOn(storage, 'setItem').mockImplementation(() => { throw new Error('quota') })
    holdLocal(id, draft('in memory'))
    await flushPendingDrafts()
    expect(server.current(id).draft?.body).toBe('in memory')
  })

  it('waits for an in-flight write and throws when that write conflicts', async () => {
    const id = 'n-inflight'
    await openDraft(id, note(id))
    const release = server.pauseWrites()
    const pending = persistDraft(id, draft('TEXT-B'))
    await vi.waitFor(() => expect(server.saves).toHaveLength(1))
    server.records.set(id, { version: 'v-a', draft: draft('TEXT-A') })
    const flushed = flushPendingDrafts()
    release()
    expect(await pending).toBe('stale')
    await expect(flushed).rejects.toBeInstanceOf(DraftConflictError)
    expect(server.current(id).draft?.body).toBe('TEXT-A')
  })

  it('flushes the live editor through the registered flusher before backup', async () => {
    const id = 'n-flush'
    await openDraft(id, note(id))
    registerDraftFlusher(async () => {
      const result = await persistDraft(id, draft('typed but not yet debounced'))
      if (result !== 'ok') throw new Error('flush failed')
    })
    await flushPendingDrafts()
    expect(server.current(id).draft?.body).toBe('typed but not yet debounced')
    expect(server.saves).toHaveLength(1)
  })

  it('clears a matching draft after an ordinary save', async () => {
    const id = 'n-save'
    await openDraft(id, note(id))
    expect(await persistDraft(id, draft('local text'))).toBe('ok')
    expect(await clearServerDraft(id)).toBe('ok')
    expect(server.current(id)).toEqual({ version: '', draft: null })
    expect(heldDraft(id)).toBeNull()
  })

  it('keeps the version from an in-flight write so a following clear can delete it', async () => {
    const id = 'n-clear-race'
    await openDraft(id, note(id))
    const release = server.pauseWrites()
    const pending = persistDraft(id, draft('local text'))
    await vi.waitFor(() => expect(server.saves).toHaveLength(1))
    const cleared = clearServerDraft(id)
    release()
    expect(await pending).toBe('skip')
    expect(await cleared).toBe('ok')
    expect(server.current(id)).toEqual({ version: '', draft: null })
  })

  it('flushes held local drafts before backup even if the editor has not flushed yet', async () => {
    const id = 'n-held'
    await openDraft(id, note(id))
    holdLocal(id, draft('held locally'))
    await flushPendingDrafts()
    expect(server.current(id).draft?.body).toBe('held locally')
  })

  it('refuses to flush a conflicted local draft over the server copy after reload', async () => {
    const id = 'n-flush-conflict'
    await openDraft(id, note(id))
    holdLocal(id, draft('TEXT-B'))
    server.records.set(id, { version: 'v-a', draft: draft('TEXT-A') })
    resetDraftRuntime()
    await expect(flushPendingDrafts()).rejects.toBeInstanceOf(DraftConflictError)
    expect(server.current(id).draft?.body).toBe('TEXT-A')
    expect(heldDraft(id)?.body).toBe('TEXT-B')
  })
})
