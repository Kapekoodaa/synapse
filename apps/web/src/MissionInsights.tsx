import { useState } from 'react'
import { names, type Provider, type Session } from '../../../packages/shared/src/model'
import type { Roadmap } from '../../../packages/shared/src/roadmap'
import { MissionSection } from './MissionSection'
import { reviewTotals } from './reviewTotals'
import { retrySummary } from './retrySummary'
import { roleShares, roleUsage } from './roleUsage'
import './missionInsights.css'

function shareLabel(percent: number | null) {
  return percent === null ? '—' : percent.toFixed(1) + '%'
}

export function UsageBreakdown({ map, sessions }: { map: Roadmap; sessions: Session[] }) {
  const [step, setStep] = useState(0)
  const [attempt, setAttempt] = useState(0)
  if (!sessions.length) return null
  const selected = map.steps[step - 1]
  const attempts = selected
    ? [...(selected.previous ?? []), ...(selected.leadId ? [selected.leadId] : [])]
    : []
  const ids = new Set(attempt ? attempts.slice(attempt - 1, attempt) : attempts)
  const members = sessions.filter(
    (s) => s.projectId === map.projectId && s.team && (!step || ids.has(s.team.leadId)),
  )
  const reviews = reviewTotals(members)
  const retries = retrySummary(members)
  const rows = roleShares(roleUsage(members))
  const total = rows.reduce((n, r) => n + r.tokens, 0)
  const missing = rows.reduce((n, r) => n + r.missing, 0)

  return (
    <MissionSection label="Usage by role" className="mission-insights">
      <div className="mission-actions">
        <select
          aria-label="Usage for step"
          value={step}
          onChange={(e) => {
            setStep(+e.target.value)
            setAttempt(0)
          }}
        >
          <option value={0}>All steps</option>
          {map.steps.map((_, i) => (
            <option key={i} value={i + 1}>
              Step {i + 1}
            </option>
          ))}
        </select>
        {!!step && (
          <select
            aria-label="Usage for attempt"
            value={attempt}
            onChange={(e) => setAttempt(+e.target.value)}
          >
            <option value={0}>All attempts</option>
            {attempts.map((id, i) => (
              <option key={id} value={i + 1}>
                Attempt {i + 1}
              </option>
            ))}
          </select>
        )}
        <strong>{total.toLocaleString()} reported tokens</strong>
      </div>
      {(reviews.clarifications > 0 || reviews.repairs > 0) && (
        <p className="review-summary">
          {reviews.clarifications} review {reviews.clarifications === 1 ? 'clarification' : 'clarifications'} ·{' '}
          {reviews.repairs} {reviews.repairs === 1 ? 'repair' : 'repairs'}
        </p>
      )}
      {retries.restarts > 0 && (
        <p className="restart-summary">
          {retries.restarts} {retries.restarts === 1 ? 'role restart' : 'role restarts'} ·{' '}
          {retries.restarts > retries.missing &&
            <>The total includes {retries.reportedTokens.toLocaleString()} tokens reported before restart. </>}
          {retries.missing > 0 &&
            <>{retries.missing} {retries.missing === 1 ? 'report missing' : 'reports missing'}. Usage is incomplete.</>}
        </p>
      )}
      {!!rows.length && total === 0 && (
        <p>No reported tokens for this selection. Percentages are unavailable.</p>
      )}
      {rows.map((r) => (
        <div className={'usage-breakdown' + (r.highest ? ' highest' : '')} key={r.role}>
          <span className="usage-role">
            <span>{r.role}</span>
            {r.highest && <span className="usage-highest-label">Highest</span>}
            {r.missing > 0 && <span className="usage-incomplete-label">Incomplete</span>}
          </span>
          <meter
            aria-label={
              r.role +
              ' share of reported tokens' +
              (r.percent === null ? '' : ', ' + shareLabel(r.percent)) +
              (r.highest ? ', highest' : '') +
              (r.missing > 0 ? ', incomplete' : '')
            }
            min={0}
            max={total || 1}
            value={r.tokens}
          />
          <span className="usage-amount">
            {r.tokens === 0 && r.missing ? '—' : r.tokens.toLocaleString()}
            {r.missing > 0 ? '*' : ''}
            {r.percent !== null && ' · ' + shareLabel(r.percent)}
          </span>
        </div>
      ))}
      {members.map((s) => {
        if (!s.team?.restartUsage?.length) return null
        const n = map.steps.findIndex(
          (item) => item.leadId === s.team!.leadId || item.previous?.includes(s.team!.leadId),
        )
        const lead = s.team.leadId
        const attempt = [...(map.steps[n]?.previous ?? []), map.steps[n]?.leadId].indexOf(lead) + 1
        return (
          <p key={s.id}>
            Step {n + 1} · Attempt {attempt} · {s.team.role} before each restart:{' '}
            {s.team.restartUsage
              .map((n) => (n === null ? 'no report' : n.toLocaleString() + ' tokens'))
              .join(' · ')}
          </p>
        )
      })}
      {!members.length && <p>No agent sessions for this selection yet.</p>}
      {!!missing && (
        <p>
          * {missing} {missing === 1 ? 'session has' : 'sessions have'} no current usage report. Totals may be
          incomplete.
        </p>
      )}
      <small className="muted">Includes earlier turns and cached input. Reports can arrive late.</small>
    </MissionSection>
  )
}

export type Redirect = { step: number; provider: Provider; model: string; text: string }
export function RedirectStep({
  map,
  choices,
  disabled,
  save,
}: {
  map: Roadmap
  choices: Provider[]
  disabled: boolean
  save: (r: Redirect) => void
}) {
  const available = map.steps.flatMap((s, i) =>
    ['pending', 'blocked', 'running'].includes(s.state) ? [i + 1] : [],
  )
  const initial = (n: number) => {
    const s = map.steps[n - 1]
    return {
      step: n,
      text: s?.text ?? '',
      provider: s?.redirected?.provider ?? map.provider,
      model: s?.redirected?.model ?? map.model,
    }
  }
  const [draft, setDraft] = useState(() => initial(available[0]))
  const [review, setReview] = useState(false)
  if (!available.length) return null
  return (
    <MissionSection label="Redirect a step" className="mission-insights">
      <fieldset className="redirect-step" disabled={disabled}>
        <div className="mission-actions">
          <select
            aria-label="Step to redirect"
            disabled={review}
            value={draft.step}
            onChange={(e) => setDraft(initial(+e.target.value))}
          >
            {available.map((n) => (
              <option key={n} value={n}>
                Step {n}
              </option>
            ))}
          </select>
          <select
            aria-label="New team provider"
            disabled={review}
            value={draft.provider}
            onChange={(e) => setDraft({ ...draft, provider: e.target.value as Provider, model: '' })}
          >
            {choices.map((p) => (
              <option key={p} value={p}>
                {names[p]}
              </option>
            ))}
          </select>
          <input
            aria-label="New team model"
            disabled={review}
            placeholder="Default model"
            value={draft.model}
            maxLength={128}
            onChange={(e) => setDraft({ ...draft, model: e.target.value.trim() })}
          />
        </div>
        <textarea
          aria-label="Updated step instructions"
          disabled={review}
          value={draft.text}
          maxLength={4000}
          rows={3}
          onChange={(e) => setDraft({ ...draft, text: e.target.value })}
        />
        <p>
          Resume starts a fresh team for this step. All roles use the selected provider and model. Attached
          memories stay selected. Previous worktrees are kept. Automatic Apply turns off.
        </p>
        <div className="mission-actions">
          {review && (
            <button type="button" className="btn sm" onClick={() => setReview(false)}>
              Edit
            </button>
          )}
          <button
            type="button"
            className="btn sm"
            disabled={!draft.text.trim() || !choices.includes(draft.provider)}
            onClick={() => (review ? save(draft) : setReview(true))}
          >
            {review ? 'Confirm redirect' : 'Review redirect'}
          </button>
        </div>
      </fieldset>
    </MissionSection>
  )
}
