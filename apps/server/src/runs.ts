import { randomUUID } from 'node:crypto'
import { runCli } from './cli'
import { runCodex } from './codex'
import type { Store } from './store'
import { active } from '../../../packages/shared/src/model'
import type { Entry, Hooks, Job, Note, Provider, Session, Signal, SavedThread, LinkProvider } from '../../../packages/shared/src/model'

import { attach, MAX_INPUT, type Reference } from '../../../packages/shared/src/context'
import { relative,isAbsolute } from 'node:path'
import { redact } from './redact'
const TIMEOUT = 45 * 60 * 1000
const STREAM_FLUSH_MS = 200

export class Runs {
  private live = new Map<string, { abort: AbortController; done: Promise<void>; preview?: string }>()
  private pending = new Map<string, { entryId: number; resolve: (allow: boolean) => void }>()
  private streams = new Map<string, { text: string; timer: ReturnType<typeof setTimeout> | undefined; signal: AbortSignal }>()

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
    this.launch(session, prompt, notes)
    return session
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
    const session = this.session(id)
    if (this.live.has(id) || active(session)) throw new Error('This session already has a turn in progress.')
    if (!session.externalId) throw new Error('This run has no provider session ID. Start a new run instead.')
    const project=this.store.project(session.projectId)
    const location=session.provider==='opencode' && project.remote ? project.remote+':'+project.remotePath : project.root
    if(location!==session.location)throw new Error('This session belongs to another workspace location.')
    const notes = this.prepare(session.projectId, prompt, context, expected)
    session.context = [...context]
    session.status = 'running'
    this.save(session)
    this.launch(session, prompt, notes)
    return session
  }

  stop(id: string): void {
    const run = this.live.get(id)
    if (!run) return
    this.clear(id)
    const session = this.session(id)
    session.status = 'stopped'
    this.save(session)
    run.abort.abort()
  }

  approve(id: string, entryId: number, allow: boolean): void {
    const wait = this.pending.get(id)
    if (!wait || wait.entryId !== entryId) return
    this.pending.delete(id)
    const session = this.session(id)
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

  private launch(session: Session, prompt: string, notes: Note[]): void {
    this.log(session.id, 'user', prompt)
    if (notes.length) this.log(session.id, 'info', notes.map(note => `${note.path} @ ${note.revision}`).join('\n'))
    const abort = new AbortController()
    const timer = setTimeout(() => abort.abort(), TIMEOUT)
    const slot = { abort, done: Promise.resolve() }
    this.live.set(session.id, slot)
    slot.done = this.run(session, attach(prompt, notes), abort).finally(() => {
      clearTimeout(timer)
      this.live.delete(session.id)
    })
  }

  private async run(session: Session, prompt: string, abort: AbortController): Promise<void> {
    let failed = false
    let disconnected = false
    const project = this.store.project(session.projectId)
    const drop = () => this.dropStream(session.id)
    abort.signal.addEventListener('abort', drop, { once: true })
    const hooks: Hooks = {
      changed: path => {
        if (abort.signal.aborted) return
        const local=relative(project.root,isAbsolute(path)?path:project.root+'/'+path)
        if (!local || local==='..' || local.startsWith('../') || local.includes('\0'))return
        const current=this.session(session.id)
        const paths=current.changedFiles??[]
        if(paths.length>=300 || paths.includes(local))return
        current.changedFiles=session.changedFiles=[...paths,local]
        this.save(current)
      },
      message: text => {
        if (abort.signal.aborted) return
        this.flushStream(session.id)
        this.log(session.id, 'agent', text)
      },
      stream: text => { if (!abort.signal.aborted) this.queueStream(session.id, text, abort.signal) },
      event: (type, text) => {
        if (abort.signal.aborted) return
        if (type === 'error') failed = true
        this.log(session.id, type, text)
      },
      identify: externalId => {
        if (abort.signal.aborted) return
        if (session.externalId && session.externalId !== externalId) throw new Error('Unexpected provider session ID.')
        if (session.externalId) return
        session.externalId = externalId
        this.save(session)
      },
      permission: description => this.permission(session, description, abort.signal),
    }
    const job: Job = { session, project, prompt, hooks, signal: abort.signal }
    try {
      if (session.provider === 'codex') await runCodex(job)
      else disconnected = (await runCli(job)) === 'disconnected'
    } catch (error) {
      failed = true
      if (!abort.signal.aborted) this.log(session.id, 'error', error instanceof Error ? error.message : String(error))
    }
    abort.signal.removeEventListener('abort', drop)
    if (abort.signal.aborted) this.dropStream(session.id)
    else this.flushStream(session.id)
    this.clear(session.id)
    const current = this.session(session.id)
    if (current.status === 'stopped') return
    if (abort.signal.aborted) {
      current.status = 'error'
      this.save(current)
      this.log(current.id, 'error', 'The turn timed out after 45 minutes.')
      return
    }
    current.status = disconnected ? 'disconnected' : failed ? 'error' : 'complete'
    this.save(current)
  }

  replayStreams(send: (signal: Signal) => void): void {
    for (const [sessionId,run] of this.live) {
      if (run.preview && !run.abort.signal.aborted) send({type:'stream',sessionId,text:run.preview})
    }
  }

  private queueStream(sessionId: string, text: string, signal: AbortSignal): void {
    if (signal.aborted) return
    const slice = text.slice(-120000)
    const pending = this.streams.get(sessionId)
    if (pending) {
      pending.text = slice
      return
    }
    const next = { text: slice, timer: undefined as ReturnType<typeof setTimeout> | undefined, signal }
    this.streams.set(sessionId, next)
    next.timer = setTimeout(() => {
      next.timer = undefined
      this.flushStream(sessionId)
    }, STREAM_FLUSH_MS)
  }

  private flushStream(sessionId: string): void {
    const pending = this.streams.get(sessionId)
    if (!pending) return
    if (pending.timer !== undefined) {
      clearTimeout(pending.timer)
      pending.timer = undefined
    }
    this.streams.delete(sessionId)
    if (pending.signal.aborted) return
    const text = redact(pending.text)
    const run = this.live.get(sessionId)
    if (run) run.preview = text
    this.emit({ type: 'stream', sessionId, text })
  }

  private dropStream(sessionId: string): void {
    const pending = this.streams.get(sessionId)
    if (!pending) return
    if (pending.timer !== undefined) clearTimeout(pending.timer)
    this.streams.delete(sessionId)
  }

  private permission(session: Session, description: string, signal: AbortSignal): Promise<boolean> {
    if (session.provider !== 'codex') return Promise.reject(new Error('This provider does not support interactive approval.'))
    if (signal.aborted) return Promise.resolve(false)
    if (this.pending.has(session.id)) return Promise.resolve(false)
    const entry = this.log(session.id, 'approval', description)
    session.status = 'waiting'
    this.save(session)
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

  private session(id: string): Session {
    const session = this.store.sessions().find(item => item.id === id)
    if (!session) throw new Error('Unknown session')
    return session
  }

  private save(session: Session): void {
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
