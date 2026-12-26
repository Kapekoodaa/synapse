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

export function readySteps(steps: Roadmap['steps'], capacity: number) {
  const ready: number[] = []
  for (const [index, step] of steps.entries()) {
    if (step.state !== 'pending' || !step.after.every((n) => steps[n - 1]?.state === 'integrated')) continue
    // Peak simultaneous provider turns in one team (lead and reviewer run separately).
    const cost = step.tests ? 3 : 2
    if (cost > capacity) continue
    capacity -= cost
    ready.push(index)
  }
  return ready
}

export function tokenCeiling(plan: Pick<RoadmapPlan, 'tokenBudget' | 'reservePercent'>) {
  return Math.ceil((plan.tokenBudget * (100 - (plan.reservePercent ?? 0))) / 100)
}
