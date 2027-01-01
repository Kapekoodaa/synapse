import { expect, it } from 'vitest'
import { runReport } from '../apps/web/src/runReport'

const stats = {
  tokens: 1234,
  elapsed: 2500,
  attempts: 4,
  completed: 2,
  total: 3,
  repairs: 1,
  clarifications: 5,
  approved: 2,
  missing: 0,
}
it('copies a readable Markdown report with independent counters and rounded runtime', () => {
  expect(runReport(stats)).toBe(
    [
      '## Run history',
      '',
      '- 2/3 steps',
      '- 4 attempts',
      '- 1234 reported tokens',
      '- 3s runtime',
      '- 1 repair',
      '- 5 clarifications',
      '- 2 approved reviews',
    ].join('\n'),
  )
})
it('flags missing teams without inventing repairs or reviews', () => {
  const text = runReport({ ...stats, missing: 2, approved: 0, repairs: 0, elapsed: 499 })
  expect(text).toContain('Incomplete · 2 missing team records')
  expect(text).toContain('0 approved reviews')
  expect(text).toContain('0 repairs')
  expect(text).toContain('0s runtime')
})
