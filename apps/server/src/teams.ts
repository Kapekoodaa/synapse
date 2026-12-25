import {randomUUID} from 'node:crypto'
import type {Assignment, Note, Project, Provider, Session} from '../../../packages/shared/src/model'
import {attach, type Reference} from '../../../packages/shared/src/context'
import {assignmentIssue, MAX_BRIEF, MAX_TEAM_INPUT} from '../../../packages/shared/src/team'
import {redact} from './redact'
import {leadPrompt, workerPrompt, type WorkerReport} from './teamPrompts'
import {createTeamWorktree, removeCleanTeamWorktree, teamBase} from './teamWorktrees'
import type {Store} from './store'

export type TeamRequest = {
  projectId: string
  provider: Provider
  model: string
  prompt: string
  context: string[]
  expected?: Reference[]
  workers: Assignment[]
}

type Worker = {session: Session; prompt: string}
export type Plan = {lead: Session; workers: Worker[]; project: Project; prompt: string; notes: Note[]}

export function prepareTeam(input: TeamRequest, project: Project, notes: Note[]): Plan {
  if (project.remote) throw new Error('Teams require a local project.')
  const issue = assignmentIssue(input.workers)
  if (issue) throw new Error(issue)
  if (attach(input.prompt, notes).length > MAX_TEAM_INPUT) {
    throw new Error('Use up to 60,000 characters for the team prompt and context.')
  }
  const id = randomUUID()
  const lead: Session = {
    id, projectId: project.id, provider: input.provider, model: input.model,
    title: redact(input.prompt).trim().split('\n')[0].slice(0, 80),
    team: {leadId: id, index: 0, role: 'Lead', brief: '', phase: 'preparing'},
    status: 'running', context: [...input.context], writable: false,
    location: project.root, externalId: '', updated: Date.now(),
  }
  const workers = input.workers.map((assignment, i): Worker => {
    const provider = assignment.provider ?? input.provider
    const model = provider === input.provider ? input.model : provider === 'grok' ? 'grok-4.7' : ''
    const role = redact(assignment.role.trim())
    if (role !== assignment.role.trim()) throw new Error('Use a role without credentials.')
    const brief = redact(assignment.brief.trim()).slice(0, MAX_BRIEF)
    return {
      session: {
        ...lead, provider, model, id: randomUUID(), title: (role + ' · ' + lead.title).slice(0, 100),
        team: {leadId: id, index: i + 1, role, brief}, writable: assignment.writable,
      },
      prompt: workerPrompt(input.prompt, notes, assignment),
    }
  })
  lead.team!.pendingAssignments = workers.map(({session}) => {
    const {role, brief} = session.team!
    return {role, brief, ...(session.provider !== lead.provider ? {provider:session.provider} : {})}
  })
  return {lead, workers, project, prompt: input.prompt, notes}
}

export type Supervisor = {
  signal: AbortSignal
  store: Store
  start: (worker: Session, prompt: string, label?: string) => Promise<void>
  stop: (id: string) => void
  save: (session: Session) => void
  info: (text: string) => void
}

// Finish every checkout before starting a provider. A failed setup must never
// fall back to giving a writer the user's current working directory.
async function prepareCheckouts(plan: Plan, {store, signal}: Supervisor) {
  const editors = plan.workers.filter(w => w.session.writable)
  if (!editors.length) return
  const root = plan.project.root
  const base = await teamBase(root)
  const created: string[] = []
  try {
    for (const {session} of editors) {
      signal.throwIfAborted()
      session.location = await createTeamWorktree(store.folder, root, session.id, base, signal)
      created.push(session.id)
      session.team!.base = base
    }
    signal.throwIfAborted()
  } catch (error) {
    // Cleanup is intentionally limited to pristine checkouts that no agent saw.
    for (const id of created) {
      try { await removeCleanTeamWorktree(store.folder, root, id, base) } catch { /* Leave uncertain data in place. */ }
    }
    throw error
  }
}

export async function collectTeam(plan: Plan, supervisor: Supervisor): Promise<string | null> {
  const {lead, workers, notes, prompt} = plan
  const {signal, store, start, stop, save, info} = supervisor
  const cancel = () => workers.forEach(({session}) => stop(session.id))
  const pending: Promise<void>[] = []
  signal.addEventListener('abort', cancel, {once: true})
  try {
    await prepareCheckouts(plan, supervisor)
    signal.throwIfAborted()
    const base = workers.find(w => w.session.team?.base)?.session.team?.base
    for (const worker of workers) {
      signal.throwIfAborted()
      const location = base ? 'Writers use separate worktrees from commit ' + base +
        '. Readers see the original checkout, including local edits. No worker sees another worker’s edits.\n\n' : ''
      pending.push(start(worker.session, location + worker.prompt))
    }
    delete lead.team!.pendingAssignments
    lead.team!.phase = 'workers'
    save(lead)
    await Promise.all(pending)
    signal.throwIfAborted()
  } catch (error) {
    cancel()
    await Promise.allSettled(pending)
    throw error
  } finally {
    signal.removeEventListener('abort', cancel)
  }

  const reports = teamReports(plan, store)
  if (reports.every(r => r.status === 'stopped')) return null
  const completed = reports.filter(r => r.status === 'complete').length
  if (!completed) throw new Error('No worker returned a final answer. Open the worker sessions to check what happened.')
  info(`${completed} of ${workers.length} workers returned answers.`)
  lead.team!.phase = 'synthesizing'
  save(lead)
  return leadPrompt(prompt, notes, reports)
}

export function teamReports({workers}: Plan, store: Store) {
  return workers.map(({session}): WorkerReport => {
    const current = store.session(session.id)
    const answer = current.status === 'complete' ? store.finalAnswer(session.id) : ''
    return {
      role: session.team!.role, writable: session.writable, answer,
      base: session.team?.base, paths: current.changedFiles,
      status: current.status === 'complete' && !answer.trim() ? 'error' : current.status,
    }
  })
}
