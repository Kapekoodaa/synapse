import {memo, useEffect, useState} from 'react'
import {Brain, Check, ChevronDown, Copy, FileDiff, ShieldQuestion, Terminal} from 'lucide-react'
import {names, type Entry, type Provider} from '../../../packages/shared/src/model'
import {ProviderIcon} from './icons'
import {MessageBody} from './MessageBody'
import {TurnDiff} from './TurnDiff'
import {elapsedTime, type timeline} from './timeline'

const clock = new Intl.DateTimeFormat([], {hour:'2-digit', minute:'2-digit'})
const labels = {user:'You', agent:'Agent', tool:'Tool', approval:'Approval', error:'Error', diff:'Agent diff', info:'Info'}

function ToolUpdates({entries}: {entries: Entry[]}) {
  const last = entries[entries.length - 1]
  const multiple = entries.length > 1
  const heading = last.text.split('\n', 1)[0].slice(0, 160) || 'Tool output'
  return <details className={'tool-event' + (multiple ? ' tool-group' : '')}>
    <summary>
      <Terminal size={14} aria-hidden/>
      {multiple && <strong>{entries.length} tool updates</strong>}
      <span>{heading}</span>
      <ChevronDown size={14} aria-hidden/>
    </summary>
    {multiple ? (
      <ol className="tool-list" aria-label="Tool updates">
        {entries.map(entry => <li key={entry.id}>
          <time>{clock.format(entry.time)}</time>
          <code>{entry.text}</code>
        </li>)}
      </ol>
    ) : <pre className="session-tool">{last.text}</pre>}
  </details>
}

interface Actions {
  provider: Provider
  worktree: boolean
  onCopy: (id:string, text:string)=>void
  onMemory: (body:string)=>void
  onFile?: (path:string)=>void
  onDecision: (id:number, allow:boolean)=>void
}

interface EntryProps extends Actions {
  entry: Entry
  latest: boolean
  pending: boolean
  busy: boolean
  copied: boolean
}

const Message = memo(function Message({
  entry, provider, worktree, latest, pending, busy, copied, onCopy, onMemory, onFile, onDecision,
}: EntryProps) {
  const agent = entry.type === 'agent'
  const role = agent ? names[provider] : pending ? 'Approval needed' : labels[entry.type]
  const copy = <button type="button" className="icon entry-copy"
    title={entry.type === 'diff' ? 'Copy complete recorded diff' : 'Copy message'}
    aria-label={entry.type === 'diff' ? 'Copy recorded diff' : 'Copy message'}
    onClick={()=>onCopy(String(entry.id), entry.text)}>
    <span className="icon-swap" data-swapped={copied} aria-hidden><Copy size={15}/><Check size={15}/></span>
  </button>
  if (entry.type === 'diff' && latest) {
    return <article data-message={entry.id} className="session-entry diff">
      <TurnDiff text={entry.text} onFile={onFile} worktree={worktree} copy={copy}/>
    </article>
  }
  return (
    <article data-message={entry.id} className={'session-entry ' + entry.type + (pending ? ' pending' : '')}
      tabIndex={pending ? -1 : undefined} aria-label={pending ? 'Approval needed' : undefined}>
      <div className="row session-entry-head">
        {agent && <ProviderIcon provider={provider} size={15}/>}
        {pending && <ShieldQuestion size={16} aria-hidden/>}
        <span className="entry-role">{role}</span>
        {pending && <span className="muted">{names[provider]}</span>}
        <time className="muted">{clock.format(entry.time)}</time>
        <span className="spacer" />
        <span className="entry-actions">
          {copy}
          {agent && (
            <button type="button" className="icon" title="Save as memory" aria-label="Save as memory"
              onClick={() => onMemory(entry.text)}>
              <Brain size={14}/>
            </button>
          )}
        </span>
      </div>
      {entry.type === 'diff' ? (
        <details className="tool-event">
            <summary><FileDiff size={14} aria-hidden/>Earlier diff<ChevronDown size={14} aria-hidden/></summary>
            <pre className="session-diff">{entry.text}</pre>
          </details>
      ) : entry.type === 'error' ? (
        <div className="error session-text">{entry.text}</div>
      ) : agent ? (
        <div className="session-agent-body"><MessageBody text={entry.text}/></div>
      ) : entry.type === 'approval' ? (
        <pre className="session-tool request-body" dir="ltr">{entry.text}</pre>
      ) : (
        <div className="session-text">{entry.text}</div>
      )}
      {pending && (
        <div className="session-approve" role="group" aria-label="Permission request">
          <p className="session-approve-copy">Your choice applies to this operation only.</p>
          <div className="row">
            <button type="button" className="btn sm" disabled={busy}
              onClick={() => onDecision(entry.id, false)}>Deny</button>
            <button type="button" className="btn sm request-allow" disabled={busy}
              onClick={() => onDecision(entry.id, true)}>Allow</button>
          </div>
        </div>
      )}
    </article>
  )
})

interface TranscriptProps extends Actions {
  history: ReturnType<typeof timeline>
  pendingId?: number
  deciding: boolean
  copied: string
}

// Keep the history independent of the draft, partial answer, clock and find bar.
// An append reuses all unchanged message rows, including their code blocks.
export const Transcript = memo(function Transcript({
  history, pendingId, deciding, copied, ...actions
}: TranscriptProps) {
  return history.rows.map(row => {
    if (row.type === 'tools') return <ToolUpdates key={row.entries[0].id} entries={row.entries}/>
    const {entry} = row
    const pending = entry.id === pendingId
    return <Message key={entry.id} {...actions} entry={entry} latest={entry.id === history.latestDiff}
      pending={pending} busy={pending && deciding} copied={copied === String(entry.id)}/>
  })
})

export function TurnTimer({start}: {start: number}) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const interval = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(interval)
  }, [start])
  return <span role="timer" aria-label="Turn elapsed" aria-live="off">{elapsedTime(start, now)}</span>
}
