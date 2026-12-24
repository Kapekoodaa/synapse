import { randomUUID } from 'node:crypto'
import { runCli } from './cli'
import { collectTeam, prepareTeam, type TeamRequest } from './teams'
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
  closed?: boolean
  stopping?: boolean
}

export class Runs {
  readonly balancer = new Balancer()
  private live = new Map<string, Live>()
  private pending = new Map<string, { entryId: number; resolve: (allow: boolean) => void }>()

  constructor(private store: Store, private emit: (signal: Signal) => void) {}

  start(projectId: string, provider: Provider, prompt: string, context: string[], writable: boolean, model: string, expected?: Reference[]): Session {
    const project = this.store.project(projectId)
    const notes = this.prepare(projectId, prompt, context, expected)
    const remote = provider === 'opencode' && project.remote
    const session: Session = {
      id: randomUUID(),
      projectId,
      title: redact(prompt).trim().split('\n')[0].slice(0, 80),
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
    const plan = prepareTeam(input, project, notes)
    const {lead} = plan
    this.save(lead)
    this.open(lead, prompt, notes, async slot => {
      const summary = await collectTeam(plan, {
        signal: slot.abort.signal,
        store: this.store,
        start: (worker, instruction) => {
          this.save(worker)
          this.begin(worker, prompt, notes, instruction)
          return this.live.get(worker.id)!.done
        },
        stop: id => this.stop(id),
        save: session => this.save(session),
        info: text => this.log(lead.id, 'info', text),
      })
      slot.abort.signal.throwIfAborted()
      if (summary === null) {
        this.save({...this.store.session(lead.id), status: 'stopped'})
        return
      }
      await this.execute(lead, summary, slot)
    })
    return lead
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
    if (session.team && session.team.index > 0 && this.store.session(session.team.leadId).team?.phase) {
      throw new Error('Wait for the team to finish before continuing this worker.')
    }
    if (!session.externalId) throw new Error('This run has no provider session ID. Start a new run instead.')
    const project=this.store.project(session.projectId)
    const location=session.provider==='opencode' && project.remote ? project.remote+':'+project.remotePath : project.root
    if (!session.team?.base && location !== session.location)throw new Error('This session belongs to another workspace location.')
    const notes = this.prepare(session.projectId, prompt, context, expected)
    delete session.usage
    if (session.team?.index === 0) session.team.initialContext ??= session.context
    session.context = [...context]
    session.status = 'running'
    this.save(session)
    this.emit({ type: 'stream', sessionId: id, text: '' })
    this.begin(session, prompt, notes)
    return session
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

  private begin(session: Session, prompt: string, notes: Note[], prepared?: string): void {
    this.open(session, prompt, notes, slot => this.execute(session, prepared ?? attach(prompt, notes), slot))
  }

  private open(session: Session, prompt: string, notes: Note[], task: (slot: Live) => Promise<void>): void {
    try {
      this.log(session.id, 'user', prompt)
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

  private async execute(session: Session, prompt: string, slot: Live) {
    slot.timeout = setTimeout(() => slot.abort.abort(), TIMEOUT)
    await this.run(session, prompt, slot.abort)
  }

  private release(id: string, slot: Live): void {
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

  private async run(session: Session, prompt: string, abort: AbortController): Promise<void> {
    let failed = false
    let answered = false
    let disconnected = false
    let drop: (() => void) | undefined
    try {
      const source = this.store.project(session.projectId)
      let project = source
      if (session.team && session.writable) {
        const {base, index} = session.team
        if (!base || index === 0 || project.remote) throw new Error('This worker has no verified worktree.')
        const {checkout: root} = await verifyTeamWorktree(this.store.folder, project.root, session.id, base, abort.signal)
        if (root !== session.location) throw new Error('The worker’s checkout changed. Verify its location.')
        project = {...project, root}
      }
      abort.signal.throwIfAborted()
      drop = () => this.dropStream(session.id, abort)
      abort.signal.addEventListener('abort', drop, { once: true })
      const hooks: Hooks = {
        usage: usage => {
          if (!this.owned(session.id, abort)) return
          const current = this.store.session(session.id)
          current.usage = session.usage = usage
          this.save(current)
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
      const job: Job = { session, project, prompt, hooks, signal: abort.signal }
      try {
        if (session.provider === 'codex') await this.balancer.run(route=>route ? runCodex(job,route) : runCodex(job))
        else disconnected = (await runCli(job)) === 'disconnected'
        if (session.team && !abort.signal.aborted && !failed && !disconnected) {
          if (!answered) throw new Error('The provider finished without a final answer.')
          if (session.team.base) {
            const verified = await verifyTeamWorktree(this.store.folder, source.root, session.id, session.team.base, abort.signal)
            if (verified.checkout !== project.root) throw new Error('The worker’s checkout changed while it was running.')
            const files = await teamFileNames(verified)
            if (this.owned(session.id, abort)) {
              const current = this.store.session(session.id)
              current.changedFiles = files
              this.save(current)
            }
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
      if (slot?.abort === abort) slot.closed = true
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
      current.status = disconnected ? 'disconnected' : failed ? 'error' : 'complete'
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
    if (!active(session) && session.team) delete session.team.phase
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
