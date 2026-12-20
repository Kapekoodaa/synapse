import {useEffect, useMemo, useRef, useState} from 'react'
import {Check, Copy, FileText, Link2, Pencil, Play, RotateCcw, Save, Trash2} from 'lucide-react'
import type {Kind, Note} from '../../../packages/shared/src/model'
import {api, ApiError} from './api'
import {Editor} from './Editor'
import {parseLinks} from '../../../packages/shared/src/links'
import {indexNotes, lookupNote} from './network'

type Draft = {body: string; kind: Kind; done: boolean; revision: string}
const draftKey = (id: string) => 'synapse.draft.' + id
const withMd = (path: string) => path.endsWith('.md') ? path : path + '.md'

function readDraft(id: string): Draft | null {
  try {
    const raw = sessionStorage.getItem(draftKey(id))
    return raw ? JSON.parse(raw) as Draft : null
  } catch {
    return null
  }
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
  useEffect(() => heading.current?.focus({preventScroll:true}), [note.id])
  const [draft] = useState(() => readDraft(note.id))
  const restored = !!draft && (draft.body !== note.body || draft.kind !== note.kind || draft.done !== !!note.done)
  const [body, setBody] = useState(restored && draft ? draft.body : note.body)
  const [kind, setKind] = useState<Kind>(restored && draft ? draft.kind : note.kind)
  const [done, setDone] = useState(restored && draft ? draft.done : !!note.done)
  const [revision, setRevision] = useState(restored && draft ? draft.revision : note.revision)
  const [dirty, setDirty] = useState(restored)
  const [conflict, setConflict] = useState(restored && !!draft && draft.revision !== note.revision)
  const [busy, setBusy] = useState(false)
  const [renaming, setRenaming] = useState(false)
  const [path, setPath] = useState(note.path)

  const fail = (e: unknown) => onError(e instanceof Error ? e.message : 'Request failed')
  const conflicted = (e: unknown) => e instanceof ApiError && (e.status === 409 || /revision|conflict/i.test(e.message))

  useEffect(() => {
    if (!dirty) {
      if (busy) return
      setBody(note.body)
      setKind(note.kind)
      setDone(!!note.done)
      setRevision(note.revision)
      setPath(note.path)
      setConflict(false)
      return
    }
    if (note.revision !== revision) setConflict(true)
  }, [note, dirty, revision, busy])

  useEffect(() => {
    if (!dirty) sessionStorage.removeItem(draftKey(note.id))
    else sessionStorage.setItem(draftKey(note.id), JSON.stringify({body, kind, done, revision}))
  }, [dirty, body, kind, done, revision, note.id])

  const apply = (next: Note) => {
    setBody(next.body)
    setKind(next.kind)
    setDone(!!next.done)
    setRevision(next.revision)
    setPath(next.path)
    setDirty(false)
    setConflict(false)
    setRenaming(false)
    sessionStorage.removeItem(draftKey(note.id))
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
      sessionStorage.removeItem(draftKey(note.id))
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
      sessionStorage.removeItem(draftKey(note.id))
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

  return (
    <div className="note-pane" onKeyDown={e => {
      if (!e.defaultPrevented && dirty && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault()
        void save()
      }
    }}>
      <header className="note-head">
        <div className="eyebrow">{kind}{dirty ? ' · unsaved' : ''}</div>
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
            <input aria-label="New path" value={path} onChange={e => setPath(e.target.value)} onKeyDown={e => {if (e.key === 'Enter') void rename()}} />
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
          <button className="icon" title="Rename" aria-label="Rename" disabled={busy} onClick={() => setRenaming(true)}><Pencil size={16} /></button>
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
        <Editor value={body} links={suggestions} readOnly={busy} onSave={()=>{if(dirty&&!busy)void save()}} onLink={target=>{
          const dest=lookupNote(index,target,note)
          if(dest)onOpen(dest.id)
          else onError('No unique note found for '+target)
        }} onChange={value => mark({body: value})} />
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
