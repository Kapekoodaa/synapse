export function retrySummary(members: readonly { team?: { restartUsage?: readonly (number | null)[] } }[]): {
  restarts: number
  reportedTokens: number
  missing: number
} {
  let restarts = 0
  let reportedTokens = 0
  let missing = 0

  for (const member of members) {
    const usage = member.team?.restartUsage
    if (usage === undefined) {
      continue
    }

    for (const entry of usage) {
      restarts += 1
      if (entry === null) {
        missing += 1
      } else {
        reportedTokens += entry
      }
    }
  }

  return { restarts, reportedTokens, missing }
}
