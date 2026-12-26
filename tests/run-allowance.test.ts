import { describe, expect, it } from 'vitest'
import { runAllowance } from '../packages/shared/src/runAllowance'

const RETURN_KEYS = ['msLeft', 'tokensLeft']

function expectExactShape(result: { tokensLeft: number | null; msLeft: number }) {
  expect(Object.keys(result).sort()).toEqual(RETURN_KEYS)
  expect(result).toEqual({
    tokensLeft: result.tokensLeft,
    msLeft: result.msLeft,
  })
}

describe('runAllowance', () => {
  it('treats ceiling 0 as unlimited tokens and still computes msLeft', () => {
    const used = 25
    const ceiling = 0
    const elapsedMs = 45_000
    const runtimeMinutes = 2
    const result = runAllowance(used, ceiling, elapsedMs, runtimeMinutes)

    expectExactShape(result)
    expect(result.tokensLeft).toBeNull()
    expect(result.msLeft).toBe(runtimeMinutes * 60000 - elapsedMs)
  })

  it('clamps token and time remainders to 0 when usage is exhausted', () => {
    const result = runAllowance(180, 100, 180_000, 2)

    expectExactShape(result)
    expect(result).toEqual({ tokensLeft: 0, msLeft: 0 })
  })

  it('returns remaining tokens and milliseconds for partial use', () => {
    const used = 40
    const ceiling = 100
    const elapsedMs = 15_000
    const runtimeMinutes = 3
    const result = runAllowance(used, ceiling, elapsedMs, runtimeMinutes)

    expectExactShape(result)
    expect(result).toEqual({
      tokensLeft: ceiling - used,
      msLeft: runtimeMinutes * 60000 - elapsedMs,
    })
  })
})
