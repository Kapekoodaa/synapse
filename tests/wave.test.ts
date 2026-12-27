import { expect, it } from 'vitest'
import { firstWave, readySteps, type Roadmap } from '../packages/shared/src/roadmap'

function step(tests = false, ...focus: string[]): Roadmap['steps'][number] {
  return { state: 'pending', text: 'Task', tests, focus, after: [], checkpoint: false }
}

it('keeps the first task and finds more independent teams under the same limit', () => {
  const steps = [step(), step(true), step(), step()]
  expect(readySteps(steps, 6)).toEqual([0, 2, 3])
  expect(firstWave({ steps, capacity: 6, mode: 'supervised' })).toEqual([0])
  expect(firstWave({ steps, capacity: 5 })).toEqual([0, 1])
  expect(firstWave({ steps, capacity: 7 })).toEqual([0, 1, 2])
})

it('defers overlapping paths even on case-insensitive hosts and considers alternative teams', () => {
  const steps = [
    step(false, 'src/X'),
    step(false, 'src/x'),
    step(false, 'a', 'b'),
    step(false, 'a'),
    step(false, 'b'),
  ]
  expect(readySteps(steps, 8)).toEqual([0, 3, 4])
  steps[0].state = 'integrated'
  expect(readySteps(steps, 8)).toEqual([1, 3, 4])
})

it('respects dependencies and saved state without mutating the plan', () => {
  const steps = [step(), step(), step(), step()]
  steps[1].after = [1]
  steps[2].state = 'blocked'
  steps[3].state = 'approved'
  expect(readySteps(steps, 12)).toEqual([0])
  steps[0].state = 'integrated'
  expect(readySteps(steps, 12)).toEqual([1])
  expect(steps[1].state).toBe('pending')
  expect(
    readySteps(
      Array.from({ length: 24 }, () => step()),
      12,
    ),
  ).toEqual([0, 1, 2, 3, 4, 5])
})
