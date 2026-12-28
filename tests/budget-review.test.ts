import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { BudgetReview, budgetChoice } from '../apps/web/src/BudgetReview'

type Choice = {
  valid: boolean
  ceiling: number
  tokenBudget?: number
}

type ReviewProps = {
  used: number
  limit: number
  reservePercent?: number
  value: string
  onChange: (value: string) => void
}

const noop = (_value: string): void => {}

function ceilingFor(total: number, reservePercent: number): number {
  return Math.ceil((total * (100 - reservePercent)) / 100)
}

function expectOmittedBudget(choice: Choice): void {
  expect(choice.tokenBudget).toBeUndefined()
  expect(choice).not.toHaveProperty('tokenBudget')
}

function renderReview(props: ReviewProps): string {
  return renderToStaticMarkup(createElement(BudgetReview, props))
}

describe('budgetChoice', () => {
  it('treats limit 0 as unlimited for any used, reserve, and value', () => {
    const samples: Array<[number, number, string]> = [
      [0, 0, ''],
      [12, 25, '40'],
      [99, 10, '12.5'],
      [3, 0, '10000001'],
    ]
    for (const [used, reservePercent, value] of samples) {
      const choice = budgetChoice(used, 0, reservePercent, value)
      expect(choice).toEqual({ valid: true, ceiling: 0 })
      expectOmittedBudget(choice)
    }
  })

  it('keeps the current limit ceiling for an empty value and omits tokenBudget', () => {
    const open = budgetChoice(40, 100, 10, '')
    expect(open).toEqual({ valid: true, ceiling: ceilingFor(100, 10) })
    expectOmittedBudget(open)

    const blocked = budgetChoice(90, 100, 10, '')
    expect(blocked.valid).toBe(false)
    expect(blocked.ceiling).toBe(ceilingFor(100, 10))
    expectOmittedBudget(blocked)
  })

  it('accepts a strictly higher digit total when the new ceiling clears used', () => {
    const choice = budgetChoice(50, 100, 10, '200')
    expect(choice).toEqual({
      valid: true,
      ceiling: ceilingFor(200, 10),
      tokenBudget: 200,
    })
    expect(choice.ceiling).toBe(180)
  })

  it('rejects a total that is not strictly higher than the current limit', () => {
    for (const value of ['100', '50', '0']) {
      const choice = budgetChoice(10, 100, 0, value)
      expect(choice.valid).toBe(false)
      expect(choice.ceiling).toBe(ceilingFor(100, 0))
      expectOmittedBudget(choice)
    }
  })

  it('allows 10000000 as an upper-bound increase and rejects 10000001', () => {
    const accepted = budgetChoice(10, 100, 0, '10000000')
    expect(accepted).toEqual({
      valid: true,
      ceiling: ceilingFor(10000000, 0),
      tokenBudget: 10000000,
    })

    const rejected = budgetChoice(10, 100, 0, '10000001')
    expect(rejected.valid).toBe(false)
    expect(rejected.ceiling).toBe(ceilingFor(100, 0))
    expectOmittedBudget(rejected)
  })

  it('rejects non decimal-digit text and keeps the current limit ceiling', () => {
    for (const value of ['12.5', '1e3', '-1', ' 10', '10 ']) {
      const choice = budgetChoice(10, 100, 20, value)
      expect(choice.valid).toBe(false)
      expect(choice.ceiling).toBe(ceilingFor(100, 20))
      expectOmittedBudget(choice)
    }
  })

  it('rejects a higher total when the new ceiling does not strictly exceed used', () => {
    const choice = budgetChoice(180, 100, 10, '200')
    expect(ceilingFor(200, 10)).toBe(180)
    expect(choice.valid).toBe(false)
    expectOmittedBudget(choice)
  })
})

describe('BudgetReview', () => {
  it('renders null when the limit is unlimited', () => {
    expect(
      renderReview({
        used: 8,
        limit: 0,
        reservePercent: 15,
        value: '12.5',
        onChange: noop,
      }),
    ).toBe('')
  })

  it('renders a compact labeled budget form with usage, totals, and remaining', () => {
    let changed = false
    const html = renderReview({
      used: 17,
      limit: 80,
      reservePercent: 25,
      value: '',
      onChange: () => {
        changed = true
      },
    })

    expect(changed).toBe(false)
    expect(html).toMatch(/budget-review/)
    expect(html).toContain('New total token budget')
    expect(html).toMatch(/<input\b/i)
    expect(html).toMatch(/inputmode="numeric"/i)
    expect(
      /<label\b[^>]*>[\s\S]*New total token budget[\s\S]*<\/label>/i.test(html) ||
        /aria-label="New total token budget"/i.test(html),
    ).toBe(true)
    expect(html).toContain('17')
    expect(html).toContain('80')
    expect(html).toContain(String(ceilingFor(80, 25)))
    expect(html).toContain(String(ceilingFor(80, 25) - 17))
  })

  it('defaults reservePercent to 0 and shows an inline error for invalid input', () => {
    const validHtml = renderReview({
      used: 17,
      limit: 80,
      value: '',
      onChange: noop,
    })
    expect(validHtml).toContain('80')
    expect(validHtml).toContain(String(80 - 17))

    const invalidHtml = renderReview({
      used: 17,
      limit: 80,
      value: '12.5',
      onChange: noop,
    })
    expect(invalidHtml).toContain('12.5')
    expect(invalidHtml).toContain('80')
    expect(invalidHtml).toMatch(
      /role="alert"|aria-invalid="true"|invalid|error|higher|greater|increase|digit|whole/i,
    )
  })
})

it('explains when even the maximum total cannot clear the reserve', () => {
  const html = renderReview({used: 9_000_000, limit: 10_000_000, reservePercent: 10, value: '', onChange: noop})
  expect(html).toContain('maximum budget is exhausted')
  expect(html).toMatch(/<input[^>]*disabled/)
})
