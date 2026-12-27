import { describe, expect, it } from 'vitest'
import { retrySummary } from '../apps/web/src/retrySummary'

describe('retrySummary', () => {
  it('counts mixed numeric and missing reports across members without counting earlier turns twice', () => {
    const team = Object.freeze({ restartUsage: Object.freeze([10, null, 5]), priorTokens: 200 })
    const members = Object.freeze([{ team, usage: { inputTokens: 40 } }, { team: { restartUsage: [0] } }])
    expect(retrySummary(members)).toEqual({ restarts: 4, reportedTokens: 15, missing: 1 })
  })

  it('ignores absent and empty histories', () => {
    const empty = { restarts: 0, reportedTokens: 0, missing: 0 }
    expect(retrySummary([])).toEqual(empty)
    expect(retrySummary([{}, { team: {} }, { team: { restartUsage: [] } }])).toEqual(empty)
  })

  it('distinguishes all missing reports from measured zero usage', () => {
    expect(retrySummary([{ team: { restartUsage: [null, null] } }])).toEqual({
      restarts: 2,
      reportedTokens: 0,
      missing: 2,
    })
    expect(retrySummary([{ team: { restartUsage: [0] } }])).toEqual({
      restarts: 1,
      reportedTokens: 0,
      missing: 0,
    })
  })
})
