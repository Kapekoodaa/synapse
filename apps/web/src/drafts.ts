import type {Draft, DraftRecord, Kind, Note} from '../../../packages/shared/src/model'
import {matchesNote} from '../../../packages/shared/src/model'
import {api} from './api'

export type DraftView = {
  body: string
  kind: Kind
  done: boolean
  revision: string
  dirty: boolean
  stored: boolean
  fileConflict: boolean
  draftConflict: boolean
  loadError: string | null
}

type LocalRecord = Draft & {version: string; conflict: boolean; stored: boolean}

export class DraftConflictError extends Error {
  readonly id: string
  constructor(id: string) {
    super('This draft changed in another window.')
    this.name = 'DraftConflictError'
    this.id = id
  }
}

const draftKey = (id: string) => 'synapse.draft.' + id
const memory = new Map<string, LocalRecord | null>()
const queues = new Map<string, Promise<void>>()
const versions = new Map<string, string>()
const gens = new Map<string, number>()
const frozen = new Set<string>()
const loaded = new Set<string>()
const loadFailed = new Set<string>()
const failures = new Map<string, unknown>()
let flusher: (() => Promise<void>) | null = null

function isKind(value: unknown): value is Kind {
  return value === 'note' || value === 'task' || value === 'memory'
}

function isConflict(error: unknown): boolean {
  return !!error && typeof error === 'object' && 'status' in error && error.status === 409
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'Request failed'
}

function sameDraft(a: Draft, b: Draft): boolean {
  return a.body === b.body && a.kind === b.kind && a.done === b.done && a.revision === b.revision
}

function asDraft(record: Draft): Draft {
  return {body: record.body, kind: record.kind, done: record.done, revision: record.revision}
}

function parseLocal(raw: string | null): LocalRecord | null {
  if (!raw) return null
  try {
    const value = JSON.parse(raw) as Partial<LocalRecord>
    if (typeof value.body !== 'string' || !isKind(value.kind) || typeof value.done !== 'boolean' || typeof value.revision !== 'string') return null
    return {
      body: value.body,
      kind: value.kind,
      done: value.done,
      revision: value.revision,
      version: typeof value.version === 'string' ? value.version : '',
      conflict: value.conflict === true,
      stored: value.stored === true
    }
  } catch {
    return null
  }
}

function readLocal(id: string): LocalRecord | null {
  if (memory.has(id)) return memory.get(id) ?? null
  try {
    return parseLocal(sessionStorage.getItem(draftKey(id)))
  } catch {
    return null
  }
}

function writeLocal(id: string, record: LocalRecord | null) {
  try {
    if (record) sessionStorage.setItem(draftKey(id), JSON.stringify(record))
    else sessionStorage.removeItem(draftKey(id))
    memory.delete(id)
  } catch {
    // Keep unsent edits available to the backup and navigation flushers even at quota.
    memory.set(id, record)
  }
}

function storedIds(): string[] {
  const prefix = 'synapse.draft.'
  const ids = new Set(memory.keys())
  try {
    for (let i = 0; i < sessionStorage.length; i++) {
      const key = sessionStorage.key(i)
      if (key?.startsWith(prefix)) ids.add(key.slice(prefix.length))
    }
  } catch { /* private mode */ }
  return [...ids]
}

function gen(id: string) {
  return gens.get(id) ?? 0
}

function bump(id: string) {
  gens.set(id, gen(id) + 1)
}

function enqueue<T>(id: string, task: () => Promise<T>): Promise<T> {
  const prev = queues.get(id) ?? Promise.resolve()
  const run = prev.then(task, task)
  const settle = () => { if (queues.get(id) === pending) queues.delete(id) }
  const pending = run.then(settle, settle)
  queues.set(id, pending)
  return run
}

function freeze(id: string) {
  frozen.add(id)
  bump(id)
  const local = readLocal(id)
  if (local) writeLocal(id, {...local, conflict: true, version: versions.get(id) ?? local.version})
}

function viewFrom(note: Note, draft: Draft | null, stored: boolean, draftConflict: boolean, loadError: string | null): DraftView {
  if (!draft) {
    return {
      body: note.body,
      kind: note.kind,
      done: !!note.done,
      revision: note.revision,
      dirty: false,
      stored: false,
      fileConflict: false,
      draftConflict,
      loadError
    }
  }
  return {
    body: draft.body,
    kind: draft.kind,
    done: draft.done,
    revision: draft.revision,
    dirty: true,
    stored,
    fileConflict: draft.revision !== note.revision,
    draftConflict,
    loadError
  }
}

function useful(draft: Draft | null, note: Note): Draft | null {
  return draft && !matchesNote(draft, note) ? draft : null
}

async function upgradeLocalBase(local: LocalRecord, note: Note) {
  // Pre-upgrade tabs may have unsent edits with only a Markdown hash.
  if (local.revision === note.revision || !/^[a-f0-9]{64}$/.test(local.revision) ||
      local.kind !== note.kind || local.done !== !!note.done || !globalThis.crypto?.subtle) return
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(note.body))
  const base = Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('')
  if (base === local.revision) local.revision = note.revision
}

export function draftFrozen(id: string): boolean {
  return frozen.has(id)
}

export function holdLocal(id: string, draft: Draft) {
  const current = readLocal(id)
  if (current && sameDraft(current, draft)) return
  writeLocal(id, {...asDraft(draft), version: versions.get(id) ?? current?.version ?? '',
    conflict: frozen.has(id) || current?.conflict === true, stored: false})
}

export function releaseLocalDraft(id: string) {
  bump(id)
  frozen.delete(id)
  failures.delete(id)
  loadFailed.delete(id)
  writeLocal(id, null)
}

export function registerDraftFlusher(next: (() => Promise<void>) | null): () => void {
  flusher = next
  return () => {
    if (flusher === next) flusher = null
  }
}

export function resetDraftRuntime() {
  queues.clear()
  versions.clear()
  gens.clear()
  frozen.clear()
  loaded.clear()
  loadFailed.clear()
  failures.clear()
  memory.clear()
  flusher = null
}

export function openDraft(id: string, note: Note): Promise<DraftView> {
  return enqueue(id, async () => {
    const local = readLocal(id)
    if (local) await upgradeLocalBase(local, note)
    let rec: DraftRecord
    try {
      rec = await api<DraftRecord>('drafts/' + id)
    } catch (error) {
      loadFailed.add(id)
      loaded.delete(id)
      const localDraft = local?.stored ? useful(local, note) : local
      if (localDraft) {
        versions.set(id, local?.version ?? '')
        return viewFrom(note, localDraft, false, local?.conflict === true, errorMessage(error))
      }
      return viewFrom(note, null, false, false, errorMessage(error))
    }

    loadFailed.delete(id)
    loaded.add(id)
    failures.delete(id)

    // A mirrored draft has no outstanding edits. Another tab may have saved
    // or cleared it in the meantime, so prefer the current server record.
    const serverDraft = useful(rec.draft, note)
    // Returning to the file text can itself be the newest unsent change.
    const localDraft = local?.stored && !local.conflict ? null : serverDraft ? local : useful(local, note)
    const localVersion = local?.version ?? ''

    const identical = !!(localDraft && rec.draft && sameDraft(localDraft, rec.draft))
    if (localDraft && !identical && (local?.conflict || localVersion !== rec.version)) {
      versions.set(id, localVersion)
      freeze(id)
      return viewFrom(note, localDraft, false, true, null)
    }

    versions.set(id, rec.version)
    frozen.delete(id)
    const draft = localDraft ?? serverDraft
    const stored = localDraft ? identical : !!serverDraft
    writeLocal(id, draft ? {...asDraft(draft), version: rec.version, conflict: false, stored} : null)
    return viewFrom(note, draft, stored, false, null)
  })
}

async function writeRecord(id: string, draft: Draft | null, tokenGen: number, hide: boolean): Promise<'ok' | 'skip' | 'stale'> {
  if (tokenGen !== gen(id) || frozen.has(id) || loadFailed.has(id) || !loaded.has(id)) return 'skip'
  const version = versions.get(id) ?? ''
  const before = readLocal(id)
  if (draft && (!before || !sameDraft(before, draft))) return 'skip'
  if (draft && before?.stored && before.version === version) return 'ok'
  try {
    const rec = await api<DraftRecord>('drafts/' + id, {version, draft}, {keepalive: hide})
    versions.set(id, rec.version)
    failures.delete(id)
    if (tokenGen !== gen(id) || frozen.has(id)) return 'skip'
    // A response acknowledges only the posted text. Preserve typing during
    // either a save or a clear and advance its base for the next write.
    const latest = readLocal(id)
    if (latest) {
      const stored = !!draft && sameDraft(latest, draft)
      writeLocal(id, {...latest, version: rec.version, stored})
      if (!stored) return 'skip'
    }
    return 'ok'
  } catch (error) {
    if (isConflict(error)) {
      freeze(id)
      failures.delete(id)
      return 'stale'
    }
    failures.set(id, error)
    throw error
  }
}

export function persistDraft(id: string, draft: Draft, hide = false): Promise<'ok' | 'skip' | 'stale'> {
  holdLocal(id, draft)
  const tokenGen = gen(id)
  return enqueue(id, () => writeRecord(id, draft, tokenGen, hide))
}

// File save, rename and trash consume the draft on the server. Serialize them
// with autosaves and invalidate any old debounce/unmount writes on success.
export function commitDraft<T>(id: string, submit: (version: string) => Promise<T>): Promise<T> {
  const before = readLocal(id)
  return enqueue(id, async () => {
    if (frozen.has(id)) throw new DraftConflictError(id)
    if (!loaded.has(id)) throw new Error('Retry loading the draft before saving.')
    try {
      const result = await submit(versions.get(id) ?? '')
      bump(id)
      versions.set(id, '')
      failures.delete(id)
      const latest = readLocal(id)
      if (latest && (!before || !sameDraft(latest, before))) {
        writeLocal(id, {...latest, version:'', stored:false})
      } else writeLocal(id, null)
      return result
    } catch (error) {
      if (error instanceof Error && 'conflict' in error && error.conflict === 'draft') {
        freeze(id)
        throw new DraftConflictError(id)
      }
      throw error
    }
  })
}

export function clearServerDraft(id: string): Promise<'ok' | 'skip' | 'stale'> {
  if (frozen.has(id)) return Promise.resolve('skip')
  if (loadFailed.has(id) || !loaded.has(id)) return Promise.reject(new Error('Retry loading the draft before saving.'))
  bump(id)
  writeLocal(id, null)
  const tokenGen = gen(id)
  return enqueue(id, () => writeRecord(id, null, tokenGen, false))
}

export function recoverServerDraft(id: string, note: Note): Promise<DraftView> {
  return enqueue(id, async () => {
    const rec = await api<DraftRecord>('drafts/' + id)
    loadFailed.delete(id)
    loaded.add(id)
    failures.delete(id)
    versions.set(id, rec.version)
    frozen.delete(id)
    const serverDraft = useful(rec.draft, note)
    if (serverDraft) writeLocal(id, {...asDraft(serverDraft), version: rec.version, conflict: false, stored: true})
    else writeLocal(id, null)
    return viewFrom(note, serverDraft, !!serverDraft, false, null)
  })
}

async function awaitQueues() {
  const pending = [...queues.values()]
  await Promise.all(pending)
}

async function flushHeldDrafts() {
  for (const id of storedIds()) {
    const local = readLocal(id)
    if (!local) continue
    if (local.conflict || frozen.has(id)) {
      freeze(id)
      continue
    }
    if (loadFailed.has(id) || local.stored) continue
    if (!versions.has(id)) versions.set(id, local.version)
    loaded.add(id)
    const result = await persistDraft(id, asDraft(local))
    if (result === 'stale') throw new DraftConflictError(id)
  }
}

export async function flushPendingDrafts(): Promise<void> {
  await awaitQueues()
  if (flusher) await flusher()
  await flushHeldDrafts()
  await awaitQueues()
  if ([...loadFailed].some(id => readLocal(id))) throw new Error('Draft load failed')
  const conflicted = [...frozen][0]
  if (conflicted) throw new DraftConflictError(conflicted)
  const failed = [...failures.values()][0]
  if (failed) throw failed instanceof Error ? failed : new Error('Draft save failed')
}
