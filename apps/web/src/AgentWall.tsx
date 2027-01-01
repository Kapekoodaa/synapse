import {coordinating} from './agentTiming'
import {AgentActivity} from './AgentActivity'
import {memo, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode} from 'react'
import {ArrowDown, Braces, ChevronRight, FileDiff, Fullscreen, ListChecks, Maximize2, Minimize, ScanSearch, Square, Terminal, Workflow} from 'lucide-react'
import {active, names, type Entry, type Session, type WorkerDraft} from '../../../packages/shared/src/model'
import {phaseLabel} from '../../../packages/shared/src/team'
import {MessageBody} from './MessageBody'
import {StatusIcon} from './icons'
import {teamActivity} from './teamActivity'
import {timeline} from './timeline'
import {WallTimeline} from './MilestoneTimeline'
import './agentWall.css'

interface Actions {
  onOpen: (id:string) => void
  onStop: (id:string) => void
  onReview: (id:string) => void
  onApprove: (id:string, entryId:number, allow:boolean) => void
}

interface WallProps extends Actions {
  lead: Session
  members: Session[]
  events: Record<string, Entry[]>
  streams: Record<string, string>
  streamTimes?: Record<string, number>
  onResume?: () => void
  resources?: ReactNode
}

const verdicts = {approved:'Review approved', changes:'Changes requested', unverified:'Review unverified'}
const statuses = {
  running:'Running', waiting:'Approval needed', complete:'Complete', error:'Error',
  disconnected:'Disconnected', stopped:'Stopped', linked:'Linked',
}
const empty: Entry[] = []

function TeamActivity({lead, members, events, streamTimes}: Pick<WallProps, 'lead' | 'members' | 'events' | 'streamTimes'>) {
  const [now, setNow] = useState(() => Date.now())
  const {running, completed, waiting, failed, stopped, disconnected, quiet, elapsed, live} = teamActivity(lead, members, events, now, streamTimes)
  useEffect(() => {
    if (!live) return
    setNow(Date.now())
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [live, lead.id])
  return <div className="wall-team" role="group" aria-label="Team activity">
    <span>{running} running</span>
    <span>{completed} completed</span>
    <span>{waiting} waiting</span>
    <span>{failed} failed</span>
    {stopped > 0 && <span>{stopped} stopped</span>}
    {disconnected > 0 && <span>{disconnected} disconnected</span>}
    <span title="No log entry or new output for 90 seconds. Excludes a lead coordinating active workers.">{quiet} quiet</span>
    <span role="timer" aria-label={'Team elapsed ' + elapsed} aria-live="off">Elapsed {elapsed}</span>
  </div>
}

export function AgentWall({lead, members, events, streams, streamTimes, resources, onResume, ...actions}: WallProps) {
  const {phase, verdict, pendingAssignments = []} = lead.team!
  const queued = pendingAssignments.filter(a => !members.some(m => m.team?.role === a.role))
  const summary = phase ? phaseLabel[phase] : lead.status === 'complete' && verdict ? verdicts[verdict] : statuses[lead.status]
  const prompt = events[lead.id]?.find(e => e.type === 'user')?.text
  const supervising = coordinating(lead) && members.some(active)
  const failed = members.filter(m => m.status === 'error')
  const retryRole = !lead.team?.checkpoint?.recovery && failed.length === 1 && failed[0].team?.toolStalled &&
    ['workers','reviewing'].includes(lead.team?.checkpoint?.step ?? '') && failed[0].team.role
  const panes = 1 + members.length + queued.length
  const milestone = lead.team?.workflow === 'milestone' && panes === 4
  const combined = !!lead.team?.reviewRevision || (lead.team?.checkpoint?.parallelTests &&
    ['reviewing','repairing','synthesizing'].includes(lead.team.checkpoint.step))
  const [gridWidth, setGridWidth] = useState(0)
  const [focusBuilder, setFocusBuilder] = useState(false)
  const showFocus = milestone && gridWidth >= 540
  return <section className="agent-wall" aria-label="Agent wall">
    <header className="wall-toolbar">
      <div className="wall-progress" role="status">
        <strong>{summary}</strong>
        {queued.length > 0 && <span>{queued.length} {active(lead) ? 'queued' : 'not started'}</span>}
      </div>
      <TeamActivity lead={lead} members={members} events={events} streamTimes={streamTimes}/>
      <span className="spacer"/>
      {showFocus && <button type="button" className="btn sm wall-focus" aria-pressed={focusBuilder}
        onClick={() => setFocusBuilder(on => !on)}>Focus Builder</button>}
      {resources}
      {onResume && <button type="button" className="btn sm" onClick={onResume}>{retryRole ? 'Retry ' + retryRole : 'Resume'}</button>}
    </header>
    {lead.team?.workflow === 'milestone' && <WallTimeline lead={lead} members={members}/>}
    <WallGrid focus={showFocus && focusBuilder} onWidth={setGridWidth}>
      {[
        ...[lead, ...members].map(member =>
          <Conversation key={member.id} member={member} assignment={member.team!}
            combined={member.team?.index===4 && !!lead.team?.workflow && combined}
            provider={names[member.provider]} entries={events[member.id] ?? empty}
            streamTime={streamTimes?.[member.id]} supervising={member === lead && supervising}
            stream={active(member) ? streams[member.id] : undefined}
            prompt={member === lead ? undefined : prompt} {...actions}/>),
        ...queued.map(assignment =>
          <Conversation key={assignment.role} assignment={assignment} queued={active(lead)}
            provider={names[assignment.provider ?? lead.provider]} entries={empty} {...actions}/>),
      ]}
    </WallGrid>
  </section>
}

interface ConversationProps extends Actions {
  member?: Session
  assignment: WorkerDraft
  queued?: boolean
  combined?: boolean
  provider: string
  entries: Entry[]
  streamTime?: number
  supervising?: boolean
  stream?: string
  prompt?: string
}

function Conversation({member, assignment, provider, queued, combined, entries, stream, streamTime, supervising, prompt,
  onOpen, onStop, onReview, onApprove}: ConversationProps) {
  const {role, brief} = assignment
  const title = useId()
  const pane = useRef<HTMLElement>(null)
  const [full,setFull] = useState(false)
  const [blocked,setBlocked] = useState(false)
  useLayoutEffect(() => {
    const changed = () => setFull(document.fullscreenElement === pane.current)
    document.addEventListener('fullscreenchange', changed)
    return () => document.removeEventListener('fullscreenchange', changed)
  }, [])
  async function toggleFull() {
    try {
      if (full) await document.exitFullscreen()
      else await pane.current?.requestFullscreen()
    } catch { setBlocked(true) }
  }
  function leaveFull(action:()=>void) {
    if (full) void document.exitFullscreen().then(action, action)
    else action()
  }
  const live = !!member && active(member)
  const files = member?.changedFiles ?? []
  const review = member?.team?.base && !live && !combined
  const history = useMemo(() => timeline(entries), [entries])
  const approval = member?.status === 'waiting' ? history.approval : undefined
  const log = useRef<HTMLDivElement>(null)
  const following = useRef(true)
  const initialized = useRef(false)
  const [away, setAway] = useState(false)
  const last = entries.at(-1)?.id
  // Each pane follows only its own live output. Opening a finished run starts at
  // its last answer. A refresh, resize or another agent's activity never pulls it down.
  useLayoutEffect(() => {
    const el = log.current
    if (!el || !following.current || (!live && initialized.current)) return
    const target = approval !== undefined ? el.querySelector<HTMLElement>('.wall-request')
      : member?.status === 'complete' ? el.querySelector<HTMLElement>('.wall-answer:last-of-type') : null
    el.scrollTop = target ? target.offsetTop - 12 : el.scrollHeight
    if (last !== undefined) initialized.current = true
  }, [live, last, stream, approval, files.length, member?.status])

  const stop = member?.team?.phase ? 'Stop team' : 'Stop ' + role
  const Mark = role === 'Lead' ? Workflow : role === 'Verifier' ? ListChecks : role === 'Reviewer' ? ScanSearch : Braces
  return <section ref={pane} className="wall-pane" aria-labelledby={title}>
    <header className="wall-head">
      <Mark className="wall-mark" size={17} aria-hidden/>
      <h2 id={title} title={role}>{role}</h2>
      <span className="wall-provider" title={member?.model || provider}>{provider}</span>
      {member && <AgentActivity member={member} entries={entries} streamTime={streamTime} supervising={supervising}/>}
      <span className="spacer"/>
      <span className={'wall-state ' + (member?.status ?? '')}>
        {member && <StatusIcon status={member.status}/>}
        {member && coordinating(member)
          ? 'Coordinating' : member ? statuses[member.status] : queued ? 'Queued' : 'Not started'}
      </span>
      {member && <>
        {away && <button type="button" className="icon" title="Jump to latest" aria-label={'Jump to latest from ' + role}
          onClick={() => { if (log.current) log.current.scrollTop = log.current.scrollHeight }}>
          <ArrowDown size={15} aria-hidden/>
        </button>}
        {live && <button type="button" className="icon wall-stop" aria-label={stop} title={stop}
          onClick={() => onStop(member.id)}><Square size={13} aria-hidden/></button>}
        {review && <button type="button" className="wall-review" aria-label={'Review changes from ' + role}
          title={'Review changes from ' + role} onClick={() => leaveFull(()=>onReview(member.id))}>
          <FileDiff size={15} aria-hidden/><span>Review</span>
        </button>}
        {document.fullscreenEnabled && !blocked && <button type="button" className="icon wall-full"
          aria-label={full ? 'Exit full screen' : 'Full screen ' + role} title={full ? 'Exit full screen' : 'Full screen'}
          onClick={toggleFull}>{full ? <Minimize size={15} aria-hidden/> : <Fullscreen size={15} aria-hidden/>}</button>}
        <button type="button" className="icon" aria-label={'Open ' + role} title={'Open ' + role}
          onClick={() => leaveFull(()=>onOpen(member.id))}><Maximize2 size={15} aria-hidden/></button>
      </>}
    </header>
    <div className="wall-log scroll" tabIndex={0} role="region" aria-label={role + ' conversation'}
      ref={log} onScroll={e => {
        const el = e.currentTarget
        following.current = el.scrollHeight - el.scrollTop - el.clientHeight < 12
        setAway(!following.current)
      }}>
      {combined && <div className="wall-info">Review the combined patch in Builder.</div>}
      {brief && <Prompt text={brief}/>}
      {history.rows.map((row, i) => {
        if (row.type === 'tools') return <Tools key={row.entries[0].id} entries={row.entries}/>
        const {entry} = row
        if (!i && entry.type === 'user' && entry.text === prompt && brief) return null
        if (entry.id === approval && member) return <div key={entry.id} className="wall-request"
          role="group" aria-label="Permission request">
          <pre dir="ltr">{entry.text}</pre>
          <div className="row">
            <span className="spacer">This operation only</span>
            <button type="button" className="btn sm" onClick={() => onApprove(member.id, entry.id, false)}>Deny</button>
            <button type="button" className="btn sm" onClick={() => onApprove(member.id, entry.id, true)}>Allow</button>
          </div>
        </div>
        return <Message entry={entry} key={entry.id}/>
      })}
      {stream && <div className="wall-stream">{stream}</div>}
      {!!files.length && <details className="wall-fold">
        <summary><FileDiff size={14} aria-hidden/>{files.length} {files.length === 1 ? 'file' : 'files'} changed<ChevronRight size={14} aria-hidden/></summary>
        <pre>{files.join('\n')}</pre>
      </details>}
    </div>
  </section>
}

function Prompt({text, user}: {text:string; user?:boolean}) {
  const content = <>{user && <strong>You </strong>}{text}</>
  if (text.length <= 160 && text.split('\n', 4).length < 4) return <div className="wall-prompt">{content}</div>
  return <details className="wall-prompt">
    <summary><span>{content}</span><ChevronRight size={14} aria-hidden/></summary>
  </details>
}

const Message = memo(function Message({entry}: {entry:Entry}) {
  if (entry.type === 'agent') return <article className="wall-answer"><MessageBody text={entry.text}/></article>
  if (entry.type === 'user') return <Prompt text={entry.text} user/>
  if (entry.type === 'approval' || entry.type === 'diff') return <details className="wall-fold">
    <summary>{entry.type === 'diff' ? 'Recorded diff' : 'Permission request'}<ChevronRight size={14} aria-hidden/></summary>
    <pre dir="ltr">{entry.text}</pre>
  </details>
  return <div className={entry.type === 'error' ? 'error' : 'wall-info'}>{entry.text}</div>
})

function Tools({entries}: {entries:Entry[]}) {
  const last = entries.at(-1)!
  const [expanded, setExpanded] = useState(false)
  return <details className="wall-fold" onToggle={e => setExpanded(e.currentTarget.open)}>
    <summary>
      <Terminal size={14} aria-hidden/>
      <code>{last.text.split('\n', 1)[0].slice(0, 160) || 'Tool output'}</code>
      {entries.length > 1 && <span>{entries.length} updates</span>}
      <ChevronRight size={14} aria-hidden/>
    </summary>
    {expanded && entries.map(entry => <pre key={entry.id}>{entry.text}</pre>)}
  </details>
}

const gutter = 10

function WallGrid({children, focus = false, onWidth}: {children:ReactNode[]; focus?:boolean; onWidth?:(width:number)=>void}) {
  const ref = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState({width:0, height:0})
  const normal = useState<Record<string, number>>({})
  const focused = useState<Record<string, number>>({x21:40,y21:60})
  useLayoutEffect(() => {
    const grid = ref.current!
    const measure = () => setSize({width:grid.clientWidth, height:grid.clientHeight})
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(grid)
    return () => observer.disconnect()
  }, [])
  useLayoutEffect(() => { onWidth?.(size.width) }, [size.width, onWidth])
  const count = children.length
  const applyFocus = focus && size.width >= 540 && count === 4
  const [splits,setSplits] = applyFocus ? focused : normal
  const resetFocus = focused[1]
  useLayoutEffect(() => {
    if (!applyFocus) resetFocus({x21:40,y21:60})
  }, [applyFocus,resetFocus])
  const cols = size.width < 540 || count === 1 ? 1 : count === 5 && size.width >= 880 ? 3 : 2
  const rows = Math.ceil(count / cols)
  const tallLead = cols > 1 && count === cols * 2 - 1
  const wideLead = cols === 2 && count === 5
  const handles: ReactNode[] = []
  function tracks(vertical:boolean, n:number, length:number, minPane:number) {
    if (cols === 1) return vertical ? 'minmax(0,1fr)' : 'repeat(' + n + ',minmax(244px,1fr))'
    const space = length - gutter * (n - 1)
    const min = Math.min(100 / n, 100 * minPane / space)
    const points = [0]
    for (let i = 1; i < n; i++) {
      const key = (vertical ? 'x' : 'y') + n + i
      const start = points[i-1] + min
      const end = 100 - (n-i) * min
      const value = Math.max(start, Math.min(end, splits[key] ?? i * 100 / n))
      points.push(value)
      const update = (next:number) => setSplits(prev => ({...prev, [key]:Math.max(start, Math.min(end, next))}))
      const label = (vertical ? 'Resize columns' : 'Resize rows') + (n > 2 ? ' ' + i : '')
      const style = vertical ? {gridColumn:2*i, gridRow:wideLead ? '3/-1' : '1/-1'}
        : {gridRow:2*i, gridColumn:tallLead ? '3/-1' : '1/-1'}
      handles.push(<div key={key} className="wall-split" style={style} role="separator" tabIndex={0}
        aria-orientation={vertical ? 'vertical' : 'horizontal'} aria-label={label}
        aria-valuenow={Math.round(value)} aria-valuemin={Math.round(start)} aria-valuemax={Math.round(end)}
        title={label + ' · Double-click to reset'}
        onPointerDown={e => {
          if (e.button !== 0) return
          e.currentTarget.setPointerCapture(e.pointerId)
        }}
        onPointerMove={e => {
          if (!e.currentTarget.hasPointerCapture(e.pointerId)) return
          const box = ref.current!.getBoundingClientRect()
          const offset = vertical ? e.clientX - box.left : e.clientY - box.top
          update(100 * (offset - (i - 0.5) * gutter) / space)
        }}
        onDoubleClick={() => update(i * 100 / n)}
        onKeyDown={e => {
          if (e.key === (vertical ? 'ArrowLeft' : 'ArrowUp')) update(value - 5)
          else if (e.key === (vertical ? 'ArrowRight' : 'ArrowDown')) update(value + 5)
          else if (e.key === 'Home') update(start)
          else if (e.key === 'End') update(end)
          else if (e.key === 'Enter') update(i * 100 / n)
          else return
          e.preventDefault()
        }}/>)
    }
    points.push(100)
    return points.slice(1).map((end,i) => 'minmax(0,' + (end - points[i]) + 'fr)').join(' ' + gutter + 'px ')
  }
  const gridTemplateColumns = tracks(true, cols, size.width, 240)
  const gridTemplateRows = tracks(false, rows, size.height, 130)
  return <div ref={ref} className="wall-grid scroll" style={{gridTemplateColumns, gridTemplateRows, gap:cols === 1 ? gutter : 0}}>
    {size.width > 0 && children.map((child, i) => {
      const slot = wideLead && i ? i + 1 : tallLead && i >= cols ? i + 1 : i
      const x = cols === 1 ? 1 : 2 * (slot % cols) + 1
      const y = cols === 1 ? i+1 : 2 * Math.floor(slot / cols) + 1
      return <div className="wall-cell" key={i} style={{
        gridColumn: !i && wideLead ? '1/-1' : x,
        gridRow: !i && tallLead ? '1/-1' : y,
      }}>{child}</div>
    })}
    {handles}
  </div>
}
