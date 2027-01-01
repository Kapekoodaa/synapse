import { useState } from 'react'
import type { Roadmap } from '../../../packages/shared/src/roadmap'
import type { Session } from '../../../packages/shared/src/model'
import { copyPlainText } from './clipboard'
import { runHistoryStats } from './runHistoryStats'
import { runReport } from './runReport'
import { RunTokenBars } from './RunTokenBars'

export function RunHistory({ map, sessions }: { map: Roadmap; sessions: Session[] }) {
  const [feedback, setFeedback] = useState('')
  const stats = runHistoryStats(map, sessions)
  const history = map.history ?? []
  const values = history.map((entry) =>
    entry.outcome === 'Running'
      ? map.runStartTokens === undefined
        ? null
        : Math.max(0, map.tokens - map.runStartTokens)
      : (entry.tokens ?? null),
  )
  const incomplete = sessions.some((s) => !s.usage || s.team?.restartUsage?.includes(null))
  const warning = incomplete ? 'Some token reports are missing. Totals may be incomplete.' : ''
  const report = [runReport(stats), warning].filter(Boolean).join('\n\n')
  return (
    <div className="run-history">
      <strong>
        {stats.tokens.toLocaleString()} reported tokens · {Math.round(stats.elapsed / 1000)}s total
      </strong>
      <span>
        {stats.attempts} team {stats.attempts === 1 ? 'attempt' : 'attempts'} · {stats.approved} approved
      </span>
      <span>
        Repairs {stats.repairs} · Clarifications {stats.clarifications}
      </span>
      {stats.missing > 0 && <span>Missing team records · {stats.missing}</span>}
      {warning && <span>{warning}</span>}
      <small>Share of reported tokens across displayed runs</small>
      <RunTokenBars values={values} />
      {history.map((entry, i) => (
        <div className="mission-metrics" key={entry.started}>
          <time>
            Run {i + 1} · {new Date(entry.started).toLocaleString()}
          </time>
          <span>
            {entry.outcome}
            {entry.outcome !== 'Running' && ' · ' + Math.round(entry.elapsed / 1000) + 's'}
          </span>
        </div>
      ))}
      <button
        className="btn sm"
        onClick={async () => {
          setFeedback((await copyPlainText(report)) ? 'Report copied' : 'Could not copy report')
        }}
      >
        Copy report
      </button>
      <span role="status">{feedback}</span>
    </div>
  )
}
