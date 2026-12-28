import { describe, expect, it } from 'vitest'
import { reviewTotals } from '../apps/web/src/reviewTotals'

describe('reviewTotals', () => {
  it('ignores teamless sessions, absent counts, and worker copies of the repair number', () => {
    const zero = { repairs: 0, clarifications: 0 }
    expect(reviewTotals([])).toEqual(zero)
    expect(reviewTotals([
      { id: 'plain' },
      { id: 'lead', team: { leadId: 'lead' } },
      { id: 'worker', team: { leadId: 'lead', repairs: 2, clarifications: 1 } },
    ])).toEqual(zero)
  })

  it('sums each attempt once, keeping the first row for a repeated lead without mutating input', () => {
    const team = Object.freeze({ leadId: 'first', repairs: 2, clarifications: 1 })
    const members = Object.freeze([
      Object.freeze({ id: 'first', team }),
      { id: 'first', team: { leadId: 'first', repairs: 100 } },
      { id: 'second', team: { leadId: 'second', clarifications: 3 } },
      { id: 'third', team: { leadId: 'third', repairs: 1 } },
    ])
    expect(reviewTotals(members)).toEqual({ repairs: 3, clarifications: 4 })
  })
})
