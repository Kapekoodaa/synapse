import {useEffect, useState} from 'react'
import {active, type Entry, type Session} from '../../../packages/shared/src/model'
import {reportedTokens} from '../../../packages/shared/src/runAllowance'
import {activityHint, agentActivity} from './agentTiming'

function incompleteTitle(entries: readonly Entry[]): string | undefined {
  if (!entries.length) return 'No recorded history. Elapsed time uses this session\'s last update.'
  if (!entries.some(entry => entry.type === 'user'))
    return 'No user start in the recorded history. Elapsed time uses the first available timestamp.'
}

function activityClock(time: number): string {
  return new Date(time).toLocaleTimeString(undefined, {hour: '2-digit', minute: '2-digit', second: '2-digit'})
}

export function AgentActivity({member, entries, streamTime, supervising}: {member: Session; entries: Entry[]; streamTime?: number; supervising?: boolean}) {
  const live = active(member)
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!live) return
    setNow(Date.now())
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [live, member.id])
  const {elapsed, quiet, incomplete, lastActivity, explanation: timing} = agentActivity(member, entries, live ? now : 0, streamTime)
  const explanation = supervising ? '' : timing || activityHint(member, entries, streamTime)
  const tokens = reportedTokens(member)
  const stamp = new Date(lastActivity).toISOString()
  const clock = activityClock(lastActivity)
  const description = 'Elapsed ' + elapsed + ', last activity ' + new Date(lastActivity).toLocaleString()
    + (explanation ? '. ' + explanation : '')
  const title = incomplete ? description + '. ' + incompleteTitle(entries) : description
  return <span className={'wall-activity' + (live ? ' live' : '') + (!supervising && quiet ? ' quiet' : '')} title={title}>
    <span className="wall-elapsed"><span className="wall-activity-label">Elapsed </span>{elapsed}</span>
    <span className="wall-last">
      <span className="wall-activity-label">Last </span>
      <time dateTime={stamp}>{clock}</time>
    </span>
    {(member.usage || tokens > 0) && <span className="wall-usage" title="Reported tokens including earlier passes">
      {tokens.toLocaleString()} tokens
    </span>}
    {explanation && <span className="wall-explain">{explanation}</span>}
  </span>
}
