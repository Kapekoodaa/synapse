import {memoryProposal} from './projectMemory'
import {Verification} from './PromptEngineer'
import {useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent} from 'react'
import {Activity, ChevronDown, ExternalLink, FileDiff, Paperclip, NotebookText, ArrowUp, Search, ShieldQuestion, Square} from 'lucide-react'
import {active, names, type Entry, type Note, type Session} from '../../../packages/shared/src/model'
import {attach, references} from '../../../packages/shared/src/context'
import {api, ApiError} from './api'
import {TeamPanel} from './TeamPanel'
import {phaseLabel} from '../../../packages/shared/src/team'
import {Transcript, TurnTimer} from './Transcript'
import {timeline} from './timeline'
import {ConversationSearch} from './ConversationSearch'
import {ProviderIcon, StatusIcon} from './icons'
import {copyPlainText} from './clipboard'
import {
  beginFollowUpSend,
  clearAcceptedFollowUp,
  draftTooLarge,
  endFollowUpSend,
  followUpSendPending,
  insertSnippet,
  onFollowUpSendSettled,
  readDraft,
  resolveDraftContext,
  sessionEscapeIntent,
  sessionOverlaySelector,
  writeDraft,
} from './sessionDraft'
import './session.css'

const fail = (e: unknown, onError: (s: string) => void) =>
  onError(e instanceof ApiError ? e.message : e instanceof Error ? e.message : 'Request failed')
const places = new Map<string, {top: number; stick: boolean}>()

function queryOpen(selector: string) {
  try {
    return Boolean(document.querySelector(selector))
  } catch {
    return false
  }
}

function sessionOverlayOpen(e: globalThis.KeyboardEvent) {
  if (e.target instanceof Element && e.target.closest('[role="dialog"], [aria-modal="true"], .thread-review')) return true
  return queryOpen(sessionOverlaySelector)
}

function notesForDraft(context: string[] | null, sessionContext: string[], notes: Note[]) {
  return resolveDraftContext(context, sessionContext).filter(id => notes.some(n => n.id === id))
}

function nearBottom(el: HTMLElement) {
  return el.scrollHeight - el.scrollTop - el.clientHeight < 72
}

export function SessionPane({
  session,
  sessions,
  onReview,
  onReuseTeam,
  events,
  stream,
  notes,
  onError,
  onMemory,
  onOpen,
  onFile,
  onChooseFile,
}: {
  session: Session
  sessions: Session[]
  onReview: (id: string) => void
  onReuseTeam?: () => void
  events: Entry[]
  stream: string
  notes: Note[]
  onError: (s: string) => void
  onMemory: (body: string) => void
  onOpen: (id: string) => void
  onFile?: (path: string) => void
  onChooseFile?: (insert: (snippet: string) => void) => void
}) {
  const suggestion = useMemo(()=>memoryProposal(session,events),[session,events])
  const [saved] = useState(() => readDraft(session.id))
  const [prompt, setPrompt] = useState(saved.prompt)
  const [context, setContext] = useState(() => notesForDraft(saved.context, session.context, notes))
  const [expand, setExpand] = useState(false)
  const [details, setDetails] = useState(false)
  const [finding, setFinding] = useState(false)
  const [match, setMatch] = useState<number|null>(null)
  const searchTrigger = useRef<HTMLElement|null>(null)
  const [busy, setBusy] = useState(() => followUpSendPending(session.id))
  const [away, setAway] = useState(false)
  const [copied, setCopied] = useState('')
  const copyRequest = useRef(0)
  const copyTimer = useRef<number | undefined>(undefined)
  const [attachError, setAttachError] = useState('')
  const scroller = useRef<HTMLDivElement>(null)
  const composer = useRef<HTMLTextAreaElement>(null)
  const stick = useRef(true)
  const restoreAt = useRef<number | null>(null)
  const sending = useRef(false)
  const promptRef = useRef(prompt)
  const contextRef = useRef(context)
  const sessionRef = useRef(session.id)
  const expandRef = useRef(expand)
  const mounted = useRef(true)
  promptRef.current = prompt
  contextRef.current = context
  sessionRef.current = session.id
  expandRef.current = expand

  const live = active(session)
  const waiting = session.status === 'waiting'
  const resumable = Boolean(session.externalId)
  const pendingSend = followUpSendPending(session.id)
  const phase = session.team?.phase
  const isWorker = !!session.team?.index
  const recoverTeam = session.team?.index === 0 && !live && !resumable
  const coordinator = session.team && sessions.find(s => s.id === session.team!.leadId)
  const paused = coordinator?.team?.checkpoint && !active(coordinator)
  const awaitingLead = isWorker && coordinator?.team?.phase
  const canSend = !busy && !live && resumable && !pendingSend && !awaitingLead && !paused
  const progress = phase && session.team?.workflow ? phaseLabel[phase] : phase === 'preparing' ? 'Preparing workers' : phase === 'workers' ? 'Waiting for workers' :
    phase === 'synthesizing' ? 'Lead is reviewing answers' : `${names[session.provider]} ${stream ? 'is responding' : 'is working'}`
  const history = useMemo(() => timeline(events), [events])
  const pendingId = waiting ? history.approval : undefined
  const pool = useMemo(()=>notes.filter(n=>n.projectId===session.projectId),[notes,session.projectId])
  const selected = useMemo(()=>pool.filter(n=>context.includes(n.id)),[pool,context])
  const preview = useMemo(()=>attach(prompt.trim(),selected),[prompt,selected])
  const tooLarge = draftTooLarge(prompt, preview, selected.length)
  const files = session.changedFiles ?? []
  const writeMode = session.team?.base ? 'Worktree' : session.writable ? 'Write requested' : session.provider === 'codex' ? 'Read only' : 'Plan mode'

  useLayoutEffect(() => {
    mounted.current = true
    const el = scroller.current
    const place = places.get(session.id)
    if (el && place && !place.stick) {
      restoreAt.current = place.top
      el.scrollTop = place.top
      stick.current = false
      setAway(true)
    } else if (el) {
      el.scrollTop = el.scrollHeight
      stick.current = true
      setAway(false)
    }
    return () => {
      mounted.current = false
      copyRequest.current++
      window.clearTimeout(copyTimer.current)
      if (el) places.set(session.id, {top: el.scrollTop, stick: stick.current})
    }
  }, [session.id])

  useLayoutEffect(() => {
    const el=scroller.current
    if(!el)return
    if(restoreAt.current!==null && events.length){
      el.scrollTop=restoreAt.current
      restoreAt.current=null
      stick.current=nearBottom(el)
      setAway(!stick.current)
    }else if(stick.current)el.scrollTop=el.scrollHeight
  }, [events,stream,details,expand])

  // This pane is keyed by session ID. An earlier instance can still be sending.
  useLayoutEffect(() => onFollowUpSendSettled(session.id, sent => {
    if (sent !== undefined) setPrompt(current => current === sent ? '' : current)
    setBusy(false)
  }), [session.id])

  useEffect(() => {
    setContext(current => {
      const next = current.filter(id => notes.some(n => n.id === id))
      return next.length === current.length ? current : next
    })
  }, [notes])

  useEffect(() => {
    const el = composer.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = Math.min(el.scrollHeight, 180) + 'px'
  }, [prompt])

  useEffect(() => {
    const onWin = (e: globalThis.KeyboardEvent) => {
      if(e.defaultPrevented || e.isComposing)return
      if((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase()==='f'){
        if(document.querySelector('[role="dialog"], [aria-modal="true"]'))return
        if(e.target instanceof Element && e.target.closest('.thread-review'))return
        e.preventDefault()
        toggleFind(true)
        return
      }
      if (e.key !== 'Escape') return
      if(finding && !sessionOverlayOpen(e)){
        e.preventDefault()
        toggleFind(false)
        return
      }
      const intent = sessionEscapeIntent({
        key: e.key,
        composing: e.isComposing,
        defaultPrevented: e.defaultPrevented,
        overlayOpen: sessionOverlayOpen(e),
        chooserOpen: expandRef.current,
        live,
        busy,
      })
      if (intent === 'dismiss-chooser') {
        e.preventDefault()
        setExpand(false)
        return
      }
      if (intent !== 'stop') return
      e.preventDefault()
      void post('sessions/' + session.id + '/stop', {})
    }
    window.addEventListener('keydown', onWin)
    return () => window.removeEventListener('keydown', onWin)
  }, [live, busy, session.id, finding])

  function toggleFind(open:boolean) {
    if (open) {
      if (finding) {
        document.querySelector<HTMLInputElement>('.conversation-search input')?.select()
        return
      }
      searchTrigger.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
      setFinding(true)
    } else {
      setFinding(false)
      setMatch(null)
      const prior=searchTrigger.current
      requestAnimationFrame(() => {
        if (!mounted.current) return
        const target = prior?.isConnected && prior !== document.body ? prior : composer.current
        target?.focus({preventScroll:true})
      })
    }
  }

  useLayoutEffect(() => {
    if (match === null) return
    const node=scroller.current?.querySelector<HTMLElement>('[data-message="'+match+'"]')
    if (!node) return
    stick.current=false
    node.classList.add('current-match')
    node.scrollIntoView({block:'center', inline:'nearest', behavior:'instant'})
    return () => node.classList.remove('current-match')
  }, [match])

  function showRequest() {
    const node = scroller.current?.querySelector<HTMLElement>('.session-entry.pending')
    if (!node) return
    node.focus({preventScroll:true})
    node.scrollIntoView({block:'center', inline:'nearest'})
  }

  function persist(nextPrompt: string, nextContext: string[]) {
    setPrompt(nextPrompt)
    setContext(nextContext)
    writeDraft(session.id, {prompt: nextPrompt, context: nextContext})
  }

  const post = useCallback(async (path: string, body: unknown) => {
    if (busy) return
    setBusy(true)
    try {
      await api(path, body)
    } catch (e) {
      fail(e, onError)
    } finally {
      setBusy(false)
    }
  }, [busy, onError])

  const decide = useCallback((entryId: number, allow: boolean) => {
    if (pendingId !== entryId) return
    void post('sessions/' + session.id + '/approve', {allow, entryId})
  }, [pendingId, session.id, post])

  async function send() {
    const text = prompt.trim()
    if (!text || !canSend || tooLarge || sending.current || followUpSendPending(session.id)) return
    if (!beginFollowUpSend(session.id)) return
    const id = session.id
    const sentPrompt = prompt
    const sentContext = selected.map(n => n.id)
    const expected = references(selected)
    sending.current = true
    let accepted = false
    setBusy(true)
    try {
      await api('sessions/' + id + '/turn', {prompt: text, context: sentContext, expected})
      clearAcceptedFollowUp(id, sentPrompt)
      accepted = true
    } catch (e) {
      fail(e, onError)
    } finally {
      sending.current = false
      endFollowUpSend(id, accepted ? sentPrompt : undefined)
    }
  }

  function onKey(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && canSend) {
      e.preventDefault()
      void send()
    }
  }

  function jumpLatest() {
    const el = scroller.current
    if (!el) return
    stick.current = true
    setAway(false)
    el.scrollTop = el.scrollHeight
  }

  const copyText = useCallback(async (id: string, text: string) => {
    const request = ++copyRequest.current
    const ok = await copyPlainText(text)
    if (request !== copyRequest.current) return
    window.clearTimeout(copyTimer.current)
    if (!ok) {
      setCopied('')
      onError('Could not copy that message.')
      return
    }
    setCopied(id)
    copyTimer.current = window.setTimeout(() => setCopied(''), 1600)
  }, [onError])

  function chooseFile() {
    if (!onChooseFile) return
    const id = session.id
    onChooseFile(snippet => {
      if (!mounted.current || sessionRef.current !== id) return
      const result = insertSnippet(promptRef.current, snippet)
      if ('error' in result) {
        setAttachError(result.error)
        return
      }
      setAttachError('')
      persist(result.prompt, contextRef.current)
      requestAnimationFrame(() => composer.current?.focus())
    })
  }

  return (
    <div className="session-pane">
      <header className="session-head">
        <div className="row session-meta">
          <span className="session-provider"><ProviderIcon provider={session.provider} size={15}/>{names[session.provider]}{session.team?.index === 0 && ' · Lead'}</span>
          {session.model && <span className="muted session-model">{session.model}</span>}
          <span className="muted session-mode">{writeMode}</span>
          <span className="spacer"/>
          <span className={'session-state ' + session.status} title={session.status}>
            <StatusIcon status={session.status}/><span>{session.status}</span>
          </span>
          <button type="button" className="icon find-messages" aria-label="Find in session" title="Find in session (Ctrl+F)"
            aria-expanded={finding} onClick={()=>toggleFind(!finding)}><Search size={15}/></button>
          <button type="button" className="btn ghost sm session-details-toggle"
            aria-label="Session details" title="Session details" aria-expanded={details}
            aria-controls={'session-details-' + session.id}
            onClick={()=>setDetails(value=>!value)}>
            <span>Details</span><ChevronDown size={14}/>
          </button>
        </div>
        <div id={'session-details-' + session.id} className="session-details scroll" hidden={!details}>
          <div>{session.location}</div>
          <div className="muted">{session.model ? session.model+' · ' : ''}{writeMode}</div>
          <div className="muted">
            {phase && session.team?.workflow ? phaseLabel[phase] : phase && phase !== 'synthesizing' ? 'The lead starts after the workers finish.' : resumable
              ? `Resumable · ${names[session.provider]} ID ${session.externalId}`
              : live
                ? `Waiting for ${names[session.provider]} session ID`
                : `Not resumable · no ${names[session.provider]} session ID`}
          </div>
          <div className="muted">Session ID {session.id}</div>
          {session.usage && <div className="muted">
            {session.usage.scope === 'thread' ? 'Thread' : 'Latest turn'} · {session.usage.inputTokens.toLocaleString()} input
            {' · '}{session.usage.outputTokens.toLocaleString()} output tokens
            {session.usage.costUsd !== undefined && ' · CLI estimate $' + session.usage.costUsd.toLocaleString('en-US', {maximumSignificantDigits: 4})}
          </div>}
        {session.context.length > 0 ? (
          <div className="row session-links">
            <span className="eyebrow">Attached</span>
            {session.context.map(id => {
              const note = notes.find(n => n.id === id)
              return note ? (
                <button key={id} type="button" className="btn ghost sm" onClick={() => onOpen(id)}>
                  <ExternalLink size={12} />
                  {note.title}
                </button>
              ) : (
                <span key={id} className="muted">
                  Unavailable · {id}
                </span>
              )
            })}
          </div>
        ) : null}
        {files.length > 0 ? (
          <div className="row session-links">
            <span className="eyebrow">Changed files</span>
            {files.map(path =>
              onFile ? (
                <button key={path} type="button" className="btn ghost sm" onClick={() => onFile(path)}>
                  {path}
                </button>
              ) : (
                <span key={path} className="muted">
                  {path}
                </span>
              ),
            )}
          </div>
        ) : null}
        </div>
        {session.status === 'error' && !recoverTeam && <div className="error">Session ended with an error.</div>}
        {session.team && <TeamPanel session={session} sessions={sessions} onOpen={onOpen}
          busy={busy} onReuse={resumable ? onReuseTeam : undefined}
          onStop={id => void post('sessions/' + id + '/stop', {})} onReview={onReview}/>}
      </header>
      {finding && <ConversationSearch entries={events} onMatch={setMatch} onClose={()=>toggleFind(false)}/>}
      <div className="session-stage">
        <div
          role="log"
          aria-label="Session activity"
          className="scroll session-log"
          ref={scroller}
          onScroll={() => {
            const el = scroller.current
            if (!el) return
            stick.current = nearBottom(el)
            setAway(!stick.current)
          }}
        >
          <div className="session-column">
            {events.length === 0 && !(live && stream) ? <div className="empty">No messages yet</div> : null}
            <Transcript history={history} provider={session.provider} worktree={!!session.team?.base}
              pendingId={pendingId} deciding={waiting && busy} copied={copied}
              onCopy={copyText} onDecision={decide} onFile={onFile} onMemory={onMemory}/>
            <Verification session={session} events={events} insert={resumable&&!busy&&!prompt&&!awaitingLead?text=>{
              persist(text,context)
              requestAnimationFrame(()=>composer.current?.focus())
            }:undefined}/>
            {suggestion && !notes.some(n=>n.kind==='memory' && n.source===session.id && n.body.trim()===suggestion.trim()) &&
              <MemoryReview key={session.id+':'+events.at(-1)?.id} suggestion={suggestion} onSave={onMemory}/>}
            {files.length>0 && onFile && !history.latestDiff && <div className="thread-files row">
              <FileDiff size={15}/><span>Changed files</span>
              {files.slice(0,3).map(path=><button type="button" key={path} className="btn sm" title={path} onClick={()=>onFile(path)}>{path.split('/').at(-1)}</button>)}
              {files.length>3&&<button type="button" className="btn sm" onClick={()=>setDetails(true)}>+{files.length-3} more</button>}
            </div>}
            {live && stream ? (
              <article className="session-entry agent streaming">
                <div className="row session-entry-head">
                  <ProviderIcon provider={session.provider} size={15}/>
                  <span className="entry-role">{names[session.provider]}</span>
                  <span className="stream-label">live</span>
                </div>
                <div className="session-text">{stream}</div>
              </article>
            ) : null}
          </div>
        </div>
        {away ? (
          <button type="button" className="btn sm session-jump" onClick={jumpLatest}>
            Jump to latest
          </button>
        ) : null}
      </div>
      {paused ? <div className="session-composer">
        <div className="session-compose-card team-recovery">This milestone is paused. Open the agent wall to resume from the saved checkpoint.</div>
      </div> : recoverTeam ? (
        <div className="session-composer">
          <div className="session-compose-card team-recovery">
            <span>{session.team?.pendingAssignments
              ? 'Setup stopped before the workers started. Your assignments are saved.'
              : 'The lead has no conversation to resume. You can still open the workers above.'}</span>
            {onReuseTeam && <button type="button" className="btn sm" onClick={onReuseTeam}>Reuse team</button>}
          </div>
        </div>
      ) : <form
        className="session-composer"
        onSubmit={(e: FormEvent) => {
          e.preventDefault()
          void send()
        }}
      >
        <div className="session-compose-card">
          {expand ? (
            <div id={'session-notes-' + session.id} className="session-ctx">
              <fieldset>
                <legend>Notes for the next turn</legend>
                {pool.length === 0 ? (
                  <div className="muted">No notes in this project</div>
                ) : (
                  pool.map(n => (
                    <div key={n.id} className="row session-check">
                      <label className="row">
                      <input
                        type="checkbox"
                        checked={context.includes(n.id)}
                        disabled={busy}
                        onChange={() =>
                          persist(
                            prompt,
                            context.includes(n.id) ? context.filter(id => id !== n.id) : [...context, n.id],
                          )
                        }
                      />
                      <span>{n.title}</span>
                      </label>
                      <button
                        type="button"
                        className="icon"
                        title={'Open ' + n.title}
                        aria-label={'Open ' + n.title}
                        onClick={() => onOpen(n.id)}
                      >
                        <ExternalLink size={12} />
                      </button>
                    </div>
                  ))
                )}
              </fieldset>
              <details>
                <summary>Outgoing preview</summary>
                <pre className="session-text">{preview}</pre>
              </details>
            </div>
          ) : null}
          {tooLarge ? (
            <div className="error" id={'session-limit-' + session.id} role="alert">
              Error: Use up to 40,000 prompt characters, 50 notes and 80,000 characters in total.
            </div>
          ) : null}
          {attachError ? (
            <div className="error" role="alert">
              {attachError}
            </div>
          ) : null}
          {isWorker && !live && !resumable && <div className="muted">This worker has no conversation to resume. Return to the lead to reuse the team.</div>}
          {!isWorker && session.status === 'disconnected' && !resumable ? (
            <div className="muted">
              This session disconnected before a provider ID was saved. Check the remote work, then use Link session if
              that conversation is still there, or start a new one.
            </div>
          ) : null}
          {!isWorker && !live && !resumable && session.status !== 'disconnected' ? (
            <div className="muted">No provider session ID was returned. Start a new run to continue.</div>
          ) : null}
          {resumable && session.status === 'disconnected' ? (
            <div className="muted">Send a message to reconnect this session by ID.{' '}
              {!prompt && <button type="button" className="btn sm" disabled={busy}
                onClick={()=>persist('Review the last turn and current files. Summarize what finished and what remains before making further changes.',context)}>Draft recovery message</button>}
            </div>
          ) : null}
          {waiting && <div className="row turn-waiting">
            <ShieldQuestion size={15} aria-hidden/>
            <span role="status">Waiting for approval</span>
            <span className="spacer"/>
            {pendingId !== undefined && <button className="btn sm" type="button" onClick={showRequest}>
              Review request
            </button>}
          </div>}
          {live && !waiting && <div className="row turn-running">
            <Activity size={15} aria-hidden/>
            <span role="status">{progress}</span>
            {history.turnStart !== undefined && <TurnTimer start={history.turnStart}/>}
          </div>}
          {awaitingLead && !live && resumable && <p className="muted">You can send a follow-up when the lead finishes.</p>}
          <label className="session-follow-label" htmlFor={'session-follow-' + session.id}>
            Follow up
          </label>
          <textarea
            id={'session-follow-' + session.id}
            ref={composer}
            value={prompt}
            onChange={e => persist(e.target.value, context)}
            onKeyDown={onKey}
            aria-label="Follow up"
            aria-invalid={tooLarge || undefined}
            aria-describedby={tooLarge ? 'session-limit-' + session.id : undefined}
            placeholder={
              live ? 'Draft the next follow-up…' : session.status === 'disconnected' ? 'Reconnect with a follow-up…' :
              session.team?.base ? 'Continue in this worktree…' : isWorker ? 'Ask this worker a follow-up…' :
              session.team ? 'Ask the lead a follow-up…' : 'Ask a follow-up…'
            }
            rows={1}
            title={live?'Enter adds a line while this turn runs':'Enter sends, Shift+Enter adds a line'}
          />
          <div className="row session-compose-actions">
            {onChooseFile && <button type="button" className="btn ghost sm attach-code" aria-label="Attach code"
              title="Attach code from a tracked file" onClick={chooseFile}>
              <Paperclip size={16}/>Code
            </button>}
            <button type="button" className="btn ghost sm context-selector"
              title="Choose next-turn notes and preview the outgoing prompt"
              aria-expanded={expand} aria-controls={'session-notes-'+session.id} onClick={()=>setExpand(v=>!v)}>
              <NotebookText size={15}/>{context.length} {context.length===1?'note':'notes'}<ChevronDown size={13}/>
            </button>
            <span className="spacer"/>
            {live ? (
              <button type="button" className="btn danger" disabled={busy} onClick={() => void post('sessions/' + session.id + '/stop', {})}>
                <Square size={16} />
                {phase ? 'Stop team' : isWorker ? 'Stop worker' : 'Stop'}
              </button>
            ) : (
              <button
                aria-label="Send follow-up"
                title="Send follow-up"
                className="btn primary"
                type="submit"
                disabled={!canSend || tooLarge || !prompt.trim()}
              >
                <ArrowUp size={18} />
              </button>
            )}
          </div>
        </div>
        <div className="session-live" role="status">
          {copied ? 'Message copied.' : ''}
        </div>
      </form>}
    </div>
  )
}

function MemoryReview({suggestion,onSave}:{suggestion:string;onSave:(body:string)=>void}) {
  const [body,setBody]=useState(suggestion)
  const [hidden,setHidden]=useState(false)
  if(hidden)return null
  return <details className="recall-card">
    <summary>Suggested project memory</summary>
    <p>Review before saving to this project’s Markdown vault.</p>
    <textarea aria-label="Suggested memory" rows={5} value={body} onChange={e=>setBody(e.target.value)}/>
    <div className="row">
      <button type="button" className="btn sm" disabled={!body.trim()} onClick={()=>onSave(body.trim())}>Save memory</button>
      <button type="button" className="btn sm ghost" onClick={()=>setHidden(true)}>Dismiss</button>
    </div>
  </details>
}
