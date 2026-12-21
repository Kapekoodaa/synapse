import {useEffect, useMemo, useRef, useState} from 'react'
import {Check, Copy, FileText, Link2, Pencil, Play, RotateCcw, Save, Trash2} from 'lucide-react'
import type {Draft, DraftRecord, Kind, Note} from '../../../packages/shared/src/model'
import {api, ApiError, token} from './api'
import {lazy,Suspense} from 'react'
const Editor = lazy(()=>import('./Editor').then(m=>({default:m.Editor})))
import {parseLinks} from '../../../packages/shared/src/links'
import {indexNotes, lookupNote} from './network'

type Snap = {id: string; body: string; kind: Kind; done: boolean; revision: string; dirty: boolean}

const draftKey = (id: string) => 'synapse.draft.' + id
const withMd = (path: string) => path.endsWith('.md') ? path : path + '.md'
const queues = new Map<string, Promise<void>>()
const versions = new Map<string, string>()
const gens = new Map<string, number>()

const sameFile = (draft: Draft, note: Note) =>
  draft.body === note.body && draft.kind === note.kind && draft.done === !!note.done

function readLocal(id: string): Draft | null {
  try {
    const raw = sessionStorage.getItem(draftKey(id))
    return raw ? JSON.parse(raw) as Draft : null
  } catch {
    return null
  }
}

function writeLocal(id: string, draft: Draft | null) {
  try {
    if (draft) sessionStorage.setItem(draftKey(id), JSON.stringify(draft))
    else sessionStorage.removeItem(draftKey(id))
  } catch {
    /* quota or private mode */
  }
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
  queues.set(id, run.then(() => undefined, () => undefined))
  return run
}

function pickDraft(server: Draft | null, local: Draft | null, note: Note): Draft | null {
  const draft = local && !sameFile(local, note) ? local : server
  return draft && !sameFile(draft, note) ? draft : null
}

function loadRecord(id: string) {
  return enqueue(id, async () => {
    const rec = await api<DraftRecord>('drafts/' + id)
    versions.set(id, rec.version)
    return rec
  })
}

async function saveRecord(id: string, draft: Draft | null, tokenGen: number, hide = false) {
  if (tokenGen !== gen(id)) return 'skip' as const
  const payload = {version: versions.get(id) ?? '', draft}
  if (hide) {
    const response = await fetch('/api/drafts/' + id, {
      method: 'POST',
      keepalive: true,
      headers: {Authorization: 'Bearer ' + token, 'content-type': 'application/json'},
      body: JSON.stringify(payload)
    })
    const data = await response.json() as {error?: string; version?: string}
    if (response.status === 409) return 'stale' as const
    if (!response.ok) throw new ApiError(data.error || 'Request failed', response.status)
    if (data.version) versions.set(id, data.version)
    return 'ok' as const
  }
  try {
    const rec = await api<DraftRecord>('drafts/' + id, payload)
    if (tokenGen !== gen(id)) return 'skip' as const
    versions.set(id, rec.version)
    return 'ok' as const
  } catch (e) {
    if (e instanceof ApiError && e.status === 409) return 'stale' as const
    throw e
  }
}

function staleDraft() {
  alert('This draft changed on the server and was not overwritten.')
}

export function NotePane({note, notes, onOpen, onGone, onError, onRun, onSaved}: {
  note: Note
  notes: Note[]
  onSaved: (next: Note, copy?: boolean) => void
  onOpen: (id: string) => void
  onGone: () => void
  onError: (s: string) => void
  onRun: (ids: string[]) => void
}) {
  const heading = useRef<HTMLHeadingElement>(null)
  const snap = useRef<Snap>({id: note.id, body: note.body, kind: note.kind, done: !!note.done, revision: note.revision, dirty: false})
  const alive = useRef(true)
  const noteRef = useRef(note)
  noteRef.current = note
  const [ready, setReady] = useState(false)
  const [body, setBody] = useState(note.body)
  const [kind, setKind] = useState<Kind>(note.kind)
  const [done, setDone] = useState(!!note.done)
  const [revision, setRevision] = useState(note.revision)
  const [dirty, setDirty] = useState(false)
  const [stored, setStored] = useState(false)
  const [conflict, setConflict] = useState(false)
  const [busy, setBusy] = useState(false)
  const [renaming, setRenaming] = useState(false)
  const [path, setPath] = useState(note.path)
  snap.current = {id: note.id, body, kind, done, revision, dirty}

  const fail = (e: unknown) => onError(e instanceof Error ? e.message : 'Request failed')
  const conflicted = (e: unknown) => e instanceof ApiError && (e.status === 409 || /revision|conflict/i.test(e.message))

  const persist = (id: string, draft: Draft | null, hide = false) => {
    const tokenGen = gen(id)
    return enqueue(id, async () => {
      try {
        const result = await saveRecord(id, draft, tokenGen, hide)
        if (result === 'stale') staleDraft()
        if (result === 'ok' && alive.current && snap.current.id === id) setStored(!!draft)
      } catch (e) {
        fail(e)
      }
    })
  }

  const flush = (id: string, hide = false) => {
    const cur = snap.current
    if (cur.id !== id || !cur.dirty) return
    const draft = {body: cur.body, kind: cur.kind, done: cur.done, revision: cur.revision}
    writeLocal(id, draft)
    void persist(id, draft, hide)
  }

  const clearDraft = (id: string) => {
    bump(id)
    writeLocal(id, null)
    snap.current = {...snap.current, id, dirty: false}
    if (alive.current) setStored(false)
    void persist(id, null)
  }

  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])

  useEffect(() => heading.current?.focus({preventScroll: true}), [note.id, ready])

  useEffect(() => {
    let live = true
    const id = note.id
    const local = readLocal(id)
    setReady(false)
    setStored(false)
    void (async () => {
      let server: Draft | null = null
      try {
        server = (await loadRecord(id)).draft
      } catch (e) {
        fail(e)
      }
      if (!live) return
      const current = noteRef.current
      const draft = pickDraft(server, local, current)
      if (draft) {
        setBody(draft.body)
        setKind(draft.kind)
        setDone(draft.done)
        setRevision(draft.revision)
        setDirty(true)
        setStored(!!server && !sameFile(server, current))
        setConflict(draft.revision !== current.revision)
      } else {
        setBody(current.body)
        setKind(current.kind)
        setDone(!!current.done)
        setRevision(current.revision)
        setDirty(false)
        setStored(false)
        setConflict(false)
      }
      setPath(current.path)
      setRenaming(false)
      setReady(true)
    })()
    return () => {
      live = false
      flush(id)
    }
  }, [note.id])

  useEffect(() => {
    if (!ready) return
    if (!dirty) {
      if (busy) return
      setBody(note.body)
      setKind(note.kind)
      setDone(!!note.done)
      setRevision(note.revision)
      setConflict(false)
      return
    }
    if (note.revision !== revision) setConflict(true)
  }, [note, dirty, revision, busy, ready])

  useEffect(() => {
    if (!ready) return
    if (!dirty) writeLocal(note.id, null)
    else writeLocal(note.id, {body, kind, done, revision})
  }, [dirty, body, kind, done, revision, note.id, ready])

  useEffect(() => {
    if (!ready || !dirty) return
    const timer = window.setTimeout(() => flush(note.id), 250)
    return () => window.clearTimeout(timer)
  }, [ready, dirty, body, kind, done, revision, note.id])

  useEffect(() => {
    const onHide = () => flush(note.id, true)
    window.addEventListener('pagehide', onHide)
    return () => window.removeEventListener('pagehide', onHide)
  }, [note.id])

  const apply = (next: Note) => {
    setBody(next.body)
    setKind(next.kind)
    setDone(!!next.done)
    setRevision(next.revision)
    setPath(next.path)
    setDirty(false)
    setConflict(false)
    setRenaming(false)
    clearDraft(note.id)
  }

  const mark = (next: {body?: string; kind?: Kind; done?: boolean}) => {
    if (next.body !== undefined) setBody(next.body)
    if (next.kind !== undefined) setKind(next.kind)
    if (next.done !== undefined) setDone(next.done)
    setDirty(true)
  }

  const save = async (): Promise<Note | null> => {
    if (busy) return null
    setBusy(true)
    try {
      const next = await api<Note>('notes/' + note.id, {revision, body, kind, done})
      onSaved(next)
      apply(next)
      return next
    } catch (e) {
      if (conflicted(e)) setConflict(true)
      else fail(e)
      return null
    } finally {
      setBusy(false)
    }
  }

  const rename = async () => {
    const nextPath = withMd(path.trim())
    if (!nextPath || nextPath === '.md') return
    let rev = revision
    if (dirty) {
      const saved = await save()
      if (!saved) return
      rev = saved.revision
    }
    if (nextPath === note.path) {
      setRenaming(false)
      return
    }
    setBusy(true)
    try {
      const next = await api<Note>('notes/' + note.id + '/rename', {path: nextPath, revision: rev})
      onSaved(next)
      apply(next)
    } catch (e) {
      if (conflicted(e)) setConflict(true)
      else fail(e)
    } finally {
      setBusy(false)
    }
  }

  const trash = async () => {
    if (!confirm(dirty ? 'Discard unsaved edits and move this note to trash?' : 'Move this note to trash?')) return
    setBusy(true)
    try {
      await api('notes/' + note.id + '/trash', {revision})
      clearDraft(note.id)
      onGone()
    } catch (e) {
      if (conflicted(e)) setConflict(true)
      else fail(e)
    } finally {
      setBusy(false)
    }
  }

  const copy = async () => {
    setBusy(true)
    try {
      const next = await api<Note>('notes', {
        projectId: note.projectId,
        path: withMd(note.path.replace(/\.md$/, '') + ' copy'),
        body,
        kind
      })
      clearDraft(note.id)
      onSaved(next, true)
    } catch (e) {
      fail(e)
    } finally {
      setBusy(false)
    }
  }

  const run = async () => {
    if (dirty) {
      const saved = await save()
      if (!saved) return
    }
    onRun([note.id])
  }

  const index = useMemo(() => indexNotes(notes), [notes])
  const suggestions = useMemo(() => notes.map(n=>n.path.slice(0,-3)), [notes])
  const outgoing = useMemo(() => parseLinks(body), [body])
  const backlinks = useMemo(() => notes.filter(n => n.id !== note.id && parseLinks(n.body).some(link => lookupNote(index, link.target, n)?.id === note.id)), [notes, index, note.id])

  if (!ready) {
    return (
      <div className="note-pane">
        <div className="muted">Loading…</div>
      </div>
    )
  }

  return (
    <div className="note-pane" onKeyDown={e => {
      if (!e.defaultPrevented && dirty && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault()
        void save()
      }
    }}>
      <header className="note-head">
        <div className="eyebrow">{kind}{dirty ? ' · unsaved' : ''}{stored ? ' · draft stored' : ''}</div>
        <div className="row">
          <FileText size={18} />
          <h2 className="note-title" tabIndex={-1} ref={heading}>{note.title}</h2>
          <span className="spacer" />
          <select aria-label="Note type" value={kind} onChange={e => mark({kind: e.target.value as Kind})} disabled={busy}>
            <option value="note">note</option>
            <option value="task">task</option>
            <option value="memory">memory</option>
          </select>
        </div>
        {renaming ? (
          <div className="row">
            <input aria-label="New path" value={path} onChange={e => setPath(e.target.value)} onKeyDown={e => {if (e.key === 'Enter' && !e.nativeEvent.isComposing && !busy) void rename()}} />
            <button className="btn primary sm" disabled={busy} onClick={() => void rename()}>Rename</button>
            <button className="btn ghost sm" onClick={() => {setPath(note.path); setRenaming(false)}}>Cancel</button>
          </div>
        ) : <div className="muted note-path">{note.path}</div>}
        <div className="row note-toolbar">
          {kind === 'task' && (
            <button className={'btn sm ' + (done ? 'primary' : 'ghost')} disabled={busy} onClick={() => mark({done: !done})}>
              <Check size={14} />{done ? 'Done' : 'Mark done'}
            </button>
          )}
          <button className="btn primary sm" disabled={busy || !dirty} onClick={() => void save()}><Save size={14} />Save</button>
          <button className="btn sm" disabled={busy} onClick={() => void run()}><Play size={14} />Run</button>
          <button className="icon" title="Rename" aria-label="Rename" disabled={busy} onClick={() => {setPath(note.path); setRenaming(true)}}><Pencil size={16} /></button>
          <button className="icon" title="Move to trash" aria-label="Move to trash" disabled={busy} onClick={() => void trash()}><Trash2 size={16} /></button>
        </div>
      </header>
      {conflict && (
        <div className="note-conflict error">
          This note changed on the server. Your draft is still here.
          <div className="row">
            <button className="btn sm" disabled={busy} onClick={() => apply(note)}><RotateCcw size={14} />Reload latest</button>
            <button className="btn sm" disabled={busy} onClick={() => void copy()}><Copy size={14} />Save draft as new copy</button>
          </div>
        </div>
      )}
      <div className="note-editor">
        <Suspense fallback={<div className="empty">Loading editor…</div>}><Editor value={body} links={suggestions} readOnly={busy} onSave={()=>{if(dirty&&!busy)void save()}} onLink={target=>{
          const dest=lookupNote(index,target,note)
          if(dest)onOpen(dest.id)
          else onError('No unique note found for '+target)
        }} onChange={value => mark({body: value})} /></Suspense>
      </div>
      <aside className="note-links scroll">
        <div className="eyebrow">Backlinks</div>
        {backlinks.length ? backlinks.map(n => (
          <button key={n.id} className="btn ghost sm note-link" onClick={() => onOpen(n.id)}><Link2 size={14} />{n.title}</button>
        )) : <div className="empty">No backlinks</div>}
        <div className="eyebrow">Outgoing</div>
        {outgoing.length ? outgoing.map((link, i) => {
          const target = lookupNote(index, link.target, note)
          return target
            ? <button key={link.start + i} className="btn ghost sm note-link" onClick={() => onOpen(target.id)}><Link2 size={14} />{target.title}</button>
            : <div key={link.start + i} className="muted note-missing">{link.label} · missing</div>
        }) : <div className="empty">No outgoing links</div>}
        {note.source && <>
          <div className="eyebrow">Session source</div>
          <button className="btn ghost sm" onClick={()=>onOpen(note.source!)}>Open session</button>
        </>}
      </aside>
    </div>
  )
}
