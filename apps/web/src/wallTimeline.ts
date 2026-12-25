import {active, type PhaseClock, type ReviewVerdict, type Session, type TeamPhase} from '../../../packages/shared/src/model'
import {elapsedTime} from './timeline'

export const wallPhases = ['planning', 'building', 'reviewing', 'repairing', 'completed'] as const
export type WallPhaseId = typeof wallPhases[number]
export type WallPhaseStatus = 'completed' | 'pending' | 'failed'

export interface WallPhaseView {
  id: WallPhaseId
  label: string
  status: WallPhaseStatus
  current: boolean
  elapsed?: string
}

export interface WallTimelineView {
  phases: WallPhaseView[]
  totalElapsed?: string
  current?: WallPhaseId
  finished: boolean
  failed: boolean
  paused: boolean
  repairs: number
  repairLimit?: number
  clarifying: boolean
  retries: number
  retryLimit?: number
  verdict?: ReviewVerdict
  notes: string[]
}

const labels: Record<WallPhaseId, string> = {
  planning: 'Planning',
  building: 'Building',
  reviewing: 'Reviewing',
  repairing: 'Repairing',
  completed: 'Completed',
}

const clocks: Record<WallPhaseId, TeamPhase[]> = {
  planning: ['preparing', 'planning'],
  building: ['workers'],
  reviewing: ['reviewing'],
  repairing: ['repairing'],
  completed: ['synthesizing'],
}

function wallPhase(step: TeamPhase): WallPhaseId {
  if (step === 'preparing' || step === 'planning') return 'planning'
  if (step === 'workers') return 'building'
  if (step === 'reviewing') return 'reviewing'
  if (step === 'repairing') return 'repairing'
  return 'completed'
}

function finiteMs(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
}

function clockMs(clock: PhaseClock | undefined, live: boolean, now: number): number | undefined {
  if (!clock) return undefined
  const closed = finiteMs(clock.elapsed) ? clock.elapsed : undefined
  const started = finiteMs(clock.started) ? clock.started : undefined
  if (closed === undefined && started === undefined) return undefined
  if (started === undefined) return closed
  if (!live || !finiteMs(now) || started > now) return closed
  return (closed ?? 0) + (now - started)
}

function phaseMilliseconds(
  times: Partial<Record<TeamPhase, PhaseClock>> | undefined,
  id: WallPhaseId,
  live: boolean,
  now: number,
): number | undefined {
  if (!times) return undefined
  let total: number | undefined
  for (const step of clocks[id]) {
    const ms = clockMs(times[step], live, now)
    if (ms === undefined) continue
    total = (total ?? 0) + ms
  }
  return total
}

function recordedStep(lead: Session): TeamPhase | undefined {
  if (active(lead) && lead.team?.phase) return lead.team.phase
  return lead.team?.checkpoint?.step
}

function finishEvidence(lead: Session): boolean {
  const team = lead.team
  return !!team && team.workflow === 'milestone' && lead.status === 'complete' && !team.checkpoint && team.verdict !== undefined
}

function reviewRan(lead: Session, members: readonly Session[]): boolean {
  const team = lead.team
  if (!team) return false
  if (team.reviewRevision || team.verdict === 'approved' || team.verdict === 'changes' || (team.repairs ?? 0) > 0) return true
  return members.some(member => !!member.team?.reviewRevision || !!member.team?.clarifying)
}

function reached(step: TeamPhase | undefined, finished: boolean, id: WallPhaseId, repairs: number, reviewed: boolean): boolean {
  if (finished) {
    if (id === 'repairing') return repairs > 0
    if (id === 'reviewing') return reviewed
    return true
  }
  if (!step) return false
  if (id === 'planning') return step === 'workers' || step === 'reviewing' || step === 'repairing' || step === 'synthesizing'
  if (id === 'building') return step === 'reviewing' || step === 'repairing' || step === 'synthesizing'
  if (id === 'reviewing') return reviewed && (step === 'repairing' || step === 'synthesizing')
  if (id === 'repairing') return repairs > 0 && step !== 'repairing' && (step === 'reviewing' || step === 'synthesizing')
  return false
}

export function wallTimeline(lead: Session, members: readonly Session[], now: number): WallTimelineView | undefined {
  const team = lead.team
  if (team?.workflow !== 'milestone') return undefined

  const finished = finishEvidence(lead)
  const step = finished ? undefined : recordedStep(lead)
  const synthesizing = !finished && step === 'synthesizing'
  const current = finished || synthesizing ? 'completed' : step ? wallPhase(step) : undefined
  const failed = !finished && lead.status === 'error' && current !== undefined
  const paused = !finished && !failed && (lead.status === 'stopped' || lead.status === 'disconnected') && !!team.checkpoint
  const repairs = team.repairs ?? 0
  const reviewed = reviewRan(lead, members)
  const clarifying = !!team.clarifications || members.some(member => member.team?.clarifying) || !!team.clarifying
  const retries = [lead, ...members].reduce((sum, session) => sum + (session.team?.retries ?? 0), 0)
  const live = active(lead)
  const times = team.checkpoint?.phaseTimes ?? team.phaseTimes

  let total: number | undefined
  const phases = wallPhases.map(id => {
    const isCurrent = current === id
    const ms = phaseMilliseconds(times, id, live && isCurrent, now)
    if (ms !== undefined) total = (total ?? 0) + ms
    const status: WallPhaseStatus = failed && isCurrent ? 'failed'
      : finished && id === 'completed' ? 'completed'
        : reached(step, finished, id, repairs, reviewed) ? 'completed'
          : 'pending'
    return {
      id,
      label: id === 'completed' && synthesizing ? 'Finalizing' : labels[id],
      status,
      current: isCurrent,
      elapsed: ms === undefined ? undefined : elapsedTime(0, ms),
    }
  })

  const notes: string[] = []
  if (repairs > 0) {
    const limit = team.checkpoint?.repairLimit
    notes.push(limit ? 'Repair ' + repairs + ' of ' + limit : repairs === 1 ? '1 repair' : repairs + ' repairs')
  }
  if (clarifying) notes.push('Reviewer clarification')
  if (retries > 0) {
    notes.push(retries === 1 ? '1 retry' : retries + ' retries')
  }
  if ((finished || synthesizing) && !reviewed) notes.push('Review skipped')
  if (failed) notes.push('Stopped with an error')
  else if (paused && current) notes.push('Paused at ' + (synthesizing ? 'Finalizing' : labels[current]))

  return {
    phases,
    totalElapsed: total === undefined ? undefined : elapsedTime(0, total),
    current,
    finished,
    failed,
    paused,
    repairs,
    repairLimit: team.checkpoint?.repairLimit,
    clarifying,
    retries,
    retryLimit: team.checkpoint?.retryLimit,
    verdict: team.verdict,
    notes,
  }
}
