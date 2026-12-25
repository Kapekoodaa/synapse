import {useEffect, useState} from 'react'
import {active, type Entry, type Session} from '../../../packages/shared/src/model'
import {agentActivity} from './agentTiming'

function incompleteTitle(entries: readonly Entry[]): string | undefined {
  if (!entries.length) return 'No recorded history. Elapsed time uses this session\'s last update.'
  if (!entries.some(entry => entry.type === 'user'))
    return 'No user start in the recorded history. Elapsed time uses the first available timestamp.'
}

export function AgentActivity({member, entries}: {member: Session; entries: Entry[]}) {
  const live = active(member)
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!live) return
    setNow(Date.now())
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [live, member.id])
  const {elapsed, quiet, incomplete} = agentActivity(member, entries, live ? now : 0)
  const description = 'Elapsed ' + elapsed + (quiet ? ', no recent log' : '')
  const title = incomplete ? description + '. ' + incompleteTitle(entries) : description
  return <span className="wall-activity" title={title}>
    <span>Elapsed </span>{elapsed}{quiet ? ' · quiet' : ''}
  </span>
}
