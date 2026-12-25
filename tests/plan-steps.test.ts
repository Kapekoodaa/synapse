import {describe, expect, it} from 'vitest'
import {preservePlanSteps, type PlanStep} from '../apps/web/src/planSteps'

const steps = (...rows: Array<[string, boolean]>): PlanStep[] => rows.map(([text, done]) => ({text, done}))

describe('preservePlanSteps', () => {
  it('keeps a completed milestone checked after punctuation or a modest reword', () => {
    const previous = steps(['Check input', true], ['Verify output', false])
    expect(preservePlanSteps(previous, ['Check input.', 'Verify output'])).toEqual(
      steps(['Check input.', true], ['Verify output', false]),
    )
    expect(preservePlanSteps(previous, ['Check the input', 'Verify output'])).toEqual(
      steps(['Check the input', true], ['Verify output', false]),
    )
  })

  it('matches unchanged lines across reorder, including after a rename', () => {
    const previous = steps(['Check input', true], ['Verify output', false], ['Ship notes', true])
    expect(preservePlanSteps(previous, ['Ship notes', 'Check input', 'Verify output'])).toEqual(
      steps(['Ship notes', true], ['Check input', true], ['Verify output', false]),
    )
    expect(preservePlanSteps(previous, ['Verify output', 'Ship notes.', 'Check input'])).toEqual(
      steps(['Verify output', false], ['Ship notes.', true], ['Check input', true]),
    )
  })

  it('keeps a renamed completed step when a new line is inserted, without checking the insert', () => {
    const previous = steps(['Check input', true], ['Verify output', false])
    expect(preservePlanSteps(previous, ['New draft', 'Check input.', 'Verify output'])).toEqual(
      steps(['New draft', false], ['Check input.', true], ['Verify output', false]),
    )
    expect(preservePlanSteps(previous, ['Check the input', 'Verify output', 'Write notes'])).toEqual(
      steps(['Check the input', true], ['Verify output', false], ['Write notes', false]),
    )
  })

  it('does not copy done state onto inserted or replaced lines', () => {
    const previous = steps(['Check input', true], ['Verify output', true])
    expect(preservePlanSteps(previous, ['Check input', 'Draft notes', 'Verify output'])).toEqual(
      steps(['Check input', true], ['Draft notes', false], ['Verify output', true]),
    )
    expect(preservePlanSteps(previous, ['Verify output', 'Write docs'])).toEqual(
      steps(['Verify output', true], ['Write docs', false]),
    )
    expect(preservePlanSteps(previous, ['Write docs'])).toEqual(steps(['Write docs', false]))
  })

  it('leaves an incomplete renamed step unchecked', () => {
    const previous = steps(['Check input', false], ['Verify output', true])
    expect(preservePlanSteps(previous, ['Check input.', 'Verify output'])).toEqual(
      steps(['Check input.', false], ['Verify output', true]),
    )
  })
})

it('does not infer completion from a shared verb or an ambiguous rename', () => {
  const previous = steps(['Test', true], ['Review', true])
  expect(preservePlanSteps(previous, ['Test release', 'Review.', 'Review!']).some(x => x.done)).toBe(false)
})
