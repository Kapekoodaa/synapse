import type { Assignment, WorkerDraft } from './model'

// Leave room in the lead's context for bounded reports and orchestration instructions.
export const MAX_TEAM_INPUT = 60000
export const MIN_WORKERS = 2
export const MAX_WORKERS = 4
export const MAX_ROLE = 32
export const MAX_BRIEF = 1200

// The server owns the roster and access level. The planner can refine only the briefs.
export function milestoneWorkers(parallelTests = false): Assignment[] {
  const workers = [
    {role: 'Builder', brief: 'Implement the milestone and add focused tests in a separate worktree.', writable: true},
    {role: 'Verifier', brief: 'Check the starting code for risks and identify concrete acceptance tests.', writable: false},
    {role: 'Reviewer', brief: 'Review the proposed patch against the milestone and the verification checklist.', writable: false},
  ]
  if (parallelTests) workers.push({role:'Test Builder', brief:'Write focused regression tests in test files only. Work independently of Builder.', writable:true})
  return workers
}

export const phaseLabel = {
  preparing: 'Preparing workspace',
  planning: 'Planning assignments',
  workers: 'Working in parallel',
  reviewing: 'Reviewing patch',
  repairing: 'Addressing feedback',
  synthesizing: 'Summarizing results',
} as const

export function initialWorkers(): Assignment[] {
  return [
    {role: 'Implementation', brief: 'Find the relevant code and propose a fix. Implement it if edits are enabled.', writable: false},
    {role: 'Verification', brief: 'Identify edge cases and missing coverage. Add focused tests if edits are enabled.', writable: false},
  ]
}

export function assignmentIssue(workers: readonly WorkerDraft[]): string {
  if (workers.length < MIN_WORKERS || workers.length > MAX_WORKERS) return 'Choose 2 to 4 workers.'
  const roles = new Set(['lead'])
  for (const worker of workers) {
    const role = worker.role.trim().toLowerCase()
    if (!role || worker.role.length > MAX_ROLE || /[\x00-\x1f\x7f]/.test(worker.role)) return 'Give each worker a single-line role of up to 32 characters.'
    if (roles.has(role)) return 'Use a different role for each worker. Lead is reserved.'
    roles.add(role)
    if (!worker.brief.trim() || worker.brief.length > MAX_BRIEF || worker.brief.includes('\0')) return 'Give each worker an assignment of up to 1,200 characters.'
  }
  return ''
}
