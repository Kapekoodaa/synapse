import { useState } from 'react'
import { ArrowUpRight, ChevronRight } from 'lucide-react'
import { active, names, type Session, type Status } from '../../../packages/shared/src/model'
import { reportedTokens } from '../../../packages/shared/src/resources'
import type { Roadmap } from '../../../packages/shared/src/roadmap'
import { phaseLabel } from '../../../packages/shared/src/team'
import { StatusIcon } from './icons'
import './liveAgents.css'

const labels: Record<Status, string> = {
  running: 'Running',
  waiting: 'Approval needed',
  complete: 'Complete',
  disconnected: 'Disconnected',
  stopped: 'Stopped',
  linked: 'Linked',
  error: 'Error',
}
const compact = new Intl.NumberFormat(undefined, { notation: 'compact', maximumSignificantDigits: 3 })

function cacheCount(s: Session) {
  const cached = s.usage?.cachedInputTokens
  if (
    s.usage &&
    cached !== undefined &&
    Number.isSafeInteger(cached) &&
    cached >= 0 &&
    cached <= s.usage.inputTokens
  )
    return cached
}

function totals(sessions: Session[]) {
  const { tokens, reports } = reportedTokens(sessions)
  const total = tokens.thread + tokens.turn
  return reports.thread + reports.turn ? total : undefined
}

type Props = {
  map: Roadmap
  sessions: Session[]
  streams: ReadonlyMap<string, string>
  openTeam: (id: string) => void
}

export function LiveAgents({ map, sessions, streams, openTeam }: Props) {
  const [expanded, setExpanded] = useState<boolean>()
  const [size, setSize] = useState(195)
  const [history, setHistory] = useState(false)
  const running = map.status === 'running'
  const agents = map.steps.flatMap((step, i) => {
    const attempts = [...(step.previous ?? []), ...(step.leadId ? [step.leadId] : [])]
    return attempts.flatMap((leadId, j) =>
      sessions
        .filter((s) => s.projectId === map.projectId && s.team?.leadId === leadId)
        .sort((a, b) => a.team!.index - b.team!.index)
        .map((session) => ({
          session,
          label: 'Step ' + (i + 1) + (attempts.length > 1 ? ' · Try ' + (j + 1) : ''),
          task: step.text,
          current: step.leadId === leadId && step.state === 'running',
        })),
    )
  })
  if (!agents.length) return null
  const current = agents.filter((a) => a.current || active(a.session))
  const open = expanded ?? (running && current.length > 0)
  const canFilter = running && current.length > 0 && current.length < agents.length
  const visible = canFilter && !history ? current : agents
  const members = visible.map((a) => a.session)
  const total = totals(members)
  // Older passes only retain totals. Never extrapolate their cache split.
  const cached = members.flatMap((s) => cacheCount(s) ?? [])
  const working = members.filter((s) => s.status === 'running').length
  const waiting = members.filter((s) => s.status === 'waiting').length

  return (
    <section className="live-agents" aria-label="Agent workspace">
      <div className="live-agents-tools">
        <button
          type="button"
          className="btn ghost sm"
          aria-expanded={open}
          onClick={() => setExpanded(!open)}
        >
          <ChevronRight size={14} aria-hidden />
          Agents ({members.length})
        </button>
        {running && (
          <span>
            {working} running{waiting > 0 && ' · ' + waiting + ' waiting'}
          </span>
        )}
        {open && (
          <>
            {canFilter && (
              <label>
                <input type="checkbox" checked={history} onChange={(e) => setHistory(e.target.checked)} />
                All attempts
              </label>
            )}
            <label className="live-agents-size">
              Tile width
              <input
                type="range"
                min={175}
                max={435}
                step={10}
                value={size}
                aria-valuetext={size + ' pixel minimum'}
                onChange={(e) => setSize(Number(e.target.value))}
              />
            </label>
          </>
        )}
      </div>
      {open && (
        <>
          <div
            className="live-agents-grid"
            style={{ gridTemplateColumns: 'repeat(auto-fit,minmax(min(100%,' + size + 'px),1fr))' }}
          >
            {visible.map(({ session: s, label, task }) => {
              const team = s.team!
              const streaming = running && s.status === 'running'
              const text = streaming && streams.get(s.id)?.trim().slice(-160)
              const status = streaming && team.phase ? phaseLabel[team.phase] : labels[s.status]
              const file = s.changedFiles?.at(-1)
              const tokens = totals([s])
              const cache = cacheCount(s)
              const usage = tokens === undefined ? 'No report' : compact.format(tokens) + ' tokens'
              return (
                <button
                  type="button"
                  key={s.id}
                  className="live-agent"
                  onClick={() => openTeam(s.id)}
                  title={'Open ' + team.role + ' · ' + label}
                >
                  <span className="live-agent-line">
                    <strong>{team.role}</strong>
                    {label}
                    <ArrowUpRight size={14} aria-hidden />
                  </span>
                  <span className={'live-agent-line ' + s.status}>
                    <StatusIcon status={s.status} />
                    {status}
                  </span>
                  <span className="live-agent-detail" dir="auto">
                    {text || task}
                  </span>
                  {file && (
                    <span className="live-agent-file" title={file}>
                      {file}
                    </span>
                  )}
                  <span
                    className="live-agent-meta"
                    title={tokens !== undefined ? tokens.toLocaleString() + ' reported tokens' : undefined}
                  >
                    {names[s.provider]} · {usage}
                    {cache !== undefined && ' · ' + compact.format(cache) + ' cached'}
                  </span>
                </button>
              )
            })}
          </div>
          {total !== undefined && (
            <div className="live-agents-totals">
              {total.toLocaleString()} reported tokens across visible agents
              {!!cached.length &&
                ' · ' +
                  cached.reduce((n, value) => n + BigInt(value), 0n).toLocaleString() +
                  ' cached input tokens in latest reports'}
            </div>
          )}
        </>
      )}
    </section>
  )
}
