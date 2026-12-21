import { useMemo, useState } from 'react'
import { Bot, Terminal } from 'lucide-react'
import type { Project, Provider, SavedThread, Session } from '../../../packages/shared/src/model'
import { names, providers } from '../../../packages/shared/src/model'
import { api, ApiError } from './api'

type LinkProvider = 'codex' | 'opencode'
const icons = { codex: Terminal, opencode: Bot } as const

function isLinkProvider(provider: Provider): provider is LinkProvider {
  return provider === 'codex' || provider === 'opencode'
}

function offered(provider: LinkProvider, installed: Record<Provider, boolean>, remote: boolean) {
  return remote ? provider === 'opencode' : installed[provider]
}

function failMessage(err: unknown) {
  if (err instanceof ApiError || err instanceof Error) return err.message
  return 'Request failed'
}

export function LinkSession({project,installed,onLinked,onError}:{project:Project;installed:Record<Provider,boolean>;onLinked:(session:Session)=>void;onError:(message:string)=>void}) {
  const remote = Boolean(project.remote)
  const available = useMemo(
    () => providers.filter(isLinkProvider).filter(p => offered(p, installed, remote)),
    [installed, remote]
  )
  const [provider, setProvider] = useState<LinkProvider>(() => available[0] ?? 'opencode')
  const current = available.includes(provider) ? provider : available[0]
  const [openCodeModel, setOpenCodeModel] = useState('')
  const [threads, setThreads] = useState<SavedThread[] | null>(null)
  const [externalId, setExternalId] = useState('')
  const [busy, setBusy] = useState<'find' | 'link' | ''>('')
  const [error, setError] = useState('')
  const locked = Boolean(busy)
  const model = current === 'opencode' ? openCodeModel.trim() : ''
  const selected = threads?.find(t => t.externalId === externalId && !t.active)
  const recent = threads ? [...threads].sort((a, b) => b.updated - a.updated) : []
  const location = remote ? project.remote + ':' + project.remotePath : project.root

  function report(err: unknown) {
    const message = failMessage(err)
    setError(message)
    onError(message)
  }

  function chooseProvider(next: LinkProvider) {
    setProvider(next)
    setThreads(null)
    setExternalId('')
    setError('')
  }

  async function findSessions() {
    if (locked || !current) return
    setBusy('find')
    setError('')
    setExternalId('')
    try {
      setThreads(await api<SavedThread[]>('projects/' + project.id + '/discover', { provider: current }))
    } catch (err) {
      setThreads(null)
      report(err)
    } finally {
      setBusy('')
    }
  }

  async function onSubmit(e: { preventDefault(): void }) {
    e.preventDefault()
    if (locked || !current || !selected) return
    setBusy('link')
    setError('')
    try {
      onLinked(await api<Session>('sessions/link', {
        projectId: project.id,
        provider: current,
        externalId: selected.externalId,
        model
      }))
    } catch (err) {
      report(err)
    } finally {
      setBusy('')
    }
  }

  return (
    <form className="form" onSubmit={onSubmit} aria-busy={locked}>
      <div>
        <div className="eyebrow" id="link-provider-label">Provider</div>
        <div className="row" role="group" aria-labelledby="link-provider-label">
          {available.map(p => {
            const Icon = icons[p]
            const on = current === p
            return (
              <button
                key={p}
                type="button"
                className={on ? 'btn primary sm' : 'btn ghost sm'}
                aria-pressed={on}
                disabled={locked}
                onClick={() => chooseProvider(p)}
              >
                <Icon size={14} aria-hidden />
                {names[p]}
              </button>
            )
          })}
        </div>
        {remote && (
          <p className="muted">Codex runs on this machine, so remote projects link OpenCode over SSH.</p>
        )}
        {available.length === 0 && (
          <p className="error" role="alert">No installed provider is available for this project.</p>
        )}
      </div>

      {current === 'opencode' && (
        <label className="field">
          Model
          <input
            value={openCodeModel}
            onChange={e => setOpenCodeModel(e.target.value)}
            placeholder="provider/model"
            autoComplete="off"
            disabled={locked}
          />
        </label>
      )}

      <div className="row">
        <button type="button" className="btn ghost sm" disabled={locked || !current} onClick={findSessions}>
          {busy === 'find' ? 'Finding…' : 'Find sessions'}
        </button>
      </div>

      {threads && (
        <fieldset className="scroll" style={{ maxHeight: 240, margin: 0, padding: 0, border: 0 }}>
          <legend className="eyebrow">Recent conversations</legend>
          {recent.length === 0 ? (
            <p className="empty">No matching conversations. Confirm the provider has saved sessions for this project, then search again.</p>
          ) : recent.map(thread => (
            <label key={thread.externalId} className="row linked-candidate">
              <input
                type="radio"
                name="link-thread"
                value={thread.externalId}
                checked={externalId === thread.externalId}
                disabled={locked || thread.active}
                onChange={() => setExternalId(thread.externalId)}
              />
              <span className="link-title">{thread.title || thread.externalId}
                <small className="muted">{thread.externalId}</small>
              </span>
              <span className="muted">{new Date(thread.updated).toLocaleString()}</span>
              {thread.active && <span className="muted">Already active</span>}
            </label>
          ))}
          {recent.length > 0 && !recent.some(t => !t.active) && (
            <p className="muted">Every match is already active, so none can be linked.</p>
          )}
        </fieldset>
      )}

      <p className="muted">
        This links a saved conversation in {location}. Only future activity appears here.
        Your first follow-up starts a turn in {current === 'opencode' ? 'plan' : 'read-only'} mode.
        Finish any active work in the other app first.
      </p>

      {error && <p className="error" role="alert">{error}</p>}

      <div className="row">
        <span className="spacer" />
        <button className="btn primary" type="submit" disabled={locked || !selected || !current}>
          {busy === 'link' ? 'Linking…' : 'Link session'}
        </button>
      </div>
    </form>
  )
}
