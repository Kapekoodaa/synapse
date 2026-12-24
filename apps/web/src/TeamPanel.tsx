import {useId, useState} from 'react'
import {ArrowLeft, ChevronDown, ChevronRight, FileDiff, GitBranch, ListChecks, RotateCcw, Square, UsersRound} from 'lucide-react'
import {active, names, type Session, type Usage} from '../../../packages/shared/src/model'
import {StatusIcon} from './icons'
import './teamPanel.css'

function usageLabel(usage: Usage) {
  const count = (usage.inputTokens + usage.outputTokens).toLocaleString()
  const scope = usage.scope === 'turn' ? 'last turn' : 'thread'
  const cost = usage.costUsd === undefined ? '' : ' · CLI estimate $' + usage.costUsd.toLocaleString('en-US', {maximumSignificantDigits: 4})
  return `${count} tokens · ${scope}${cost}`
}

type Actions = {
  busy: boolean
  onOpen: (id: string) => void
  onStop: (id: string) => void
  onReview: (id: string) => void
}

function WorkerRow({member, current, switcher, busy, onOpen, onStop, onReview}: Actions & {
  member: Session
  current?: boolean
  switcher?: {id:string; open:boolean; toggle:()=>void}
}) {
  const [detail, setDetail] = useState(false)
  const id = useId()
  const {team, status, usage} = member
  if (!team) return null
  const label = status === 'waiting' ? 'Approval needed' : status
  return <div className="team-worker">
    <div className="team-member">
      {current ? <>
        <button type="button" className="team-back" aria-label="Back to lead"
          onClick={() => onOpen(team.leadId)}><ArrowLeft size={15} aria-hidden/>Lead</button>
        <ChevronRight className="muted" size={13} aria-hidden/>
        {switcher ? <button type="button" className="team-switch" aria-label={team.role + ' · Switch worker'}
          title="Switch worker" aria-controls={switcher.id} aria-expanded={switcher.open} onClick={switcher.toggle}>
          <strong className="team-role">{team.role}</strong><ChevronDown size={14} aria-hidden/>
        </button> : <strong className="team-role" title={team.role}>{team.role}</strong>}
      </> : <button type="button" className="team-member-open" title={team.brief}
        aria-description={names[member.provider] + (team.base ? ', separate worktree' : '')}
        onClick={() => onOpen(member.id)}>
        <StatusIcon status={status}/>
        <strong className="team-role">{team.role}</strong>{' '}
        <span className="muted" aria-hidden="true">{names[member.provider]}</span>
        <span className={'team-state ' + status}>{label}</span>
        {team.base && <GitBranch size={13} aria-hidden/>}
        <ChevronRight className="team-open-icon" size={14} aria-hidden/>
      </button>}
      <span className="spacer"/>
      {usage && !current && <span className="team-usage">{usageLabel(usage)}</span>}
      {active(member) && !current ? <button type="button" className="team-action team-stop"
        disabled={busy} aria-label={'Stop ' + team.role} title={'Stop ' + team.role}
        onClick={() => onStop(member.id)}><Square size={13} aria-hidden/><span>Stop</span></button>
        : team.base && !active(member) ? <button type="button" className="team-action team-review"
          aria-label={'Review changes from ' + team.role} title={'Review changes from ' + team.role}
          onClick={() => onReview(member.id)}><FileDiff size={15} aria-hidden/><span>Review<span> changes</span></span></button> : null}
      <button className="team-action team-task" type="button" aria-expanded={detail} aria-controls={id}
        title={team.role + ' assignment'} aria-label={team.role + ' assignment'} onClick={() => setDetail(!detail)}>
        <ListChecks size={16} aria-hidden/>
      </button>
    </div>
    <div hidden={!detail} className="team-brief" id={id}>
      <p>{team.brief}</p>
      <span>{team.base ? 'Worktree · ' + team.base.slice(0, 9) : 'Project checkout'}
        {usage && ' · ' + usageLabel(usage)}</span>
    </div>
  </div>
}

type Props = Actions & {
  session: Session
  sessions: Session[]
  onReuse?: () => void
}

export function TeamPanel({session, sessions, onReuse, ...actions}: Props) {
  const rosterId = useId()
  const {team} = session
  const [open, setOpen] = useState(team?.index === 0)
  if (!team) return null
  const workers = sessions.filter(s => s.projectId === session.projectId && s.team?.leadId === team.leadId && s.id !== team.leadId && s.id !== session.id)
    .sort((a,b) => a.team!.index - b.team!.index)
  const roster = <ul className="team-roster" id={rosterId} hidden={!open}>
    {workers.map(member => <li key={member.id}><WorkerRow member={member} {...actions}/></li>)}
  </ul>
  if (team.index !== 0) return <section className="team-panel team-panel-worker" aria-label="Team member">
    <WorkerRow member={session} current {...actions} switcher={workers.length
      ? {id:rosterId, open, toggle:()=>setOpen(!open)} : undefined}/>
    {roster}
  </section>

  const done = workers.filter(s => s.status === 'complete').length
  const errors = workers.filter(s => s.status === 'error').length
  const disconnected = workers.filter(s => s.status === 'disconnected').length
  const waiting = workers.filter(s => s.status === 'waiting').length
  const stopped = workers.filter(s => s.status === 'stopped').length
  const summary = [
    workers.length ? done + '/' + workers.length + ' workers done' : active(session) ? 'Preparing workers' : 'No workers started',
    waiting ? waiting + (waiting === 1 ? ' approval needed' : ' approvals needed') : '',
    errors ? errors + (errors === 1 ? ' error' : ' errors') : '',
    disconnected ? disconnected + ' disconnected' : '',
    stopped ? stopped + ' stopped' : '',
  ].filter(Boolean).join(' · ')
  return <section className="team-panel team-panel-lead" aria-label="Team">
    <span className="team-live" role="status">{summary}</span>
    <div className="team-toolbar">
      <button type="button" className="team-toggle" aria-expanded={open} aria-controls={rosterId}
        disabled={!workers.length} onClick={() => setOpen(!open)}>
        <UsersRound size={15} aria-hidden/>
        <strong>Team</strong>
        <span>{summary}</span>
        {!!workers.length && <ChevronDown size={14} aria-hidden/>}
      </button>
      {onReuse && <button type="button" className="team-action team-reuse" onClick={onReuse}
        aria-label="Reuse team" title="Review these assignments in a new team">
        <RotateCcw size={14} aria-hidden/><span>Reuse team</span>
      </button>}
    </div>
    {roster}
  </section>
}
