import {active, type Session} from '../../../packages/shared/src/model'
import {milestoneWorkers} from '../../../packages/shared/src/team'
import {wallTimeline, type WallTimelineView} from './wallTimeline'

// Even malformed saved roles must never put free-form text on the clipboard.
const roles = new Set(['Lead', ...milestoneWorkers(true).map(worker => worker.role)])

function milestoneStatus(lead: Session, view: WallTimelineView): string {
  if (view.finished) return 'Completed'
  if (view.failed) return 'Failed'
  if (view.paused) return 'Paused'
  if (active(lead)) return 'Running'
  return 'Incomplete'
}

function reviewLabel(lead: Session, view: WallTimelineView): string {
  const verdict = lead.team?.verdict ?? view.verdict
  if (verdict === 'approved') return 'Review approved'
  if (verdict === 'changes') return 'Changes requested'
  if (view.notes.includes('Review skipped')) return 'Review skipped'
  if (verdict === 'unverified') return 'Review unverified'
  return 'Review pending'
}

function checksLabel(lead: Session): string {
  const status = lead.team?.checkResult?.status
  if (status === 'passed') return 'Checks passed'
  if (status === 'failed') return 'Checks failed'
  if (status === 'unavailable') return 'Checks unavailable'
  return 'Checks not run'
}

function roleName(session: Session): string | undefined {
  const role = session.team?.role?.trim()
  return role && roles.has(role) ? role : undefined
}

function teamRoles(lead: Session, members: readonly Session[]): string {
  return [lead, ...members].map(roleName).filter(Boolean).join(', ') || 'Unavailable'
}

function completedPhases(view: WallTimelineView): string {
  const completed = view.phases
    .filter(phase => phase.status === 'completed')
    .map(phase => {
      const label = phase.id === 'completed' ? 'Finalizing' : phase.label
      return phase.elapsed ? label + ' · ' + phase.elapsed : label
    })
  return completed.length ? completed.join(', ') : 'None'
}

function retriesLine(lead: Session, members: readonly Session[], view: WallTimelineView): string {
  if (view.retries <= 0) return '0'
  const parts = [lead, ...members]
    .filter(session => (session.team?.retries ?? 0) > 0)
    .map(session => (roleName(session) ?? 'Agent') + ' ' + session.team!.retries)
  const detail = parts.length ? view.retries + ' (' + parts.join(', ') + ')' : String(view.retries)
  return view.retryLimit !== undefined ? detail + ' · limit per agent ' + view.retryLimit : detail
}

function repairsLine(view: WallTimelineView): string {
  return view.repairLimit ? view.repairs + ' of ' + view.repairLimit : String(view.repairs)
}

export function formatMilestoneSummary(lead: Session, members: readonly Session[], now: number): string | undefined {
  const view = wallTimeline(lead, members, now)
  if (!view) return undefined
  return [
    '# Milestone summary',
    '',
    '- Status: ' + milestoneStatus(lead, view),
    '- Elapsed: ' + (view.totalElapsed ?? 'unavailable'),
    '- Team: ' + teamRoles(lead, members),
    '- Completed phases: ' + completedPhases(view),
    '- **' + reviewLabel(lead, view) + '**',
    '- **' + checksLabel(lead) + '**',
    '- Retries: ' + retriesLine(lead, members, view),
    '- Repairs: ' + repairsLine(view),
  ].join('\n')
}
