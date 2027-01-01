import {useEffect, useMemo, useRef, useState} from 'react'
import {ChevronRight} from 'lucide-react'
import {active, type Session} from '../../../packages/shared/src/model'
import {teamTokens} from '../../../packages/shared/src/runAllowance'
import {copyPlainText} from './clipboard'
import {formatMilestoneSummary} from './milestoneSummary'
import {wallTimeline} from './wallTimeline'

const COPIED_MS = 1600

function Budget({lead, members}: {lead: Session; members: Session[]}) {
  const team = lead.team!
  const limit = team.checkpoint?.tokenBudget ?? team.tokenBudget
  // A roadmap pools all teams and previous attempts. Only Mission Control knows that total.
  if (!limit || team.roadmap) return null
  const sessions = [lead, ...members]
  const spent = teamTokens(sessions, lead.id)
  const missing = sessions.some(s => !s.usage || s.team?.restartUsage?.includes(null))
  const left = limit - spent
  const reported = sessions.some(s => s.usage || s.team?.priorTokens !== undefined)
  return <span className={'wall-budget' + (left <= 0 ? ' exhausted' : '')}
    title="Cumulative usage across passes and resumes. Reports can arrive after a turn finishes.">
    {reported ? spent.toLocaleString() : '—'} / {limit.toLocaleString()} tokens
    {left <= 0 ? left === 0 ? ' · limit reached' : ' · ' + (-left).toLocaleString() + ' over limit'
      : reported && ' · ' + left.toLocaleString() + ' left'}
    {missing && ' · incomplete reports'}
  </span>
}

export function WallTimeline({lead, members}: {lead: Session; members: Session[]}) {
  const live = active(lead)
  const [now, setNow] = useState(() => Date.now())
  const [copyStatus, setCopyStatus] = useState<'idle' | 'copied' | 'failed'>('idle')
  const copyRequest = useRef(0)
  const copyTimer = useRef<number | null>(null)
  const timed = !!(lead.team?.checkpoint?.phaseTimes ?? lead.team?.phaseTimes)
  useEffect(() => {
    if (!live || !timed) return
    setNow(Date.now())
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [live, timed, lead.id])
  useEffect(() => {
    setCopyStatus('idle')
    return () => {
      copyRequest.current += 1
      if (copyTimer.current !== null) {
        window.clearTimeout(copyTimer.current)
        copyTimer.current = null
      }
    }
  }, [lead.id])
  const view = useMemo(() => wallTimeline(lead, members, live && timed ? now : 0), [lead, members, live, timed, now])
  if (!view) return null
  const current = view.phases.find(phase => phase.current)
  const team = lead.team!
  const progress = team.reviewProgress
  const state = (phase:typeof view.phases[number]) => {
    if (phase.status === 'failed') return 'failed'
    if (phase.current && !view.finished) return view.paused ? 'paused' : 'active'
    if ((view.finished || team.phase === 'synthesizing') && phase.status === 'pending') return 'skipped'
    return phase.status
  }
  async function copySummary() {
    const summary = formatMilestoneSummary(lead, members, Date.now())
    const id = ++copyRequest.current
    const ok = !!summary && await copyPlainText(summary)
    if (id !== copyRequest.current) return
    setCopyStatus(ok ? 'copied' : 'failed')
    if (copyTimer.current !== null) {
      window.clearTimeout(copyTimer.current)
      copyTimer.current = null
    }
    copyTimer.current = window.setTimeout(() => {
      if (id === copyRequest.current) setCopyStatus('idle')
      copyTimer.current = null
    }, ok ? COPIED_MS : 3500)
  }
  return <section className="wall-timeline" aria-label="Milestone timeline">
    <ol>
      {view.phases.map(phase => <li key={phase.id}
        className={'wall-timeline-step ' + state(phase) + (phase.current ? ' current' : '')}
        aria-current={phase.current ? 'step' : undefined}>
        <span className="wall-timeline-mark" aria-hidden/>
        <span className="wall-timeline-label">{phase.label}</span>
        <span className="wall-timeline-state">{state(phase)}</span>
      </li>)}
    </ol>
    {current?.elapsed && <span className="wall-timeline-elapsed" role="timer" aria-live="off"
      aria-label={current.label + ' elapsed ' + current.elapsed}>{current.elapsed}</span>}
    {progress && progress.total > 1 && team.phase === 'reviewing' && <span>Section {progress.part} of {progress.total}</span>}
    {team.checkResult && <span>Checks {team.checkResult.status}</span>}
    <Budget lead={lead} members={members}/>
    {view.notes.length > 0 && <span className="wall-timeline-notes">{view.notes.join(' · ')}</span>}
    {!live && team.checkpoint?.recovery && <span className="wall-recovery" role="status">{team.checkpoint.recovery}</span>}
    <details className="wall-timeline-details">
      <summary>Timeline details<ChevronRight size={14} aria-hidden/></summary>
      <dl>
        {view.phases.map(phase => <div key={phase.id}>
          <dt>{phase.label}</dt>
          <dd>
            {state(phase)}
            {phase.elapsed ? ' · ' + phase.elapsed : ''}
          </dd>
        </div>)}
        {team.checkResult && <div className="wall-check"><dt>Local checks</dt><dd>{team.checkResult.summary}</dd></div>}
        {progress && progress.total > 1 && <div><dt>Review section</dt><dd>{progress.part} of {progress.total}</dd></div>}
        {view.repairs > 0 && <div>
          <dt>Repairs</dt>
          <dd>{view.repairLimit ? view.repairs + ' of ' + view.repairLimit : String(view.repairs)}</dd>
        </div>}
        {view.clarifying && <div>
          <dt>Clarification</dt>
          <dd>{team.clarifications ?? 1} requested</dd>
        </div>}
        {view.retries > 0 && <div>
          <dt>Retries</dt>
          <dd>{[lead, ...members].filter(session => (session.team?.retries ?? 0) > 0)
            .map(session => (session.team?.role ?? 'Agent') + ' ' + session.team!.retries)
            .join(', ') || String(view.retries)}
            {view.retryLimit !== undefined ? ' · limit per agent ' + view.retryLimit : ''}</dd>
        </div>}
        {view.verdict && <div>
          <dt>Verdict</dt>
          <dd>{view.verdict === 'approved' ? 'Review approved' : view.verdict === 'changes' ? 'Changes requested' : 'Review unverified'}</dd>
        </div>}
      </dl>
      <div className="wall-timeline-copy">
        <button
          type="button"
          className={'wall-timeline-copy-btn' + (copyStatus === 'copied' ? ' copied' : copyStatus === 'failed' ? ' failed' : '')}
          onClick={() => void copySummary()}
        >
          {copyStatus === 'copied' ? 'Copied' : copyStatus === 'failed' ? 'Copy failed' : 'Copy summary'}
        </button>
        <span className="wall-timeline-copy-status" role="status" aria-live="polite">
          {copyStatus === 'idle' ? '' : copyStatus === 'copied' ? 'Copied' : 'Copy failed'}
        </span>
      </div>
    </details>
  </section>
}
