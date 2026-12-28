import type { Session } from './model'

export function reportedTokens(session: Session) {
  return (session.team?.priorTokens ?? 0) + (session.usage?.inputTokens ?? 0) + (session.usage?.outputTokens ?? 0)
}

export function teamTokens(sessions: readonly Session[], leadId: string) {
  return sessions.reduce((sum, s) => s.team?.leadId === leadId ? sum + reportedTokens(s) : sum, 0)
}

export function runAllowance(
  used: number,
  ceiling: number,
  elapsedMs: number,
  runtimeMinutes: number,
): { tokensLeft: number | null; msLeft: number } {
  const tokensLeft = ceiling === 0 ? null : Math.max(0, ceiling - used)
  const msLeft = Math.max(0, runtimeMinutes * 60000 - elapsedMs)
  return { tokensLeft, msLeft }
}
