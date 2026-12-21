import { useMemo, useState } from 'react'
import { Bot, ChevronDown, Sparkles, Terminal } from 'lucide-react'
import type { Note, Project, Provider, Session } from '../../../packages/shared/src/model'
import { names, providers } from '../../../packages/shared/src/model'
import { attach, MAX_INPUT, references } from '../../../packages/shared/src/context'
import { api, ApiError } from './api'

const icons = { codex: Terminal, grok: Sparkles, opencode: Bot } as const

function offered(provider: Provider, installed: Record<Provider, boolean>, remote: boolean) {
  return remote ? provider === 'opencode' : installed[provider]
}

function failMessage(err: unknown) {
  if (err instanceof ApiError || err instanceof Error) return err.message
  return 'Request failed'
}

export function RunForm({project,notes,installed,initialProvider,initialContext,onStart,onError}: {project:Project;notes:Note[];installed:Record<Provider,boolean>;initialProvider:Provider;initialContext:string[];onStart:(s:Session)=>void;onError:(s:string)=>void}) {
  const remote = Boolean(project.remote)
  const available = useMemo(
    () => providers.filter(p => offered(p, installed, remote)),
    [installed, remote]
  )
  const projectNotes = useMemo(
    () => notes.filter(n => n.projectId === project.id),
    [notes, project.id]
  )
  const [provider, setProvider] = useState<Provider>(() =>
    offered(initialProvider, installed, remote) ? initialProvider : (available[0] ?? initialProvider)
  )
  const current = available.includes(provider) ? provider : available[0]
  const [openCodeModel, setOpenCodeModel] = useState('')
  const [prompt, setPrompt] = useState('')
  const [selected, setSelected] = useState(() =>
    initialContext.filter(id => notes.some(n => n.id === id && n.projectId === project.id))
  )
  const [contextOpen, setContextOpen] = useState(false)
  const [writable, setWritable] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const attachments = useMemo(()=>projectNotes.filter(n=>selected.includes(n.id)),[projectNotes,selected])
  const context = attachments.map(n => n.id)
  const preview = useMemo(()=>attach(prompt.trim(),attachments),[prompt,attachments])
  const tooLarge=preview.length>MAX_INPUT || prompt.trim().length>40000 || context.length>50
  const model = current === 'grok' ? 'grok-4.7' : current === 'opencode' ? openCodeModel.trim() : ''
  const location = remote ? project.remote + ':' + project.remotePath : project.root

  function toggle(id: string) {
    setSelected(prev => prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id])
  }

  async function onSubmit(e: { preventDefault(): void }) {
    e.preventDefault()
    if (busy || tooLarge || !current || !prompt.trim()) return
    setBusy(true)
    setError('')
    try {
      const session = await api<Session>('sessions', {
        projectId: project.id,
        context, expected: references(attachments),
        prompt: prompt.trim(),
        model,
        provider: current,
        writable
      })
      onStart(session)
    } catch (err) {
      const message = failMessage(err)
      setError(message)
      onError(message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <form className="form" onSubmit={onSubmit} aria-busy={busy}>
      <div>
        <div className="eyebrow" id="run-provider-label">Provider</div>
        <div className="row" role="group" aria-labelledby="run-provider-label">
          {available.map(p => {
            const Icon = icons[p]
            const on = current === p
            return (
              <button
                key={p}
                type="button"
                className={on ? 'btn primary sm' : 'btn ghost sm'}
                aria-pressed={on}
                disabled={busy}
                onClick={() => setProvider(p)}
              >
                <Icon size={14} aria-hidden />
                {names[p]}
              </button>
            )
          })}
        </div>
        {remote && (
          <p className="muted">Codex and Grok Build run on this machine, so they are not offered for remote projects.</p>
        )}
        {available.length === 0 && (
          <p className="error" role="alert">No installed provider is available for this project.</p>
        )}
      </div>

      {current === 'opencode' ? (
        <label className="field">
          Model
          <input
            value={openCodeModel}
            onChange={e => setOpenCodeModel(e.target.value)}
            placeholder="provider/model"
            autoComplete="off"
            disabled={busy}
          />
        </label>
      ) : current ? (
        <label className="field">
          Model
          <input value={current === 'grok' ? 'grok-4.7' : 'Default'} readOnly />
        </label>
      ) : null}

      <label className="field">
        Prompt
        <textarea
          value={prompt}
          onChange={e => setPrompt(e.target.value)}
          rows={5}
          required
          disabled={busy}
        />
      </label>

      <div>
        <button
          type="button"
          className="btn ghost sm"
          aria-expanded={contextOpen}
          aria-controls="run-context-list"
          disabled={busy}
          onClick={() => setContextOpen(v => !v)}
        >
          <ChevronDown size={14} aria-hidden />
          Context notes ({context.length})
        </button>
        {contextOpen && (
          <div id="run-context-list" className="scroll" style={{ maxHeight: 160, marginTop: 8 }}>
            {projectNotes.length === 0 ? (
              <p className="empty">No notes in this project.</p>
            ) : projectNotes.map(note => (
              <label key={note.id} className="row">
                <input
                  type="checkbox"
                  checked={selected.includes(note.id)}
                  disabled={busy}
                  onChange={() => toggle(note.id)}
                />
                <span>{note.title || note.path}</span>
                <span className="muted">{note.kind}</span>
              </label>
            ))}
          </div>
        )}
        <details style={{ marginTop: 8 }}>
          <summary>Full prompt preview · {preview.length.toLocaleString()} characters</summary>
          <pre className="scroll" style={{ maxHeight: 140, margin: '8px 0 0', whiteSpace: 'pre-wrap' }}>
            {preview || 'No context selected.'}
          </pre>
        </details>
      </div>

      <label className="row">
        <input
          type="checkbox"
          checked={writable}
          disabled={busy}
          onChange={e => setWritable(e.target.checked)}
        />
        Request write access
      </label>

      <p className="muted">
        The agent runs in {location} and uses tools there. Selected notes are attached as context.
      </p>

      {tooLarge && <p className="error">Use up to 40,000 prompt characters, 50 notes and 80,000 characters in total.</p>}
      {current && current !== 'codex' && <p className="muted">The provider CLI enforces its own tool permissions. Plan mode can still read project files.</p>}
      {error && <p className="error" role="alert">{error}</p>}

      <div className="row">
        <span className="spacer" />
        <button
          className="btn primary"
          type="submit"
          disabled={busy || tooLarge || !prompt.trim() || !current}
        >
          {busy ? 'Starting…' : 'Run'}
        </button>
      </div>
    </form>
  )
}
