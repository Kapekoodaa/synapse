import { useMemo, useState } from 'react'
import { Folder, Search } from 'lucide-react'
import { ProviderIcon } from './icons'
import type { Project, Provider, SavedThread, Session } from '../../../packages/shared/src/model'
import { names, providers } from '../../../packages/shared/src/model'
import { api, ApiError } from './api'

type LinkProvider = 'codex' | 'opencode'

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
    <form className="form link-form" onSubmit={onSubmit} aria-busy={locked}>
      <div>
        <div className="eyebrow" id="link-provider-label">Provider</div>
        <div className="row linked-providers" role="group" aria-labelledby="link-provider-label">
          {available.map(p => {
            const on = current === p
            return (
              <button
                key={p}
                type="button"
                className="btn ghost sm"
                aria-pressed={on}
                disabled={locked}
                onClick={() => chooseProvider(p)}
              >
                <ProviderIcon provider={p} size={16}/>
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

      <div className="linked-discover">
        <div className="row linked-location"><Folder size={16} aria-hidden/><code>{location}</code></div>
        <button type="button" className="btn sm" disabled={locked || !current} onClick={findSessions}>
          <Search size={15} aria-hidden/>
          {busy === 'find' ? 'Finding…' : 'Find sessions'}
        </button>
      </div>

      {threads && (
        <fieldset className="linked-results scroll">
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
        Finish any active work in the other app first. Synapse shows new messages only.
        Your first follow-up starts in {current === 'opencode' ? 'plan' : 'read-only'} mode.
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
