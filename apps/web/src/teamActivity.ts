import {active, type Entry, type Session} from '../../../packages/shared/src/model'
import {coordinating, quietAfterMs} from './agentTiming'
import {elapsedTime} from './timeline'

const empty: readonly Entry[] = []

export interface TeamActivityState {
  running: number
  completed: number
  waiting: number
  failed: number
  stopped: number
  disconnected: number
  quiet: number
  elapsed: string
  live: boolean
}

function recordedEnd(member: Session, entries: readonly Entry[]): number {
  return Math.max(entries.at(-1)?.time ?? member.updated, member.updated)
}

function teamStart(member: Session, entries: readonly Entry[]): number {
  for (const entry of entries) {
    if (entry.type === 'user') return entry.time
  }
  return entries[0]?.time ?? member.updated
}

export function teamActivity(
  lead: Session,
  members: readonly Session[],
  events: Record<string, readonly Entry[]>,
  now: number,
  streamTimes?: Record<string, number>,
): TeamActivityState {
  let running = 0
  let completed = 0
  let waiting = 0
  let failed = 0
  let stopped = 0
  let disconnected = 0
  let quiet = 0
  let start = Infinity
  let end = 0

  const supervising = coordinating(lead) && members.some(active)
  for (const member of [lead, ...members]) {
    if (member.status === 'running') running++
    else if (member.status === 'waiting') waiting++
    else if (member.status === 'complete') completed++
    else if (member.status === 'error') failed++
    else if (member.status === 'stopped') stopped++
    else if (member.status === 'disconnected') disconnected++

    const entries = events[member.id] ?? empty
    if (active(member) && !(member === lead && supervising) && now - Math.max(entries.at(-1)?.time ?? member.updated, streamTimes?.[member.id] ?? 0) >= quietAfterMs) quiet++
    start = Math.min(start, teamStart(member, entries))
    end = Math.max(end, recordedEnd(member, entries))
  }

  const live = running > 0 || waiting > 0
  if (!Number.isFinite(start)) start = lead.updated
  return {
    running,
    completed,
    waiting,
    failed,
    stopped,
    disconnected,
    quiet,
    elapsed: elapsedTime(start, live ? now : end),
    live,
  }
}
