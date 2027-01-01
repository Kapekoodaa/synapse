export type Provider = 'codex' | 'grok' | 'opencode'
export const milestoneRoles = ['Lead','Builder','Verifier','Reviewer','Test Builder'] as const
export type MilestoneRole = typeof milestoneRoles[number]
export type RoleRouting = Partial<Record<MilestoneRole, {provider: Provider; model: string}>>
export type Kind = 'note' | 'task' | 'memory'
export type Status = 'running' | 'waiting' | 'complete' | 'error' | 'stopped' | 'disconnected' | 'linked'
export type LinkProvider = Exclude<Provider, 'grok'>
export interface SavedThread {
  externalId: string
  title: string
  updated: number
  active: boolean
}
export type Point = { x: number; y: number }
export interface Project {
  id: string
  name: string
  root: string
  vault: string
  description: string
  remote: string
  remotePath: string
}
export function isSshHost(value:string):boolean {
  return /^[A-Za-z0-9._-]+@[A-Za-z0-9._:-]+$/.test(value)
}
export function isRemotePath(value:string):boolean {
  return value.startsWith('/') && !/[\0\r\n]/.test(value)
}
export interface Note {
  id: string
  projectId: string
  title: string
  path: string
  kind: Kind
  body: string
  revision: string
  updated: number
  source?: string
  done?: boolean
}
export interface Assignment {
  provider?: Provider
  role: string
  brief: string
  writable: boolean
}
export type WorkerDraft = Pick<Assignment, 'role' | 'brief' | 'provider'>
export type TeamPhase = 'preparing' | 'planning' | 'workers' | 'reviewing' | 'repairing' | 'synthesizing'
export type ReviewVerdict = 'approved' | 'changes' | 'unverified'
/** Closed milliseconds plus an open visit start. Missing clocks are not inferred. */
export interface PhaseClock {
  started?: number
  elapsed?: number
}
export interface TeamMember {
  roadmap?: {direct?:boolean; namedCreation?:boolean; id:string; step:number; checksToRun?:import('./verification').Verification[];custom?:string; snapshot?:{id:string;head:string}}
  leadId: string
  /** Zero for the lead, followed by the workers in assignment order. */
  index: number
  role: string
  brief: string
  /** Only present on a worker with a separate Git worktree. */
  base?: string
  /** Set only while the initial team turn is active on the lead. */
  phase?: TeamPhase
  workflow?: 'milestone'
  /** Persisted even when a stop or a restart clears the live phase. Never auto-resume. */
  checkpoint?: {
    routing?: RoleRouting
    step: TeamPhase
    autoRepair: boolean
    retryLimit?: number
    repairLimit?: number
    parallelTests?: boolean
    runChecks?: boolean
    checkSummary?: string
    recovery?: string
    phaseTimes?: Partial<Record<TeamPhase, PhaseClock>>
    runtimeMinutes?: number
    tokenBudget?: number
    references: Pick<Note, 'path' | 'revision'>[]
    commit?: string
    goalHash: string
  }
  /** A worker records which pass it started. */
  repairs?: number
  retries?: number
  /** Standalone limit retained for the completed milestone summary. */
  tokenBudget?: number
  priorTokens?: number
  toolStalled?: boolean
  restartUsage?: (number | null)[]
  verdict?: ReviewVerdict
  reviewRevision?: string
  phaseTimes?: Partial<Record<TeamPhase, PhaseClock>>
  clarifying?: boolean
  reviewPart?: number
  reviewProgress?: {part:number; total:number}
  clarifications?: number
  checkResult?: {status:'passed'|'failed'|'unavailable'; summary:string}
  /** Recover setup failures before there are worker rows. Never carries edit permission. */
  pendingAssignments?: WorkerDraft[]
  /** Preserve the original note selection when a follow-up changes the lead's context. */
  initialContext?: string[]
}
export interface Usage {
  /** Input includes cached tokens. Costs are included only when supplied by the provider. */
  inputTokens: number
  cachedInputTokens?: number
  outputTokens: number
  costUsd?: number
  scope: 'turn' | 'thread'
}
export interface Session {
  planningRoadmap?:boolean
  team?: TeamMember
  usage?: Usage
  id: string
  projectId: string
  title: string
  provider: Provider
  model: string
  externalId: string
  changedFiles?: string[]
  status: Status
  context: string[]
  updated: number
  writable: boolean
  location: string
  pinned?: boolean
  archived?: boolean
}
export interface Entry {
  id: number
  sessionId: string
  time: number
  type: 'user' | 'agent' | 'tool' | 'info' | 'approval' | 'error' | 'diff'
  text: string
}
export interface Preferences {
  projectId: string
  view: 'universe' | 'notes' | 'memory' | 'tasks' | 'sessions' | 'changes'
  openId: string
  selected: string
  reduceMotion: boolean
  noGlow: boolean
  inspector: boolean
}
export interface Draft {
  body:string
  kind:Kind
  done:boolean
  revision:string
}
export function matchesNote(draft:Draft, note:Note):boolean {
  return draft.body===note.body && draft.kind===note.kind && draft.done===!!note.done
}
export interface DraftRecord {
  version:string
  draft:Draft | null
}
export interface Snapshot {
  preferences?: Preferences
  unavailable?: string[]
  projects: Project[]
  notes: Note[]
  sessions: Session[]
  positions: Record<string,Point>
  warnings: string[]
  providers: Record<Provider, boolean>
  canRunChecks?: boolean
  canPickDirectory?: boolean
}
// A cached client may reuse its exact note list across position and session updates.
export type WorkspaceResponse = Omit<Snapshot, 'notes'> & { notesVersion: string; notes?: Note[] }
export type Signal = { type: 'update' } | { type: 'event'; entry: Entry } | { type: 'stream'; sessionId:string; text:string }
export const providers: Provider[] = ['codex','grok','opencode']
export const names = {codex:'Codex',grok:'Grok Build',opencode:'OpenCode'}
export const active = (s:Session) => s.status==='running' || s.status==='waiting'
export interface Hooks {
  stalled?: () => void
  usage?: (usage: Usage) => void
  changed?:(path:string)=>void
  message:(text:string)=>void
  stream:(text:string)=>void
  event:(type:Entry['type'],text:string)=>void
  identify:(externalId:string)=>void
  permission:(description:string)=>Promise<boolean>
}
export interface Job {
  direct?: boolean
  namedCreation?: boolean
  remainingTokens?: number
  session:Session
  project:Project
  prompt:string
  hooks:Hooks
  signal:AbortSignal
}
