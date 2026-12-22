import {lazy, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState} from 'react'
import {Check, Copy, FileText, Link2, Pencil, Play, RotateCcw, Save, Trash2} from 'lucide-react'
import type {Kind, Note} from '../../../packages/shared/src/model'
import {api, ApiError} from './api'
import {parseLinks} from '../../../packages/shared/src/links'
import {planRename} from '../../../packages/shared/src/rename'
import {canonicalNotePath} from '../../../packages/shared/src/paths'
import {indexNotes, lookupNote, noteLinks} from './network'
import {NotePreview} from './NotePreview'
import {resolveWikiTarget} from './notePreviewBlocks'
import './notePreview.css'
import {
  clearServerDraft,
  commitDraft,
  DraftConflictError,
  draftFrozen,
  holdLocal,
  openDraft,
  persistDraft,
  recoverServerDraft,
  registerDraftFlusher,
  releaseLocalDraft,
  type DraftView
} from './drafts'

const Editor = lazy(()=>import('./Editor').then(m=>({default:m.Editor})))

type Snap = {id: string; body: string; kind: Kind; done: boolean; revision: string; dirty: boolean}

function cleanDraft(note: Note): Snap {
  const {id, body, kind, done, revision} = note
  return {id, body, kind, done: !!done, revision, dirty:false}
}

const withMd = (path: string) => canonicalNotePath(path)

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
  const editorHost = useRef<HTMLDivElement>(null)
  const previewHost = useRef<HTMLDivElement>(null)
  const focusEditor = useRef(false)
  const [draft, setDraft] = useState(() => cleanDraft(note))
  const snap = useRef(draft)
  const {body, kind, done, revision, dirty} = draft
  // Save shortcuts and pagehide can run before React renders the next draft.
  // Keep the content and its dirty flag together for all readers.
  function replaceDraft(next: Snap) {
    snap.current = next
    setDraft(next)
  }
  const alive = useRef(true)
  const noteRef = useRef(note)
  noteRef.current = note
  const [ready, setReady] = useState(false)
  const [stored, setStored] = useState(false)
  const [conflict, setConflict] = useState(false)
  const [draftConflict, setDraftConflict] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [renaming, setRenaming] = useState(false)
  const [path, setPath] = useState(note.path)
  const [mode, setMode] = useState<'edit' | 'preview'>('edit')
  const [linksOpen, setLinksOpen] = useState(true)
  const draftConflictRef = useRef(false)
  draftConflictRef.current = draftConflict
  const readyRef = useRef(false)
  readyRef.current = ready

  const fail = (e: unknown) => onError(e instanceof Error ? e.message : 'Request failed')
  const conflicted = (e: unknown) => e instanceof ApiError && (e.status === 409 || /revision|conflict/i.test(e.message))

  const show = (view: DraftView) => {
    const {body, kind, done, revision, dirty} = view
    replaceDraft({id:note.id, body, kind, done, revision, dirty})
    setStored(view.stored)
    setConflict(view.fileConflict)
    setDraftConflict(view.draftConflict)
    setLoadError(view.loadError)
  }

  const persist = (id: string, draft: {body: string; kind: Kind; done: boolean; revision: string}, hide = false) => {
    return persistDraft(id, draft, hide).then(result => {
      if (result === 'stale' && alive.current && snap.current.id === id) {
        setDraftConflict(true)
        setStored(false)
      }
      if (result === 'ok' && alive.current && snap.current.id === id) setStored(true)
      return result
    }).catch(e => {
      fail(e)
      throw e
    })
  }

  const flush = (id: string, hide = false) => {
    const cur = snap.current
    if (cur.id !== id || !cur.dirty) return
    if (draftFrozen(id) || draftConflictRef.current) {
      holdLocal(id, {body: cur.body, kind: cur.kind, done: cur.done, revision: cur.revision})
      return
    }
    const draft = {body: cur.body, kind: cur.kind, done: cur.done, revision: cur.revision}
    void persist(id, draft, hide).catch(() => undefined)
  }

  const clearDraft = (id: string) => {
    if (draftFrozen(id) || draftConflictRef.current) return
    replaceDraft({...snap.current, id, dirty: false})
    if (alive.current) setStored(false)
    void clearServerDraft(id).then(result => {
      if (result === 'stale' && alive.current && snap.current.id === id) {
        setDraftConflict(true)
        setStored(false)
      }
    }).catch(fail)
  }

  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])

  useEffect(() => heading.current?.focus({preventScroll: true}), [note.id, ready])

  useEffect(() => {
    if (!ready || mode !== 'edit' || !focusEditor.current) return
    focusEditor.current = false
    const frame = requestAnimationFrame(() => {
      editorHost.current?.querySelector<HTMLElement>('.cm-content')?.focus({preventScroll: true})
    })
    return () => cancelAnimationFrame(frame)
  }, [mode, ready])

  useEffect(() => {
    if (!ready || mode !== 'preview') return
    previewHost.current?.focus({preventScroll: true})
  }, [mode, ready])

  useEffect(() => {
    let live = true
    const id = note.id
    setReady(false)
    setStored(false)
    setDraftConflict(false)
    void (async () => {
      const view = await openDraft(id, noteRef.current)
      if (!live) return
      const current = noteRef.current
      show(view.fileConflict || view.draftConflict || view.dirty ? view : {
        ...view,
        body: current.body,
        kind: current.kind,
        done: !!current.done,
        revision: current.revision
      })
      setPath(current.path)
      setRenaming(false)
      setReady(true)
    })()
    return () => {
      live = false
      flush(id)
    }
  }, [note.id])

  // A refresh can return a new object for the same revision just as the first
  // keystroke arrives. Never enqueue a reset for that snapshot. Apply a genuine
  // external change to a clean editor before the next input can reach it.
  useLayoutEffect(() => {
    if (!ready || draftConflict || note.revision === snap.current.revision) return
    if (snap.current.dirty) {
      setConflict(true)
      return
    }
    if (busy) return
    replaceDraft(cleanDraft(note))
    setConflict(false)
  }, [note, dirty, revision, busy, ready, draftConflict])

  useEffect(() => {
    if (ready && dirty) holdLocal(note.id, {body, kind, done, revision})
  }, [dirty, body, kind, done, revision, note.id, ready, draftConflict])

  useEffect(() => {
    if (!ready || !dirty || draftConflict) return
    const timer = window.setTimeout(() => flush(note.id), 250)
    return () => window.clearTimeout(timer)
  }, [ready, dirty, body, kind, done, revision, note.id, draftConflict])

  useEffect(() => {
    const onHide = () => flush(note.id, true)
    window.addEventListener('pagehide', onHide)
    return () => window.removeEventListener('pagehide', onHide)
  }, [note.id, draftConflict])

  useEffect(() => registerDraftFlusher(async () => {
    const cur = snap.current
    if (!readyRef.current) return
    if (draftFrozen(cur.id) || draftConflictRef.current) throw new DraftConflictError(cur.id)
    if (!cur.dirty) return
    const result = await persistDraft(cur.id, {body: cur.body, kind: cur.kind, done: cur.done, revision: cur.revision})
    if (result === 'stale') {
      if (alive.current) {
        setDraftConflict(true)
        setStored(false)
      }
      throw new DraftConflictError(cur.id)
    }
    if (result === 'ok' && alive.current) setStored(true)
  }), [])

  const apply = (next: Note) => {
    replaceDraft(cleanDraft(next))
    setPath(next.path)
    setConflict(false)
    setDraftConflict(false)
    setRenaming(false)
    setStored(false)
  }

  const mark = (next: {body?: string; kind?: Kind; done?: boolean}) => {
    replaceDraft({...snap.current, ...next, dirty:true})
    setStored(false)
  }

  const save = async (): Promise<Note | null> => {
    if (busy || draftConflict || loadError) return null
    const {body, kind, done, revision} = snap.current
    setBusy(true)
    try {
      holdLocal(note.id, {body, kind, done, revision})
      const next = await commitDraft(note.id, draftVersion =>
        api<Note>('notes/' + note.id, {revision, body, kind, done, draftVersion}))
      onSaved(next)
      apply(next)
      return next
    } catch (e) {
      if (e instanceof DraftConflictError) { setDraftConflict(true); setStored(false) }
      else if (conflicted(e)) setConflict(true)
      else fail(e)
      return null
    } finally {
      setBusy(false)
    }
  }

  const rename = async () => {
    if (busy || draftConflict || loadError) return
    const nextPath = withMd(path.trim())
    if (!nextPath || nextPath === '.md') return
    let current = {...note, revision}
    if (dirty) {
      const saved = await save()
      if (!saved) return
      current = saved
    }
    if (nextPath === note.path) {
      setRenaming(false)
      return
    }
    setBusy(true)
    try {
      const edits = planRename(notes.map(n => n.id === current.id ? current : n), current.id, nextPath)
      if (edits.length) {
        const files = edits.slice(0, 8).map(e => e.path).join('\n')
        const more = edits.length > 8 ? '\nAnd ' + (edits.length - 8) + ' more' : ''
        if (!confirm('Rename ' + current.path + ' → ' + nextPath + ' and update wiki links in ' +
          edits.length + (edits.length === 1 ? ' file?' : ' files?') + '\n\n' + files + more)) return
      }
      const links = edits.map(({id, revision}) => ({id, revision}))
      const next = await commitDraft(note.id, () =>
        api<Note>('notes/' + note.id + '/rename', {path: nextPath, revision: current.revision, links}))
      onSaved(next)
      apply(next)
    } catch (e) {
      fail(e)
    } finally {
      setBusy(false)
    }
  }

  const trash = async () => {
    if (draftConflict || loadError) return
    if (!confirm(dirty ? 'Discard unsaved edits and move this note to trash?' : 'Move this note to trash?')) return
    setBusy(true)
    try {
      await commitDraft(note.id, draftVersion => api('notes/' + note.id + '/trash', {revision,draftVersion}))
      snap.current = {...snap.current, dirty:false}
      onGone()
    } catch (e) {
      if (e instanceof DraftConflictError) { setDraftConflict(true); setStored(false) }
      else if (conflicted(e)) setConflict(true)
      else fail(e)
    } finally {
      setBusy(false)
    }
  }

  const copy = async () => {
    setBusy(true)
    try {
      const base = note.path.replace(/\.md$/i, '') + ' copy'
      const taken = new Set(notes.map(item => item.path.toLowerCase()))
      let copyPath = withMd(base)
      for (let i = 2; taken.has(copyPath.toLowerCase()); i++) copyPath = withMd(base + ' ' + i)
      const next = await api<Note>('notes', {
        projectId: note.projectId,
        path: copyPath,
        body,
        kind,
        done
      })
      if (draftConflict || loadError) {
        draftConflictRef.current = false
        replaceDraft({...snap.current, dirty: false})
        setDraftConflict(false)
        releaseLocalDraft(note.id)
      } else clearDraft(note.id)
      onSaved(next, true)
    } catch (e) {
      fail(e)
    } finally {
      setBusy(false)
    }
  }

  const recover = async () => {
    setBusy(true)
    try {
      const view = loadError
        ? await openDraft(note.id, noteRef.current)
        : await recoverServerDraft(note.id, noteRef.current)
      show(view)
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
  const backlinks = useMemo(() => notes.filter(n => n.id !== note.id && noteLinks(n).some(link => lookupNote(index, link.target, n)?.id === note.id)), [notes, index, note.id])
  const locked = busy || draftConflict || !!loadError
  const errored = !!loadError || draftConflict || conflict
  const status = [
    loadError ? 'draft error' : errored ? 'conflict' : '',
    busy ? 'saving' : '',
    dirty ? 'unsaved' : '',
    stored && !busy ? 'draft stored' : ''
  ].filter(Boolean).join(' · ')
  const showEdit = () => {
    focusEditor.current = true
    setMode('edit')
  }
  const openWiki = (target: string) => {
    const hit = resolveWikiTarget(index, target, note)
    if (hit.status === 'resolved') onOpen(hit.note.id)
    else if (hit.status === 'ambiguous') onError('Multiple notes match ' + target)
    else onError('No note found for ' + target)
  }

  if (!ready) {
    return (
      <div className="note-pane">
        <div className="muted">Loading…</div>
      </div>
    )
  }

  return (
    <div
      className={'note-pane'
        + (linksOpen ? '' : ' links-collapsed')
        + (dirty ? ' is-dirty' : '')
        + (busy ? ' is-saving' : '')
        + (errored ? ' is-error' : '')
        + (mode === 'preview' ? ' is-preview' : ' is-edit')}
      aria-busy={busy || undefined}
      onKeyDown={e => {
        if (!e.defaultPrevented && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
          e.preventDefault()
          if (snap.current.dirty && !busy) void save()
        }
      }}
    >
      <header className="note-head">
        <div className="note-head-id">
          <FileText size={16} aria-hidden="true" />
          <h2 className="note-title" tabIndex={-1} ref={heading}>{note.title}</h2>
          {renaming ? (
            <div className="row note-rename">
              <input aria-label="New path" value={path} onChange={e => setPath(e.target.value)} onKeyDown={e => {if (e.key === 'Enter' && !e.nativeEvent.isComposing && !busy) void rename()}} />
              <button className="btn primary sm" disabled={busy} onClick={() => void rename()}>Rename</button>
              <button className="btn ghost sm" onClick={() => {setPath(note.path); setRenaming(false)}}>Cancel</button>
            </div>
          ) : <div className="note-path" title={note.path}>{note.path}</div>}
          <div className="eyebrow" role="status">{status}</div>
        </div>
        <div className="row note-head-bar">
          <div className="row note-toolbar">
            <div className="note-mode" role="group" aria-label="Note view">
              <button type="button" className="btn sm" aria-pressed={mode === 'edit'} onClick={showEdit}>Edit</button>
              <button type="button" className="btn sm" aria-pressed={mode === 'preview'} onClick={() => setMode('preview')}>Preview</button>
            </div>
            <select aria-label="Note type" value={kind} onChange={e => mark({kind: e.target.value as Kind})} disabled={busy}>
              <option value="note">Note</option>
              <option value="task">Task</option>
              <option value="memory">Memory</option>
            </select>
            {kind === 'task' && (
              <button className={'btn sm note-done ' + (done ? 'primary' : 'ghost')} disabled={busy}
                title={done ? 'Mark incomplete' : 'Mark done'} aria-pressed={done} onClick={() => mark({done: !done})}>
                <Check size={14} /><span>{done ? 'Done' : 'Mark done'}</span>
              </button>
            )}
            <button className={'btn sm note-save' + (dirty && !locked ? ' primary' : '')} title="Save" disabled={locked || !dirty} onClick={() => void save()}><Save size={14} /><span>Save</span></button>
            <button className="btn sm note-run" title="Run" disabled={locked} onClick={() => void run()}><Play size={14} /><span>Run</span></button>
          </div>
        </div>
        {!renaming && <div className="row note-file-actions">
          <button className="icon" title="Rename" aria-label="Rename" disabled={locked} onClick={() => {setPath(note.path); setRenaming(true)}}><Pencil size={16} /></button>
          <button className="icon" title="Move to trash" aria-label="Move to trash" disabled={locked} onClick={() => void trash()}><Trash2 size={16} /></button>
        </div>}
      </header>
      {loadError && (
        <div className="note-conflict error" role="alert">
          Could not load the saved draft. Your edits stay in this tab until you retry.
          <div className="row">
            <button className="btn sm" disabled={busy} onClick={() => void recover()}><RotateCcw size={14} />Retry loading draft</button>
            {dirty && <button className="btn sm" disabled={busy} onClick={() => void copy()}><Copy size={14} />Save draft as new copy</button>}
          </div>
        </div>
      )}
      {draftConflict && !loadError && (
        <div className="note-conflict error" role="alert">
          This draft changed in another window. Both versions are kept.
          <div className="row">
            <button className="btn sm" disabled={busy} onClick={() => void recover()}><RotateCcw size={14} />Recover server draft</button>
            <button className="btn sm" disabled={busy} onClick={() => void copy()}><Copy size={14} />Save draft as new copy</button>
          </div>
        </div>
      )}
      {conflict && !draftConflict && !loadError && (
        <div className="note-conflict error" role="alert">
          This note changed on the server. Your draft is still here.
          <div className="row">
            <button className="btn sm" disabled={busy} onClick={() => {clearDraft(note.id); apply(note)}}><RotateCcw size={14} />Reload latest</button>
            <button className="btn sm" disabled={busy} onClick={() => void copy()}><Copy size={14} />Save draft as new copy</button>
          </div>
        </div>
      )}
      <div className="note-editor">
        <div className="note-stage">
          <div
            ref={editorHost}
            className={'note-edit-surface' + (mode === 'preview' ? ' is-parked' : '')}
            inert={mode === 'preview'}
            aria-hidden={mode === 'preview'}
          >
            <Suspense fallback={<div className="empty">Loading editor…</div>}><Editor value={body} links={suggestions} readOnly={busy} onSave={()=>{if(snap.current.dirty&&!busy)void save()}} onLink={openWiki} onChange={value => mark({body: value})} /></Suspense>
          </div>
          {mode === 'preview' && (
            <div
              ref={previewHost}
              className="note-preview scroll"
              tabIndex={0}
              role="region"
              aria-label="Note preview"
            >
              <NotePreview
                body={body}
                note={note}
                notes={notes}
                onOpen={onOpen}
                onUnresolved={(target, status) => onError(status === 'ambiguous' ? 'Multiple notes match ' + target : 'No note found for ' + target)}
              />
            </div>
          )}
        </div>
      </div>
      <aside className="note-links">
        <button
          type="button"
          className="btn ghost sm note-links-toggle"
          aria-expanded={linksOpen}
          aria-controls="note-links-body"
          onClick={() => setLinksOpen(open => !open)}
        >
          {linksOpen ? 'Hide links' : 'Show links'}
        </button>
        <nav id="note-links-body" className="note-links-body scroll" aria-label="Note links" tabIndex={0}>
          {!backlinks.length && !outgoing.length && !note.source && (
            <p className="note-link-hint">Type <kbd>[[</kbd> in the editor to link another note.</p>
          )}
          {backlinks.length > 0 && <div className="eyebrow">Backlinks</div>}
          {backlinks.map(n => (
            <button key={n.id} className="btn ghost sm note-link" onClick={() => onOpen(n.id)}><Link2 size={14} />{n.title}</button>
          ))}
          {outgoing.length > 0 && <div className="eyebrow">Outgoing</div>}
          {outgoing.map((link, i) => {
            const hit = resolveWikiTarget(index, link.target, note)
            if (hit.status === 'resolved') {
              return <button key={link.start + i} className="btn ghost sm note-link" onClick={() => onOpen(hit.note.id)}><Link2 size={14} />{hit.note.title}</button>
            }
            return (
              <div key={link.start + i} className="note-link-issue">
                <div className={'muted note-missing' + (hit.status === 'ambiguous' ? ' is-ambiguous' : '')}>{link.label} · {hit.status}</div>
                {hit.status === 'ambiguous' && hit.matches.map(match => (
                  <button key={match.id} className="btn ghost sm note-link" onClick={() => onOpen(match.id)}><Link2 size={14} />{match.title} · {match.path}</button>
                ))}
              </div>
            )
          })}
          {note.source && <>
            <div className="eyebrow">Session source</div>
            <button className="btn ghost sm" onClick={()=>onOpen(note.source!)}>Open session</button>
          </>}
        </nav>
      </aside>
    </div>
  )
}
