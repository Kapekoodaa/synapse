import type { Session } from '../../../packages/shared/src/model'

export function roleUsage(sessions: readonly Session[]): { role: string; tokens: number; missing: number }[] {
  const byRole = new Map<string, { role: string; tokens: number; missing: number }>()
  for (const session of sessions) {
    const team = session.team
    if (!team) continue
    let row = byRole.get(team.role)
    if (!row) {
      row = { role: team.role, tokens: 0, missing: 0 }
      byRole.set(team.role, row)
    }
    row.tokens +=
      (team.priorTokens ?? 0) + (session.usage?.inputTokens ?? 0) + (session.usage?.outputTokens ?? 0)
    if (!session.usage) row.missing += 1
  }
  return [...byRole.values()].sort((a, b) => b.tokens - a.tokens || a.role.localeCompare(b.role))
}
