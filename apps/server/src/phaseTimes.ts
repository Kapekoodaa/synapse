import type {PhaseClock, TeamPhase} from '../../../packages/shared/src/model'

type CheckpointClock = {
  phaseTimes?: Partial<Record<TeamPhase, PhaseClock>>
}

function finiteTime(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
}

function closeClock(clock: PhaseClock, now: number): void {
  if (!finiteTime(clock.started) || !finiteTime(now)) {
    delete clock.started
    return
  }
  const delta = Math.max(0, now - clock.started)
  clock.elapsed = (finiteTime(clock.elapsed) ? clock.elapsed : 0) + delta
  delete clock.started
}

/** Close every open visit. Used when a milestone pauses or fails at a known time. */
export function closePhaseTimes(checkpoint: CheckpointClock, now = Date.now()): void {
  const times = checkpoint.phaseTimes
  if (!times) return
  for (const clock of Object.values(times)) {
    if (clock) closeClock(clock, now)
  }
}

/** Drop open visits after a restart. The stop time is unknown, so do not invent elapsed. */
export function dropOpenPhaseTimes(checkpoint: CheckpointClock): void {
  const times = checkpoint.phaseTimes
  if (!times) return
  for (const clock of Object.values(times)) {
    if (clock) delete clock.started
  }
}

/** Record a real start for this step and close any other open visit. */
export function openPhaseTime(checkpoint: CheckpointClock, step: TeamPhase, now = Date.now()): void {
  if (!finiteTime(now)) return
  const times = checkpoint.phaseTimes ?? (checkpoint.phaseTimes = {})
  for (const [phase, clock] of Object.entries(times) as [TeamPhase, PhaseClock | undefined][]) {
    if (phase !== step && clock?.started !== undefined) closeClock(clock, now)
  }
  const clock = times[step] ?? (times[step] = {})
  if (!finiteTime(clock.started)) clock.started = now
}
