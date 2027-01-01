import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { RunTokenBars, runTokenShares } from '../apps/web/src/RunTokenBars'

type TokenValues = readonly (number | null)[]

const emptyValues: TokenValues = []
const twoThirds: TokenValues = [1, 2]
const withUnknown: TokenValues = [10, null, 30]
const allZeroPair: TokenValues = [0, 0]
const allZeroSingle: TokenValues = [0]
const zeroAmongKnown: TokenValues = [0, 50]
const unknownRunUi: TokenValues = [10, null]
const knownRunsUi: TokenValues = [1234, 1]
const largeKnown: TokenValues = [1_000_000_000, 2_000_000_000]
const zerosAndUnknown: TokenValues = [0, null, 0]
const allUnknown: TokenValues = [null, null]

function renderBars(values: TokenValues): string {
  return renderToStaticMarkup(createElement(RunTokenBars, { values }))
}

function meterCount(html: string): number {
  return html.match(/<meter\b/g)?.length ?? 0
}

describe('runTokenShares', () => {
  it('returns unrounded percents of the known-token sum', () => {
    const shares = runTokenShares(twoThirds)

    expect(shares).toHaveLength(2)
    expect(shares[0]).toBeCloseTo(100 / 3, 10)
    expect(shares[1]).toBeCloseTo(200 / 3, 10)
    expect(shares[0]).not.toBeCloseTo(33.3, 2)
    expect(shares[1]).not.toBeCloseTo(66.7, 2)
  })

  it('keeps null unknown and uses only known tokens', () => {
    expect(runTokenShares(withUnknown)).toEqual([25, null, 75])
  })

  it('keeps zeros at zero when the known total is zero', () => {
    expect(runTokenShares(allZeroPair)).toEqual([0, 0])
    expect(runTokenShares(allZeroSingle)).toEqual([0])
  })

  it('keeps a zero share when other known tokens are nonzero', () => {
    expect(runTokenShares(zeroAmongKnown)).toEqual([0, 100])
  })

  it('keeps zeros and nulls distinct when the known total is zero', () => {
    expect(runTokenShares(zerosAndUnknown)).toEqual([0, null, 0])
    expect(runTokenShares(allUnknown)).toEqual([null, null])
  })

  it('returns unrounded percents for large token counts', () => {
    const shares = runTokenShares(largeKnown)

    expect(shares[0]).toBeCloseTo(100 / 3, 10)
    expect(shares[1]).toBeCloseTo(200 / 3, 10)
    expect(shares[0]).not.toBeCloseTo(33.3, 2)
  })

  it('returns an empty list for empty input', () => {
    expect(runTokenShares(emptyValues)).toEqual([])
  })
})

describe('RunTokenBars', () => {
  it('returns null for an empty list', () => {
    expect(RunTokenBars({ values: emptyValues })).toBeNull()
  })

  it('shows No report and no bar for a null run', () => {
    const html = renderBars(unknownRunUi)

    expect(html).toContain('Run 1')
    expect(html).toContain('Run 2')
    expect(html).toContain('No report')
    expect(meterCount(html)).toBe(1)
    expect(html.indexOf('Run 1')).toBeLessThan(html.indexOf('Run 2'))
    expect(html.indexOf('Run 2')).toBeLessThan(html.indexOf('No report'))
  })

  it('renders ordered known runs with formatted counts, one-decimal percents, and meters', () => {
    const html = renderBars(knownRunsUi)

    expect(html).toMatch(/class="[^"]*\brun-token-bars\b[^"]*"/)
    expect(html).toContain('Run 1')
    expect(html).toContain('Run 2')
    expect(html.indexOf('Run 1')).toBeLessThan(html.indexOf('Run 2'))
    expect(html).toMatch(/1[,.\s\u00a0]?234/)
    expect(html).toMatch(/(^|[^0-9])1([^0-9]|$)/)
    expect(html).toMatch(/99\.9\s*%/)
    expect(html).toMatch(/0\.1\s*%/)
    expect(meterCount(html)).toBe(2)
    expect(html).toMatch(/<meter\b[^>]*\bvalue=/)
  })

  it('omits meters when every run is unknown', () => {
    const html = renderBars(allUnknown)

    expect(html).toContain('No report')
    expect(meterCount(html)).toBe(0)
  })
})
