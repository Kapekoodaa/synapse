import type { Session } from '../../../packages/shared/src/model'
import type { Roadmap } from '../../../packages/shared/src/roadmap'

export type AttentionStep = {
  number: number
  step: Roadmap['steps'][number]
}

export type AttentionFilter = {
  steps: AttentionStep[]
  count: number
}

function stepLeadIds(step: Roadmap['steps'][number]): Set<string> {
  const ids = new Set<string>()
  if (step.leadId) ids.add(step.leadId)
  for (const id of step.previous ?? []) {
    if (id) ids.add(id)
  }
  return ids
}

function sessionOnStep(session: Session, ids: Set<string>): boolean {
  return ids.has(session.id) || (!!session.team && ids.has(session.team.leadId))
}

function hasWaitingAgent(
  step: Roadmap['steps'][number],
  sessions: readonly Session[],
  projectId: string,
): boolean {
  const ids = stepLeadIds(step)
  if (!ids.size) return false
  for (const session of sessions) {
    if (session.projectId !== projectId || session.status !== 'waiting') continue
    if (sessionOnStep(session, ids)) return true
  }
  return false
}

export function stepNeedsAttention(
  step: Roadmap['steps'][number],
  sessions: readonly Session[],
  projectId: string,
): boolean {
  return step.state === 'blocked' || hasWaitingAgent(step, sessions, projectId)
}

export function filterNeedsAttention(
  steps: readonly Roadmap['steps'][number][],
  sessions: readonly Session[],
  projectId: string,
): AttentionFilter {
  const matched: AttentionStep[] = []
  for (let index = 0; index < steps.length; index++) {
    const step = steps[index]
    if (stepNeedsAttention(step, sessions, projectId)) {
      matched.push({ number: index + 1, step })
    }
  }
  return { steps: matched, count: matched.length }
}
