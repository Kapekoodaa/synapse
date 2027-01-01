import { expect, it } from 'vitest'
import { runHistoryStats } from '../apps/web/src/runHistoryStats'

it('separates cumulative values, integrated steps and unique current or retired teams', () => {
  const map = {
    tokens: 12000,
    elapsed: 3500,
    steps: [
      { state: 'integrated', leadId: 'a', previous: ['old', 'old'] },
      { state: 'blocked', leadId: 'missing', previous: ['old'] },
      { state: 'pending' },
    ],
  }
  const lead = { id: 'a', team: { leadId: 'a', repairs: 1, verdict: 'approved' } }
  const stats = runHistoryStats(map, [
    lead,
    { ...lead, team: { ...lead.team, repairs: 100 } },
    { id: 'old', team: { leadId: 'old', clarifications: 2 } },
    { id: 'worker', team: { leadId: 'a', repairs: 50 } },
    { id: 'other', team: { leadId: 'other', repairs: 70 } },
    { id: 'missing' },
  ])
  expect(stats).toEqual({
    tokens: 12000,
    elapsed: 3500,
    attempts: 3,
    completed: 1,
    total: 3,
    repairs: 1,
    clarifications: 2,
    approved: 1,
    missing: 1,
  })
})
it('reports zeros for an empty roadmap', () => {
  expect(runHistoryStats({ tokens: 0, elapsed: 0, steps: [] }, [])).toEqual({
    tokens: 0,
    elapsed: 0,
    attempts: 0,
    completed: 0,
    total: 0,
    repairs: 0,
    clarifications: 0,
    approved: 0,
    missing: 0,
  })
})
