import type { Session } from './model'

export type HostResources = { cpuPercent: number | null; ramPercent: number | null }

export type Quota =
  | { source: 'grok'; usedPercent: number; resetsAt?: number; period?: 'weekly' | 'daily' | 'monthly' }
  | { source: 'codex-lb'; primaryRemainingPercent?: number; secondaryRemainingPercent?: number }
  | { source: 'codex'; windows: {usedPercent:number; minutes?:number; reset?:number}[] }
  | { source: 'unsupported' | 'unavailable' }

function valid(value?: number): value is number {
  return value !== undefined && Number.isSafeInteger(value) && value >= 0
}

// Thread totals already include past turns. Only turn-scoped providers
// need the separately recorded planning, review and repair passes.
export function reportedTokens(sessions: Pick<Session, 'team' | 'usage'>[]) {
  const tokens = { thread: 0n, turn: 0n }
  const reports = { thread: 0, turn: 0 }
  let earlier = 0n
  let missing = 0
  for (const { usage, team } of sessions) {
    const prior = team?.priorTokens
    const hasPrior = usage?.scope !== 'thread' && valid(prior)
    if (hasPrior) earlier += BigInt(prior)
    if (
      usage &&
      (usage.scope === 'turn' || usage.scope === 'thread') &&
      valid(usage.inputTokens) &&
      valid(usage.outputTokens)
    ) {
      tokens[usage.scope] += BigInt(usage.inputTokens) + BigInt(usage.outputTokens)
      reports[usage.scope]++
    } else {
      missing++
      if (hasPrior) reports.turn++
    }
  }
  tokens.turn += earlier
  return { tokens, reports, missing, earlier }
}
