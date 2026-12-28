import { useId } from 'react'
import { tokenCeiling } from '../../../packages/shared/src/roadmap'

const MAX_TOTAL = 10000000

export function budgetChoice(
  used: number,
  limit: number,
  reservePercent: number,
  value: string,
): { valid: boolean; ceiling: number; tokenBudget?: number } {
  if (limit === 0) {
    return { valid: true, ceiling: 0 }
  }

  const currentCeiling = tokenCeiling({ tokenBudget: limit, reservePercent })
  const keepCurrent = (valid: boolean) => ({ valid, ceiling: currentCeiling })

  if (value === '') {
    return keepCurrent(currentCeiling > used)
  }

  if (!/^[0-9]+$/.test(value)) {
    return keepCurrent(false)
  }

  const total = Number(value)
  if (!Number.isInteger(total) || total <= limit || total > MAX_TOTAL) {
    return keepCurrent(false)
  }

  const ceiling = tokenCeiling({ tokenBudget: total, reservePercent })
  if (!(ceiling > used)) {
    return keepCurrent(false)
  }

  return { valid: true, ceiling, tokenBudget: total }
}

function invalidMessage(limit: number, value: string): string {
  if (value === '') {
    return 'Enter a higher total so the pause threshold exceeds current usage.'
  }
  if (!/^[0-9]+$/.test(value)) {
    return 'Enter a whole number using digits only.'
  }
  const total = Number(value)
  if (total > MAX_TOTAL) {
    return 'The maximum total is 10,000,000.'
  }
  if (total <= limit) {
    return 'Enter a total higher than the current total.'
  }
  return 'The new pause threshold must be greater than current usage.'
}

export function BudgetReview({
  used,
  limit,
  reservePercent = 0,
  value,
  onChange,
}: {
  used: number
  limit: number
  reservePercent?: number
  value: string
  onChange: (value: string) => void
}) {
  const hint = useId()
  if (limit === 0) return null

  const choice = budgetChoice(used, limit, reservePercent, value)
  const remaining = Math.max(0, choice.ceiling - used)
  const capped = tokenCeiling({ tokenBudget: MAX_TOTAL, reservePercent }) <= used
  const minimum = Math.max(limit + 1, Math.floor((used * 100) / (100 - reservePercent)) + 1)

  return (
    <section className="budget-review">
      <p>
        Reported<strong>{used.toLocaleString()}</strong>
      </p>
      <p>
        Current limit<strong>{limit.toLocaleString()}</strong>
      </p>
      <p>
        Pause at{reservePercent ? ' · ' + reservePercent + '% reserve' : ''}
        <strong>{choice.ceiling.toLocaleString()}</strong>
      </p>
      <p>
        Remaining<strong>{remaining.toLocaleString()}</strong>
      </p>
      <label>
        New total token budget
        <input
          type="text"
          inputMode="numeric"
          aria-describedby={hint}
          disabled={capped}
          placeholder={
            used < tokenCeiling({ tokenBudget: limit, reservePercent })
              ? 'Leave blank to keep current limit'
              : 'At least ' + minimum.toLocaleString()
          }
          value={value}
          onChange={(event) => onChange(event.target.value)}
          aria-invalid={!choice.valid}
        />
      </label>
      <p className="budget-hint" id={hint} role={choice.valid ? undefined : 'alert'}>
        {capped
          ? 'The maximum budget is exhausted. This run cannot resume.'
          : !choice.valid
            ? invalidMessage(limit, value)
            : choice.tokenBudget
              ? 'New total on confirmation · ' + choice.tokenBudget.toLocaleString()
              : 'Resuming keeps the current token limit.'}
      </p>
    </section>
  )
}
