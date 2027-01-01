import React from 'react'

export function runTokenShares(values: readonly (number | null)[]): (number | null)[] {
  let knownSum = 0
  for (const value of values) {
    if (value !== null) {
      knownSum += value
    }
  }

  return values.map((value) => {
    if (value === null) {
      return null
    }
    if (knownSum === 0) {
      return 0
    }
    return (value / knownSum) * 100
  })
}

export function RunTokenBars({ values }: { values: readonly (number | null)[] }): React.ReactElement | null {
  if (values.length === 0) {
    return null
  }

  const shares = runTokenShares(values)

  return (
    <div className="run-token-bars">
      {values.map((value, index) => {
        const runNumber = index + 1
        const share = shares[index]

        if (value === null || share === null || share === undefined) {
          return (
            <div key={runNumber}>
              <span>{`Run ${runNumber}`}</span>
              <span>No report</span>
            </div>
          )
        }

        return (
          <div key={runNumber}>
            <span>{`Run ${runNumber}`}</span>
            <span>{value.toLocaleString()}</span>
            <span>{`${share.toFixed(1)}%`}</span>
            <meter min={0} max={100} value={share} aria-label={`Run ${runNumber} token share`} />
          </div>
        )
      })}
    </div>
  )
}
