import {active, type Entry, type Session} from '../../../packages/shared/src/model'
import {elapsedTime} from './timeline'

export const quietAfterMs = 90000

export function coordinating(member: Session) {
  const phase = member.team?.phase
  return member.status === 'running' && (phase === 'workers' || phase === 'reviewing' || phase === 'repairing')
}

// Show only known action names. Tool payloads, paths and provider errors stay in the log.
export function activityHint(member: Session, entries: readonly Entry[], streamTime = 0): string {
  const last = entries.findLast(entry => entry.type !== 'info')
  if (member.status === 'disconnected') return 'Check the connection and remote work before retrying.'
  if (member.status === 'error') {
    if (last?.type !== 'error') return ''
    if (/^Grok tool limit reached/i.test(last.text)) {
      return member.writable ? 'Tool limit reached. Check partial edits before retrying.' : 'Tool limit reached. Narrow the assignment.'
    }
    if (/token (budget|limit|headroom)|allowance exhausted/i.test(last.text)) return 'Check the remaining token budget before resuming.'
    if (/provider sign-in|not authenticated|authentication failed/i.test(last.text)) return 'Check the provider sign-in.'
    return ''
  }
  if (member.status !== 'running' || coordinating(member)) return ''
  if (streamTime > (last?.time ?? 0)) return 'Last update · output'
  if (last?.type !== 'tool') return ''
  const tool = /^(read|write|edit|grep|glob|shell)$/i.exec(last.text)?.[1]
  return 'Last tool · ' + (tool ?? 'other')
}

export interface AgentActivityState {
  start: number
  end: number
  elapsed: string
  quiet: boolean
  incomplete: boolean
  live: boolean
  lastActivity: number
  explanation: string
}

// A user entry is itself meaningful, so the backwards scan never
// reaches into a previous turn. Routine info must not reset the clock.
function lastMeaningfulActivity(entries: readonly Entry[], fallback: number): number {
  for (let i = entries.length - 1; i >= 0; i--) {
    if (entries[i].type !== 'info') return entries[i].time
  }
  return entries[0]?.time ?? fallback
}

function activityExplanation(member: Session, quiet: boolean): string {
  if (member.status === 'waiting') return 'Waiting for approval.'
  if (member.status === 'running' && quiet) return 'No progress update for 90s or more.'
  return ''
}

export function agentActivity(member: Session, entries: readonly Entry[], now: number, streamTime = 0): AgentActivityState {
  let userStart: number | undefined
  for (let i = entries.length - 1; i >= 0; i--) {
    if (entries[i].type === 'user') {
      userStart = entries[i].time
      break
    }
  }
  const start = userStart ?? entries[0]?.time ?? member.updated
  const last = entries.at(-1)?.time ?? member.updated
  const live = active(member)
  const end = live ? now : Math.max(last, member.updated)
  const output = live ? streamTime : 0
  const lastActivity = Math.max(lastMeaningfulActivity(entries, start), output)
  // The team quiet count tracks all log entries. Explanations use only
  // meaningful activity so an informational heartbeat cannot hide a stall.
  const quiet = live && now - Math.max(last, output) >= quietAfterMs
  return {
    start,
    end,
    elapsed: elapsedTime(start, end),
    quiet,
    incomplete: !entries.length || userStart === undefined,
    live,
    lastActivity,
    explanation: activityExplanation(member, now - lastActivity >= quietAfterMs),
  }
}
