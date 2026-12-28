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

export function roleShares(
  rows: readonly { role: string; tokens: number; missing: number }[],
): { role: string; tokens: number; missing: number; percent: number | null; highest: boolean }[] {
  const total = rows.reduce((n, r) => n + r.tokens, 0)
  const max = rows.reduce((n, r) => Math.max(n, r.tokens), 0)
  return rows.map((r) => ({
    role: r.role,
    tokens: r.tokens,
    missing: r.missing,
    percent:
      total === 0 || (r.missing > 0 && r.tokens === 0)
        ? null
        : Math.round((r.tokens * 1000) / total) / 10,
    highest: max > 0 && r.tokens === max,
  }))
}
