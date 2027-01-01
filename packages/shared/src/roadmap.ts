import type { Provider } from './model'

export type MemoryRef = Pick<import('./model').Note, 'id' | 'path' | 'revision'>
export const maxMemoriesPerStep = 3
export const maxMemoryCharacters = 8000

export interface RoadmapStep {
  /** Pinned to the exact memory revisions approved for this step. */
  memories?: MemoryRef[]
  focus?: string[]
  guided?: boolean
  direct?: boolean
  text: string
  /** One-based numbers of earlier steps. */
  after: number[]
  tests: boolean
  checkpoint: boolean
}
export interface RoadmapPlan {
  routing?: import('./model').RoleRouting
  mode?: 'supervised' | 'assisted' | 'autopilot'
  replacements?: number
  reservePercent?: number
  goal: string
  steps: RoadmapStep[]
  provider: Provider
  model: string
  capacity: number
  runChecks: boolean
  checksToRun?: import('./verification').Verification[]
  custom?: string
  autoApply: boolean
  repairLimit: number
  tokenBudget: number
  runtimeMinutes: number
}
export interface Roadmap extends Omit<RoadmapPlan, 'steps'> {
  id: string
  projectId: string
  base: string
  created: number
  updated: number
  status: 'running' | 'paused' | 'ready' | 'applied' | 'cancelled'
  message: string
  steps: (RoadmapStep & {
    state: 'pending' | 'running' | 'approved' | 'blocked' | 'integrated'
    leadId?: string
    report?: string
    files?: string[]
    previous?: string[]
    replacementsUsed?: number
    retryAlone?: boolean
    replaceStalled?: boolean
    retryWorkers?: boolean
    redirected?: {provider: Provider; model: string}
  })[]
  /** Only the server creates and advances these detached snapshots. */
  snapshot?: { id: string; head: string; location: string }
  checks?: string
  visualReady?: boolean
  runStartTokens?: number
  runStartElapsed?: number
  history?: { started: number; elapsed: number; tokens: number; outcome: string }[]
  rollback?: { snapshot?: Roadmap['snapshot']; indexes: number[]; checks?: string }
  tokens: number
  elapsed: number
  revision: number
}

export function stepCost(step: RoadmapStep) {
  // Lead and reviewer run separately from the concurrent writers and verifier.
  return step.tests ? 3 : 2
}

export function readySteps(steps: Roadmap['steps'], capacity: number) {
  const candidates = steps.flatMap((step, index) =>
    step.state === 'pending' && step.after.every(n => steps[n - 1]?.state === 'integrated') &&
      stepCost(step) <= capacity
      ? [{index, cost: stepCost(step), paths: new Set(step.focus?.map(path => path.toLowerCase()))}]
      : [],
  )
  if (!candidates.length) return []
  // Anchor the earliest ready step. Among compatible waves prefer more teams,
  // then better slot utilization, breaking ties in plan order. At most 24 steps
  // and six teams per wave. Hints never replace the integration conflict check.
  const [first] = candidates
  const selected = [first.index]
  const busy = new Set(first.paths)
  let best = [...selected]
  let unused = capacity - first.cost
  const maxTeams = 1 + Math.floor(unused / 2)
  function fill(start: number, left: number) {
    if (selected.length > best.length || (selected.length === best.length && left < unused)) {
      best = [...selected]
      unused = left
    }
    if (left < 2 || selected.length + Math.floor(left / 2) < best.length) return
    for (let i = start; i < candidates.length; i++) {
      if (best.length === maxTeams && unused === 0) return
      const {index, cost, paths} = candidates[i]
      if (cost > left || [...paths].some(path => busy.has(path))) continue
      selected.push(index)
      for (const path of paths) busy.add(path)
      fill(i + 1, left - cost)
      for (const path of paths) busy.delete(path)
      selected.pop()
    }
  }
  fill(1, unused)
  return best
}

export function firstWave(plan: Pick<RoadmapPlan, 'steps' | 'capacity' | 'mode'>) {
  const ready = readySteps(plan.steps.map(step => ({...step, state: 'pending'})), plan.capacity)
  return plan.mode === 'supervised' ? ready.slice(0, 1) : ready
}

export function tokenCeiling(plan: Pick<RoadmapPlan, 'tokenBudget' | 'reservePercent'>) {
  return Math.ceil((plan.tokenBudget * (100 - (plan.reservePercent ?? 0))) / 100)
}

// Named creation is a routing hint only. Never read or grant access to a path from the prompt.
export function creationBrief(text: string) {
  return /^\s*create\s+only\s+[`'"]?(?:[\w-]+\/)+[\w-]+\.[\w.-]+/i.test(text)
}
