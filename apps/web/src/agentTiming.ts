import {active, type Entry, type Session} from '../../../packages/shared/src/model'
import {elapsedTime} from './timeline'

export const quietAfterMs = 90000

export interface AgentActivityState {
  start: number
  end: number
  elapsed: string
  quiet: boolean
  incomplete: boolean
  live: boolean
}

function lastUserStart(entries: readonly Entry[]): number | undefined {
  for (let i = entries.length - 1; i >= 0; i--) {
    if (entries[i].type === 'user') return entries[i].time
  }
}

export function agentActivity(member: Session, entries: readonly Entry[], now: number): AgentActivityState {
  const userStart = lastUserStart(entries)
  const start = userStart ?? entries[0]?.time ?? member.updated
  const last = entries.at(-1)?.time ?? member.updated
  const live = active(member)
  const end = live ? now : Math.max(last, member.updated)
  return {
    start,
    end,
    elapsed: elapsedTime(start, end),
    quiet: live && now - last >= quietAfterMs,
    incomplete: !entries.length || userStart === undefined,
    live,
  }
}
