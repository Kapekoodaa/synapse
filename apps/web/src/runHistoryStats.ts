import { reviewTotals } from './reviewTotals'

export function runHistoryStats(
  map: {
    tokens: number
    elapsed: number
    steps: readonly { state: string; leadId?: string; previous?: readonly string[] }[]
  },
  sessions: readonly {
    id: string
    team?: { leadId: string; repairs?: number; clarifications?: number; verdict?: string }
  }[],
) {
  const ids = new Set(
    map.steps.flatMap((step) => [...(step.previous ?? []), ...(step.leadId ? [step.leadId] : [])]),
  )
  const attempts = ids.size
  const leads = sessions.filter((s) => s.id === s.team?.leadId && ids.delete(s.id))
  return {
    tokens: map.tokens,
    elapsed: map.elapsed,
    attempts,
    completed: map.steps.filter((s) => s.state === 'integrated').length,
    total: map.steps.length,
    ...reviewTotals(leads),
    approved: leads.filter((s) => s.team?.verdict === 'approved').length,
    missing: ids.size,
  }
}
