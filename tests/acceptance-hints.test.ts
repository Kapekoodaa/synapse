import { expect, it } from 'vitest'
import { acceptanceHints } from '../packages/shared/src/acceptanceHints'

const MARKER = 'MARKER-ALPHA'

function assertBounds(hints: string[]) {
  expect(hints.length).toBeGreaterThanOrEqual(1)
  expect(hints.length).toBeLessThanOrEqual(3)
  for (const hint of hints) {
    expect(hint).not.toContain(MARKER)
    expect(hint.length).toBeGreaterThan(0)
  }
}

it('returns keyboard and narrow-screen checks for UI tasks', () => {
  const hints = acceptanceHints('Update the UI ' + MARKER)
  assertBounds(hints)
  expect(hints.some((h) => /keyboard/i.test(h))).toBe(true)
  expect(hints.some((h) => /narrow/i.test(h))).toBe(true)
})

it('returns validation and error checks for API work', () => {
  const hints = acceptanceHints('Add an API endpoint ' + MARKER)
  assertBounds(hints)
  expect(hints.some((h) => /validation/i.test(h))).toBe(true)
  expect(hints.some((h) => /error/i.test(h))).toBe(true)
})

it('returns a regression test for bug fixes', () => {
  const hints = acceptanceHints('Fix the login bug ' + MARKER)
  assertBounds(hints)
  expect(hints.some((h) => /regression/i.test(h))).toBe(true)
})

it('falls back to a generic verification check when unmatched', () => {
  const hints = acceptanceHints('Write the weekly notes ' + MARKER)
  assertBounds(hints)
  expect(hints).toEqual(['Verify the change against the stated goal with a focused check.'])
})

it('keeps mixed tasks within 1 to 3 criteria and covers each matched concern', () => {
  const hints = acceptanceHints('Fix the UI and API ' + MARKER)
  assertBounds(hints)
  expect(hints.some((h) => /keyboard|narrow/i.test(h))).toBe(true)
  expect(hints.some((h) => /validation|error/i.test(h))).toBe(true)
  expect(hints.some((h) => /regression/i.test(h))).toBe(true)
})

it('matches keywords case-insensitively', () => {
  const ui = acceptanceHints('Polish the Ui layout')
  const api = acceptanceHints('Harden the Api route')
  const bug = acceptanceHints('BUG in checkout')
  expect(ui.some((h) => /keyboard/i.test(h))).toBe(true)
  expect(api.some((h) => /validation/i.test(h))).toBe(true)
  expect(bug.some((h) => /regression/i.test(h))).toBe(true)
})

it('ignores partial-word matches', () => {
  const hints = acceptanceHints('Build the capital suite and debug prefixing')
  assertBounds(hints)
  expect(hints).toEqual(['Verify the change against the stated goal with a focused check.'])
})

it('never echoes the task text', () => {
  const task = 'Ship ' + MARKER + ' after review'
  const hints = acceptanceHints(task)
  assertBounds(hints)
  expect(hints.join(' ')).not.toContain(task)
})
