import { useState } from 'react'
import { ChevronRight } from 'lucide-react'
import { active, type Session, type Status, type Usage } from '../../../packages/shared/src/model'
import type { Roadmap } from '../../../packages/shared/src/roadmap'
import { StatusIcon } from './icons'
import { filterNeedsAttention } from './roadmapAttention'
import { RoadmapAttentionToolbar } from './RoadmapAttentionToolbar'
import './roadmapProgress.css'

const stepLabel = {
  pending: 'Pending',
  running: 'Running',
  approved: 'Approved',
  blocked: 'Blocked',
  integrated: 'Integrated',
} as const

const sessionLabel: Record<Status, string> = {
  running: 'Running',
  waiting: 'Approval needed',
  complete: 'Complete',
  error: 'Error',
  stopped: 'Stopped',
  disconnected: 'Disconnected',
  linked: 'Linked',
}

function usageLabel(usage: Usage) {
  const count = (usage.inputTokens + usage.outputTokens).toLocaleString()
  const scope = usage.scope === 'turn' ? 'last turn' : 'thread'
  const cost =
    usage.costUsd === undefined
      ? ''
      : ' · CLI estimate $' + usage.costUsd.toLocaleString('en-US', { maximumSignificantDigits: 4 })
  return count + ' tokens · ' + scope + cost
}

function memberUsage(session: Session) {
  const parts: string[] = []
  const prior = session.team?.priorTokens
  if (prior !== undefined && Number.isSafeInteger(prior) && prior >= 0)
    parts.push(prior.toLocaleString() + ' earlier tokens')
  if (session.usage) parts.push(usageLabel(session.usage))
  return parts.join(' · ')
}

function percentLabel(integrated: number, total: number) {
  if (!total) return '0'
  const value = (integrated * 100) / total
  return value.toLocaleString(undefined, { maximumFractionDigits: Number.isInteger(value) ? 0 : 1 })
}

function stepLeadIds(step: Roadmap['steps'][number]) {
  const ids = new Set<string>()
  if (step.leadId) ids.add(step.leadId)
  for (const id of step.previous ?? []) ids.add(id)
  return ids
}

function leadIds(map: Roadmap) {
  const ids = new Set<string>()
  for (const step of map.steps) for (const id of stepLeadIds(step)) ids.add(id)
  return ids
}

function belongs(session: Session, ids: Set<string>) {
  return ids.has(session.id) || (!!session.team && ids.has(session.team.leadId))
}

function stepTeam(step: Roadmap['steps'][number], sessions: readonly Session[], projectId: string) {
  const ids = stepLeadIds(step)
  if (!ids.size) return []
  return sessions
    .filter((session) => session.projectId === projectId && belongs(session, ids))
    .sort((a, b) => (a.team?.index ?? 99) - (b.team?.index ?? 99) || a.id.localeCompare(b.id))
}

export type RoadmapProgressProps = {
  streams: Map<string, string>
  map: Roadmap
  sessions: readonly Session[]
  onOpen: (leadId: string) => void
}

export function RoadmapProgressView({
  map,
  sessions,
  streams,
  onOpen,
  needsAttention,
  onNeedsAttention,
  onAllSteps,
}: RoadmapProgressProps & {
  needsAttention: boolean
  onNeedsAttention: () => void
  onAllSteps: () => void
}) {
  const total = map.steps.length
  const integrated = map.steps.reduce((count, step) => count + (step.state === 'integrated' ? 1 : 0), 0)
  const ids = leadIds(map)
  const activeCount = sessions.filter(
    (session) => session.projectId === map.projectId && belongs(session, ids) && active(session),
  ).length
  const percent = percentLabel(integrated, total)
  const listed = needsAttention
    ? filterNeedsAttention(map.steps, sessions, map.projectId).steps
    : map.steps.map((step, index) => ({ number: index + 1, step }))
  const empty = needsAttention && listed.length === 0

  return (
    <section className="roadmap-progress" aria-label="Roadmap progress">
      <header className="roadmap-progress-head">
        <p className="roadmap-progress-live" role="status">
          <strong>{percent}%</strong>
          <span>
            {integrated} of {total} integrated
          </span>
          <span>{activeCount} active</span>
        </p>
        {total > 0 && (
          <meter
            className="roadmap-progress-meter"
            min={0}
            max={total}
            value={integrated}
            aria-label={integrated + ' of ' + total + ' steps integrated'}
          />
        )}
      </header>
      <RoadmapAttentionToolbar
        pressed={needsAttention}
        onNeedsAttention={onNeedsAttention}
        onAllSteps={onAllSteps}
      />
      {empty ? (
        <p className="roadmap-progress-empty" role="status">
          No steps need attention.
        </p>
      ) : (
        <ol className="roadmap-progress-steps" aria-label="Roadmap steps">
          {listed.map(({ number, step }) => {
            const leadId = step.leadId
            const team = stepTeam(step, sessions, map.projectId)
            const files = step.files ?? []
            const report = step.report
            const handoff = !!(report || files.length)
            const stepActive = team.filter(active).length
            const state = stepLabel[step.state] ?? step.state
            return (
              <li
                key={number}
                className={'roadmap-progress-step ' + step.state}
                aria-current={step.state === 'running' ? 'step' : undefined}
              >
                <div className="roadmap-progress-step-head">
                  <span className="roadmap-progress-index">{number}</span>
                  <p className="roadmap-progress-text">{step.text}</p>
                  <span className={'roadmap-progress-state ' + step.state}>{state}</span>
                  {leadId && (
                    <button
                      type="button"
                      className="btn sm roadmap-progress-open"
                      aria-label={'Open step ' + number}
                      onClick={() => onOpen(leadId)}
                    >
                      Open
                    </button>
                  )}
                </div>
                <p className="roadmap-progress-deps">
                  {step.after.length ? 'After ' + step.after.join(', ') : 'No earlier steps'}
                  {team.length ? ' · ' + stepActive + ' active' : ''}
                </p>
                {!!team.length && (
                  <ul className="roadmap-progress-team" aria-label={'Step ' + number + ' team'}>
                    {team.map((member) => {
                      const usage = memberUsage(member)
                      const stream = active(member) ? streams.get(member.id)?.trim().slice(-240) : ''
                      const file = member.changedFiles?.at(-1)
                      return (
                        <li key={member.id} className="roadmap-progress-member">
                          <StatusIcon status={member.status} />
                          {member.team?.role && (
                            <strong className="roadmap-progress-role">{member.team.role}</strong>
                          )}
                          <span className={'roadmap-progress-member-state ' + member.status}>
                            {sessionLabel[member.status] ?? member.status}
                          </span>
                          {usage && <span className="roadmap-progress-usage">{usage}</span>}
                          {file && (
                            <span className="roadmap-file" title={file}>
                              {file}
                            </span>
                          )}
                          {stream && (
                            <span className="roadmap-stream" dir="auto">
                              {stream}
                            </span>
                          )}
                        </li>
                      )
                    })}
                  </ul>
                )}
                {handoff && (
                  <details className="roadmap-progress-handoff">
                    <summary>
                      Handoff for step {number}
                      <ChevronRight size={14} aria-hidden />
                    </summary>
                    {report && (
                      <pre className="roadmap-progress-report" dir="ltr">
                        {report}
                      </pre>
                    )}
                    {!!files.length && (
                      <ul className="roadmap-progress-files">
                        {files.map((name, fileIndex) => (
                          <li key={fileIndex} dir="ltr">
                            {name}
                          </li>
                        ))}
                      </ul>
                    )}
                  </details>
                )}
              </li>
            )
          })}
        </ol>
      )}
    </section>
  )
}

export function RoadmapProgress(props: RoadmapProgressProps) {
  const [needsAttention, setNeedsAttention] = useState(false)
  return (
    <RoadmapProgressView
      {...props}
      needsAttention={needsAttention}
      onNeedsAttention={() => setNeedsAttention((on) => !on)}
      onAllSteps={() => setNeedsAttention(false)}
    />
  )
}
