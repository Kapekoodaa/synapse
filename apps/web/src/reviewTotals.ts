export function reviewTotals(
  members: readonly {
    id: string
    team?: {
      leadId: string
      repairs?: number
      clarifications?: number
    }
  }[],
): { repairs: number; clarifications: number } {
  const seenLeadIds = new Set<string>()
  let repairs = 0
  let clarifications = 0

  for (const member of members) {
    const team = member.team
    if (team === undefined || member.id !== team.leadId) {
      continue
    }
    if (seenLeadIds.has(member.id)) {
      continue
    }
    seenLeadIds.add(member.id)
    repairs += team.repairs ?? 0
    clarifications += team.clarifications ?? 0
  }

  return { repairs, clarifications }
}
