import {creationBrief} from '../../../packages/shared/src/roadmap'
import { TurnReservations } from './dispatch'
import { teamTokens } from '../../../packages/shared/src/runAllowance'
import { resumeLimit } from './milestoneLimits'
import { randomUUID } from 'node:crypto'
import { runCli } from './cli'
import { collectTeam, prepareTeam, type Plan, type Supervisor, type TeamRequest } from './teams'
import { collectMilestone, prepareMilestone, restoreMilestone, type MilestoneRequest } from './milestones'
import { closePhaseTimes } from './phaseTimes'
import { teamFileNames } from './teamReview'
import { verifyTeamWorktree } from './teamWorktrees'
import { runCodex } from './codex'
import { Balancer } from './balancer'
import type { Store } from './store'
import { active } from '../../../packages/shared/src/model'
import type { Entry, Hooks, Job, Note, Provider, Session, Signal, SavedThread, LinkProvider } from '../../../packages/shared/src/model'

import { attach, MAX_INPUT, type Reference } from '../../../packages/shared/src/context'
import { redact } from './redact'
import { relativeChangedPath } from './sessionPaths'
const TIMEOUT = 45 * 60 * 1000
const STREAM_FLUSH_MS = 200

type Live = {
  abort: AbortController
  done: Promise<void>
  preview?: string
  stream?: string
  streamRedacted?: boolean
  timer?: ReturnType<typeof setTimeout>
  timeout?: ReturnType<typeof setTimeout>
  deadline?: ReturnType<typeof setTimeout>
  budget?: {remaining:number; threads:Map<string,number>}
  closed?: boolean
  stopping?: boolean
}

export class Runs {
  readonly balancer = new Balancer()
  private live = new Map<string, Live>()
  private reservations = new TurnReservations()
  private roadmapBudgets = new Map<string, {remaining: () => number | undefined; ceiling: number}>()
  private stalledWorkers = new Map<string, Set<string>>()
  watchRoadmap(id: string, remaining: () => number | undefined, stalled: Set<string>, ceiling: number) {
    this.stalledWorkers.set(id,stalled)
    this.roadmapBudgets.set(id, {remaining, ceiling})
    return () => {
      this.stalledWorkers.delete(id)
      this.roadmapBudgets.delete(id)
    }
  }
  private pending = new Map<string, { entryId: number; resolve: (allow: boolean) => void }>()

  constructor(private store: Store, private emit: (signal: Signal) => void) {}

  start(projectId: string, provider: Provider, prompt: string, context: string[], writable: boolean, model: string, expected?: Reference[],planningRoadmap=false): Session {
    const project = this.store.project(projectId)
    const notes = this.prepare(projectId, prompt, context, expected)
    const remote = provider === 'opencode' && project.remote
    const session: Session = {
      id: randomUUID(),
      ...(planningRoadmap?{planningRoadmap:true}:{}),
      projectId,
      title: planningRoadmap ? 'Draft roadmap' : redact(prompt).trim().split('\n')[0].slice(0, 80),
      provider,
      model,
      externalId: '',
      status: 'running',
      context: [...context],
      updated: Date.now(),
      writable,
      location: remote ? project.remote + ':' + project.remotePath : project.root,
    }
    this.save(session)
    this.begin(session, prompt, notes)
    return session
  }

  startTeam(input: TeamRequest): Session {
    const {projectId, prompt, context, expected} = input
    const project = this.store.project(projectId)
    const notes = this.prepare(projectId, prompt, context, expected)
    return this.beginTeam(prepareTeam(input, project, notes))
  }

  startMilestone(input: MilestoneRequest, roadmap?: NonNullable<Session['team']>['roadmap']): Session {
    const {projectId, prompt, context, expected} = input
    const notes = this.prepare(projectId, prompt, context, expected)
    const plan=prepareMilestone(input, this.store.project(projectId), notes)
    if(roadmap)plan.lead.team!.roadmap=roadmap
    return this.beginTeam(plan)
  }

  resumeMilestone(id: string, restartFailed = false, tokenBudget?: number): Session {
    const lead = this.store.session(id)
    const checkpoint = lead.team?.checkpoint
    if (!checkpoint || active(lead) || this.live.has(id)) throw new Error('No paused milestone to resume.')
    const goal = this.store.events(id).find(e => e.type === 'user')?.text ?? ''
    const notes = this.prepare(lead.projectId, goal, lead.context, checkpoint.references)
    const plan = restoreMilestone(lead, this.store.project(lead.projectId), goal, notes, this.store.sessions())
    if (!lead.team?.roadmap) {
      const total = resumeLimit(checkpoint.tokenBudget ?? 0, tokenBudget)
      if (total && teamTokens(this.store.sessions(), id) >= total)
        throw new Error('Reported token budget reached. Choose a higher cumulative budget to resume.')
      if (total) checkpoint.tokenBudget = total
    }
    const failed = plan.workers.filter(w => w.session.status === 'error')
    const retryStalled = !lead.team?.roadmap && !checkpoint.recovery &&
      (checkpoint.step === 'workers' || checkpoint.step === 'reviewing') && failed.length > 0 &&
      failed.every(w => w.session.provider === 'grok' && w.session.team?.toolStalled)
    if (restartFailed || retryStalled) {
      if ((!lead.team?.roadmap && !retryStalled) || (checkpoint.step !== 'workers' && checkpoint.step !== 'reviewing') || checkpoint.recovery)
        throw new Error('Worker retry requires an intact build checkpoint.')
      for (const {session} of plan.workers) {
        if (session.status !== 'error') continue
        const team = session.team!
        if (checkpoint.step === 'reviewing') {
          if (team.role !== 'Reviewer' || session.writable) throw new Error('Invalid review checkpoint.')
          // A fresh thread cannot clarify an earlier answer. Replay the full
          // patch, including any previously approved sections, with new checks.
          delete team.clarifying
          delete team.reviewRevision
          delete team.reviewPart
        }
        // Keep the isolated checkout and audit trail, but never resume a looping thread.
        const previous = (team.restartUsage ?? []).reduce<number>((sum,n)=>sum+(n??0),0)
        const spent = (team.priorTokens ?? 0) + (session.usage?.inputTokens ?? 0) + (session.usage?.outputTokens ?? 0)
        const amount = Math.max(0,spent-previous)
        team.restartUsage = [...(team.restartUsage ?? []),session.usage || amount ? amount : null]
        if (session.usage?.scope === 'thread') {
          team.priorTokens = (team.priorTokens ?? 0) + session.usage.inputTokens + session.usage.outputTokens
          delete session.usage
        }
        session.externalId = ''
        delete team.toolStalled
        this.log(session.id, 'info', 'Tool limit reached. Retrying this role with a fresh provider session.')
      }
    }
    if (checkpoint.step === 'planning') this.nextPass(lead)
    lead.status = 'running'
    delete checkpoint.recovery
    lead.team!.phase = checkpoint.step
    return this.beginTeam(plan, true)
  }

  private beginTeam(plan: Plan, resume = false): Session {
    const {lead, prompt, notes} = plan
    this.save(lead)
    this.open(lead, resume ? null : prompt, notes, async slot => {
      // Only the time limit renews on resume. In-flight work may still report more usage.
      const limits = lead.team?.checkpoint
      if (limits?.runtimeMinutes) {
        slot.deadline = setTimeout(() => {
          if (!this.owned(lead.id, slot.abort)) return
          this.log(lead.id, 'info', 'Milestone time limit reached. Resume from the saved checkpoint.')
          this.stop(lead.id)
        }, limits.runtimeMinutes * 60_000)
      }
      if (limits?.tokenBudget) {
        const threads = new Map<string,number>()
        for (const {id,usage} of [lead,...plan.workers.map(w=>w.session)]) {
          if (usage?.scope === 'thread') threads.set(id, usage.inputTokens + usage.outputTokens)
        }
        slot.budget = {remaining:limits.tokenBudget - teamTokens(this.store.sessions(), lead.id), threads}
      }
      const supervisor: Supervisor = {
        signal: slot.abort.signal,
        store: this.store,
        start: (worker, instruction, label) => {
          this.nextPass(worker)
          this.save(worker)
          this.begin(worker, label ?? prompt, notes, instruction, !!label && label !== prompt)
          return this.live.get(worker.id)!.done
        },
        stop: id => this.stop(id),
        save: session => this.save(session),
        info: text => this.log(lead.id, 'info', text),
      }
      const summary = lead.team?.workflow === 'milestone'
        ? await collectMilestone(plan, {...supervisor, plan: instruction => this.execute(lead, instruction, slot, true)})
        : await collectTeam(plan, supervisor)
      slot.abort.signal.throwIfAborted()
      if (summary === null) {
        const current = this.store.session(lead.id)
        if (active(current)) this.save({...current, status: 'stopped'})
        return
      }
      if (lead.team?.workflow) {
        this.nextPass(lead)
        this.save(lead)
      }
      await this.execute(lead, summary, slot)
    })
    return lead
  }

  private nextPass(session: Session) {
    const {team, usage} = session
    if (team?.workflow && usage?.scope === 'turn') {
      team.priorTokens = (team.priorTokens ?? 0) + usage.inputTokens + usage.outputTokens
    }
    if (team) delete team.toolStalled
    session.status = 'running'
    // Thread usage is cumulative. Keep its last report until the next one arrives
    // so a resumed lead cannot temporarily restore spent roadmap allowance.
    if (usage?.scope !== 'thread') delete session.usage
    this.emit({type: 'stream', sessionId: session.id, text: ''})
  }

  link(projectId: string, provider: LinkProvider, thread: SavedThread, model: string): Session {
    const project = this.store.project(projectId)
    const location = project.remote ? project.remote + ':' + project.remotePath : project.root
    const matching = this.store.sessions().find(session => session.provider === provider &&
      session.externalId === thread.externalId && session.location === location)
    if (matching) {
      if (matching.projectId !== projectId) throw new Error('This conversation is already linked to another project.')
      return matching
    }
    if (thread.active) throw new Error('Wait for the current turn to finish before linking.')
    const session: Session = {
      id: randomUUID(), title: thread.title, projectId, provider, location,
      model: provider === 'opencode' ? model : '', writable: false,
      externalId: thread.externalId, status: 'linked', updated: Date.now(), context: [],
    }
    this.save(session)
    this.log(session.id,'info','Linked a saved conversation. Earlier messages stay in the provider. No prompt has been sent.')
    return session
  }

  turn(id: string, prompt: string, context: string[], expected?: Reference[]): Session {
    const session = this.store.session(id)
    const live = this.live.get(id)
    if ((live && !live.closed) || active(session)) throw new Error('This session already has a turn in progress.')
    const coordinator = session.team && this.store.session(session.team.leadId)
    if (coordinator?.team?.checkpoint) throw new Error('Resume this milestone from its agent wall.')
    if (session.team && session.team.index > 0 && coordinator?.team?.phase) {
      throw new Error('Wait for the team to finish before continuing this worker.')
    }
    if (!session.externalId) throw new Error('This run has no provider session ID. Start a new run instead.')
    const project=this.store.project(session.projectId)
    const location=session.provider==='opencode' && project.remote ? project.remote+':'+project.remotePath : project.root
    if (!session.team?.base && location !== session.location)throw new Error('This session belongs to another workspace location.')
    const notes = this.prepare(session.projectId, prompt, context, expected)
    if (session.team?.workflow && session.writable && coordinator?.team?.reviewRevision) {
      delete coordinator.team.reviewRevision
      coordinator.team.verdict = 'unverified'
      this.save(coordinator)
    }
    this.nextPass(session)
    if (session.team?.index === 0) session.team.initialContext ??= session.context
    session.context = [...context]
    this.save(session)
    this.begin(session, prompt, notes)
    return session
  }

  async settled(id:string){
    await this.live.get(id)?.done
  }

  stop(id: string): void {
    const run = this.live.get(id)
    if (!run || run.closed || run.stopping) return
    run.stopping = true
    this.clear(id)
    this.dropStream(id, run.abort)
    if (run.timeout !== undefined) {
      clearTimeout(run.timeout)
      run.timeout = undefined
    }
    run.abort.abort()
  }

  approve(id: string, entryId: number, allow: boolean): void {
    const wait = this.pending.get(id)
    if (!wait || wait.entryId !== entryId) return
    this.pending.delete(id)
    const session = this.store.session(id)
    if (session.status === 'waiting') {
      session.status = 'running'
      this.save(session)
    }
    this.log(id,'info',allow ? 'Permission granted for this operation.' : 'Permission denied.')
    wait.resolve(allow)
  }

  async close(): Promise<void> {
    const runs = [...this.live.values()]
    for (const id of [...this.live.keys()]) this.stop(id)
    await Promise.all(runs.map(run => run.done))
  }

  private prepare(projectId: string, prompt: string, context: string[], expected?: Reference[]): Note[] {
    if (!prompt.trim()) throw new Error('Enter a prompt.')
    const project=this.store.project(projectId)
    if(context.length) this.store.refresh(project)
    const notes = context.map(id => this.store.note(id))
    if (notes.some(note => note.projectId !== projectId)) throw new Error('Selected notes must belong to this project.')
    if (expected && (expected.length !== notes.length || notes.some((note, i) =>
      expected[i]?.revision !== note.revision || expected[i]?.path !== note.path))) {
      throw new Error('A selected note changed. Check the updated preview before sending again.')
    }
    if (attach(prompt, notes).length > MAX_INPUT) throw new Error('Prompt and context must be at most 80000 characters.')
    return notes
  }

  private begin(session: Session, prompt: string, notes: Note[], prepared?: string, assigned = false): void {
    this.open(session, prompt, notes, slot => this.execute(session, prepared ?? attach(prompt, notes), slot), assigned)
  }

  private open(session: Session, prompt: string | null, notes: Note[], task: (slot: Live) => Promise<void>, assigned = false): void {
    try {
      if (prompt === null) this.log(session.id, 'info', 'Resumed from the saved milestone checkpoint.')
      else this.log(session.id, assigned ? 'info' : 'user', prompt)
      if (notes.length) this.log(session.id, 'info', notes.map(note => `${note.path} @ ${note.revision}`).join('\n'))
      const slot: Live = {abort: new AbortController(), done: Promise.resolve()}
      this.live.set(session.id, slot)
      slot.done = task(slot).catch(error => {
        this.settleActive(session.id, slot.abort, error)
      }).finally(() => {
        this.release(session.id, slot)
      })
    } catch (error) {
      this.settleActive(session.id, undefined, error)
      throw error
    }
  }

  private async execute(session: Session, prompt: string, slot: Live, planning = false) {
    slot.timeout = setTimeout(() => slot.abort.abort(), TIMEOUT)
    await this.run(session, prompt, slot.abort, planning)
  }

  private release(id: string, slot: Live): void {
    clearTimeout(slot.deadline)
    if (slot.timeout !== undefined) {
      clearTimeout(slot.timeout)
      slot.timeout = undefined
    }
    this.dropStream(id, slot.abort)
    slot.closed = true
    if (this.live.get(id) === slot) this.live.delete(id)
  }

  private owned(id: string, abort: AbortController): Live | undefined {
    const slot = this.live.get(id)
    if (!slot || slot.abort !== abort || slot.closed || abort.signal.aborted) return
    return slot
  }

  private async run(session: Session, prompt: string, abort: AbortController, planning: boolean): Promise<void> {
    let failed = false
    let answered = false
    let disconnected = false
    let drop: (() => void) | undefined
    try {
      const budget = session.team?.workflow && this.live.get(session.team.leadId)?.budget
      if (budget && budget.remaining <= 0) throw new Error('Reported token budget reached. Raise the cumulative budget to resume.')
      let counted = 0
      const source = this.store.project(session.projectId)
      let project = source
      const roadmap=session.team && this.store.session(session.team.leadId).team?.roadmap
      const pool=roadmap && this.roadmapBudgets.get(roadmap.id)
      const remaining=pool?.remaining
      abort.signal.throwIfAborted()
      let remainingTokens = remaining ? remaining() : budget?.remaining
      if (remainingTokens !== undefined && remainingTokens <= 0) throw new Error('Roadmap allowance exhausted.')
      abort.signal.throwIfAborted()
      drop = () => this.dropStream(session.id, abort)
      abort.signal.addEventListener('abort', drop, { once: true })
      const hooks: Hooks = {
        stalled: () => {
          if (!this.owned(session.id, abort)) return
          if (roadmap) this.stalledWorkers.get(roadmap.id)?.add(session.id)
          const stalled = this.store.session(session.id)
          if (stalled.team?.workflow && stalled.team.index > 0) {
            stalled.team.toolStalled = true
            this.save(stalled)
          }
        },
        usage: usage => {
          if (!this.owned(session.id, abort)) return
          const current = this.store.session(session.id)
          // Do not refund spent tokens on a late, smaller cumulative report.
          if (current.usage?.scope === usage.scope &&
              current.usage.inputTokens + current.usage.outputTokens > usage.inputTokens + usage.outputTokens) return
          if (budget) {
            const total = usage.inputTokens + usage.outputTokens
            const prior = usage.scope === 'thread' ? budget.threads.get(session.id) ?? 0 : counted
            budget.remaining -= Math.max(0, total - prior)
            if (usage.scope === 'thread') budget.threads.set(session.id, Math.max(total, prior))
            else counted = Math.max(total, prior)
          }
          current.usage = session.usage = usage
          this.save(current)
          remaining?.()
        },
        changed: path => {
          if (!this.owned(session.id, abort)) return
          const local=relativeChangedPath(project.root,path)
          if (!local)return
          const current=this.store.session(session.id)
          const paths=current.changedFiles??[]
          if(paths.length>=300 || paths.includes(local))return
          current.changedFiles=session.changedFiles=[...paths,local]
          this.save(current)
        },
        message: text => {
          if (!this.owned(session.id, abort)) return
          this.flushStream(session.id, abort)
          if (text.trim()) answered = true
          this.log(session.id, 'agent', text)
        },
        stream: text => { if (this.owned(session.id, abort)) this.queueStream(session.id, text, abort) },
        event: (type, text) => {
          if (!this.owned(session.id, abort)) return
          if (type === 'error') failed = true
          this.log(session.id, type, text)
        },
        identify: externalId => {
          const slot = this.live.get(session.id)
          if (!slot || slot.abort !== abort || slot.closed) return
          const current = this.store.session(session.id)
          if ((current.externalId && current.externalId !== externalId) || (session.externalId && session.externalId !== externalId)) {
            throw new Error('Unexpected provider session ID.')
          }
          if (current.externalId || session.externalId) {
            session.externalId = current.externalId || session.externalId
            return
          }
          current.externalId = session.externalId = externalId
          this.save(current)
        },
        permission: description => this.permission(session, description, abort.signal),
      }
      const team = session.team
      const leadTeam = team?.workflow && this.store.session(team.leadId).team
      const ceiling = pool?.ceiling ?? leadTeam?.checkpoint?.tokenBudget
      const named = roadmap ? roadmap.namedCreation : !!leadTeam && creationBrief(this.store.events(team!.leadId).find(e => e.type === 'user')?.text ?? '')
      const ticket = team && ceiling && remainingTokens !== undefined && session.provider === 'grok'
        ? await this.reservations.reserve(roadmap?.id ?? team.leadId, () => remaining ? remaining() ?? 0 : budget?.remaining ?? 0, ceiling, team.role, abort.signal)
        : undefined
      if (ticket) remainingTokens = ticket.available
      try {
        try {
          abort.signal.throwIfAborted()
          const snapshot=!session.writable && roadmap?.snapshot
          if(snapshot){
            const verified=await verifyTeamWorktree(this.store.folder, source.root,snapshot.id,snapshot.head,abort.signal)
            if(verified.head!==snapshot.head)throw new Error('Roadmap snapshot moved.')
            project={...source,root:verified.checkout}
          }
          if (session.team && session.writable) {
            const {base, index} = session.team
            if (!base || index === 0 || project.remote) throw new Error('This worker has no verified worktree.')
            const {checkout: root} = await verifyTeamWorktree(this.store.folder, project.root, session.id, base, abort.signal)
            if (root !== session.location) throw new Error('The worker’s checkout changed. Verify its location.')
            project = {...project, root}
          }
          abort.signal.throwIfAborted()
          const balance = remaining ? remaining() : budget?.remaining
          if (balance !== undefined) {
            if (balance <= 0) throw new Error('Reported token budget reached. Review usage before resuming.')
            remainingTokens = Math.min(balance,remainingTokens ?? balance)
          }
          abort.signal.throwIfAborted()
          const job: Job = { session, project, prompt, hooks, signal: abort.signal, remainingTokens, direct:roadmap?.direct || named, namedCreation:named }
          if (session.provider === 'codex') await this.balancer.run(route=>route ? runCodex(job,route) : runCodex(job))
          else disconnected = (await runCli(job)) === 'disconnected'
        } finally { ticket?.release() }
        if (session.team && !abort.signal.aborted && !failed && !disconnected) {
          let emptyPatch = false
          if (session.team.base) {
            const verified = await verifyTeamWorktree(this.store.folder, source.root, session.id, session.team.base, abort.signal)
            if (verified.checkout !== project.root) throw new Error('The worker’s checkout changed while it was running.')
            const files = await teamFileNames(verified)
            if (this.owned(session.id, abort)) {
              const current = this.store.session(session.id)
              emptyPatch = files.length === 0 && session.team.workflow === 'milestone' &&
                !!this.store.session(session.team.leadId).team?.checkpoint
              current.changedFiles = files
              this.save(current)
            }
          }
          if (emptyPatch || !answered) {
            const reason = emptyPatch ? session.team.role + ' returned no patch.' : 'The provider finished without a final answer.'
            const checkpoint = session.team.workflow && this.store.session(session.team.leadId).team?.checkpoint
            if (checkpoint && (!budget || budget.remaining > 0) && session.provider === 'grok' && session.externalId &&
                (session.team.retries ?? 0) < (checkpoint.retryLimit ?? 0)) {
              session.team.retries = (session.team.retries ?? 0) + 1
              this.log(session.id, 'info', reason + ' Continuing in the same session (' + session.team.retries + '/' + checkpoint.retryLimit + ').')
              this.nextPass(session)
              this.save(session)
              this.dropStream(session.id, abort)
              // Keep the original deadline and cancellation signal across retries.
              if (drop) abort.signal.removeEventListener('abort', drop)
              return await this.run(session, reason + ' Continue the existing assignment now. ' +
                (emptyPatch ? 'Implement the requested edits in the existing worktree. ' : '') +
                'Finish with the requested final report. Do not repeat progress notes.', abort, planning)
            }
            throw new Error(reason)
          }
        }
      } catch (error) {
        failed = true
        if (!abort.signal.aborted) this.log(session.id, 'error', error instanceof Error ? error.message : String(error))
      }
    } catch (error) {
      failed = true
      try {
        if (!abort.signal.aborted) this.log(session.id, 'error', error instanceof Error ? error.message : String(error))
      } catch { /* Keep terminal cleanup going if history cannot be written. */ }
    } finally {
      if (drop) abort.signal.removeEventListener('abort', drop)
      const slot = this.live.get(session.id)
      if (slot?.abort === abort && slot.timeout !== undefined) {
        clearTimeout(slot.timeout)
        slot.timeout = undefined
      }
      if (abort.signal.aborted) this.dropStream(session.id, abort)
      else this.flushStream(session.id, abort)
      if (slot?.abort === abort && !planning) slot.closed = true
    }
    try {
      this.clear(session.id)
      const current = this.store.session(session.id)
      const slot = this.live.get(session.id)
      if (slot?.abort === abort && slot.stopping) {
        current.status = 'stopped'
        this.save(current)
        return
      }
      if (current.status === 'stopped') return
      if (abort.signal.aborted) {
        current.status = 'error'
        this.save(current)
        this.log(current.id, 'error', 'The turn timed out after 45 minutes.')
        return
      }
      if (planning && !disconnected && !failed) {
        this.dropStream(session.id, abort)
        this.emit({ type: 'stream', sessionId: session.id, text: '' })
        return
      }
      current.status = disconnected ? 'disconnected' : failed ? 'error' : 'complete'
      if (current.status === 'complete' && current.team?.phase === 'synthesizing') {
        const checkpoint = current.team.checkpoint
        if (checkpoint) {
          closePhaseTimes(checkpoint)
          if (checkpoint.phaseTimes) current.team.phaseTimes = checkpoint.phaseTimes
          if (checkpoint.tokenBudget && !current.team.roadmap) current.team.tokenBudget = checkpoint.tokenBudget
        }
        delete current.team.checkpoint
      }
      this.save(current)
    } catch (error) {
      this.settleActive(session.id, abort, error)
    }
    this.settleActive(session.id, abort)
  }

  private settleActive(id: string, abort: AbortController | undefined, error?: unknown): void {
    try {
      const current = this.store.session(id)
      if (!active(current)) return
      const slot = this.live.get(id)
      if (abort && slot?.abort === abort && slot.stopping) current.status = 'stopped'
      else current.status = 'error'
      this.save(current)
      if (current.status === 'error' && error !== undefined && abort && !abort.signal.aborted) {
        try { this.log(id, 'error', error instanceof Error ? error.message : String(error)) } catch { /* History is best-effort during cleanup. */ }
      }
    } catch { /* The session row may already be gone. */ }
  }

  replayStreams(send: (signal: Signal) => void): void {
    for (const [sessionId,run] of this.live) {
      if (run.closed || run.stopping || run.abort.signal.aborted) continue
      const session = this.store.sessions().find(item => item.id === sessionId)
      if (!session || !active(session)) continue
      const latest = run.stream !== undefined ? (run.streamRedacted ? run.stream : redact(run.stream)) : undefined
      send({type:'stream',sessionId,text: latest || run.preview || ''})
    }
  }

  private queueStream(sessionId: string, text: string, abort: AbortController): void {
    const slot = this.owned(sessionId, abort)
    if (!slot) return
    if (text.length > 120000) {
      slot.stream = redact(text).slice(-120000)
      slot.streamRedacted = true
    } else {
      slot.stream = text
      slot.streamRedacted = false
    }
    if (slot.timer !== undefined) return
    slot.timer = setTimeout(() => {
      slot.timer = undefined
      if (this.live.get(sessionId) !== slot || slot.closed) return
      this.flushStream(sessionId, abort)
    }, STREAM_FLUSH_MS)
  }

  private flushStream(sessionId: string, abort: AbortController): void {
    const slot = this.live.get(sessionId)
    if (!slot || slot.abort !== abort) return
    if (slot.timer !== undefined) {
      clearTimeout(slot.timer)
      slot.timer = undefined
    }
    const pending = slot.stream
    const alreadyRedacted = slot.streamRedacted
    slot.stream = undefined
    slot.streamRedacted = undefined
    if (pending === undefined || slot.closed || abort.signal.aborted) return
    const text = alreadyRedacted ? pending : redact(pending)
    slot.preview = text
    this.emit({ type: 'stream', sessionId, text })
  }

  private dropStream(sessionId: string, abort: AbortController): void {
    const slot = this.live.get(sessionId)
    if (!slot || slot.abort !== abort) return
    if (slot.timer !== undefined) {
      clearTimeout(slot.timer)
      slot.timer = undefined
    }
    slot.stream = undefined
    slot.streamRedacted = undefined
    slot.preview = undefined
  }

  private permission(session: Session, description: string, signal: AbortSignal): Promise<boolean> {
    if (session.provider !== 'codex') return Promise.reject(new Error('This provider does not support interactive approval.'))
    if (signal.aborted) return Promise.resolve(false)
    const slot = this.live.get(session.id)
    if (!slot || slot.closed || slot.abort.signal !== signal) return Promise.resolve(false)
    if (this.pending.has(session.id)) return Promise.resolve(false)
    const entry = this.log(session.id, 'approval', description)
    const current = this.store.session(session.id)
    current.status = 'waiting'
    session.status = 'waiting'
    this.save(current)
    return new Promise(resolve => {
      let settled = false
      const finish = (allow: boolean) => {
        if (settled) return
        settled = true
        signal.removeEventListener('abort', onAbort)
        resolve(allow)
      }
      const onAbort = () => {
        if (this.pending.get(session.id)?.entryId === entry.id) this.pending.delete(session.id)
        finish(false)
      }
      this.pending.set(session.id, { entryId: entry.id, resolve: finish })
      signal.addEventListener('abort', onAbort, { once: true })
    })
  }

  private clear(id: string): void {
    const wait = this.pending.get(id)
    if (!wait) return
    this.pending.delete(id)
    wait.resolve(false)
  }

  private save(session: Session): void {
    if (!active(session) && session.team) {
      delete session.team.phase
      if (session.team.checkpoint) closePhaseTimes(session.team.checkpoint)
    }
    session.updated = Date.now()
    this.store.saveSession(session)
    this.emit({ type: 'update' })
  }

  private log(sessionId: string, type: Entry['type'], text: string): Entry {
    const entry = this.store.append(sessionId, type, text)
    this.emit({ type: 'event', entry })
    return entry
  }
}
