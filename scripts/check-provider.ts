// Opt-in integration diagnostic. Only fixed step names ever reach the console.
import {spawn, type ChildProcessWithoutNullStreams} from 'node:child_process'
import {createHash, randomBytes} from 'node:crypto'
import {once} from 'node:events'
import {mkdir, mkdtemp, readdir, readFile, rm, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {isAbsolute, join, resolve} from 'node:path'
import {createInterface} from 'node:readline'
import {setTimeout as delay} from 'node:timers/promises'
import {WebSocket} from 'ws'
import type {Entry, Project, Provider, Session, Snapshot} from '../packages/shared/src/model.ts'

type Options = {provider: Provider; model?: string; team?: boolean; cwd?: string; serverPath?: string; signal?: AbortSignal}
type Request = <T>(path: string, body?: unknown) => Promise<T>
const root = resolve(import.meta.dirname, '..')
const startMs = 30_000
const httpMs = 20_000
const stopMs = 12_000

export class UsageError extends Error {
  constructor() {
    super('Usage: node scripts/check-provider.ts <grok|codex|opencode> [opencode-model] [--team]')
  }
}

export class CheckError extends Error {
  readonly step: string
  constructor(step: string) {
    super(step)
    this.name = 'CheckError'
    this.step = step
  }
}

export function parseArgs(argv: string[]): {provider: Provider; model: string; team?: boolean} {
  const team = argv.at(-1) === '--team'
  const [provider, model = '', ...extra] = team ? argv.slice(0, -1) : argv
  if (provider !== 'codex' && provider !== 'grok' && provider !== 'opencode') throw new UsageError()
  if (extra.length || (model && provider !== 'opencode') || !/^(?:[\w][\w./#:-]{0,127})?$/.test(model)) throw new UsageError()
  return {provider, model, ...(team ? {team: true} : {})}
}

export function rememberPrompt(token: string) {
  return 'Remember this short token for a later question: ' + token +
    '. Do not use tools, read or write files. Reply with the single word READY.'
}

export function recallPrompt() {
  return 'What short token did I ask you to remember? Reply with only that token. Do not use tools, read or write files.'
}

export async function snapshotTree(dir: string, prefix = ''): Promise<string> {
  const rows: string[] = []
  const entries = await readdir(dir, {withFileTypes: true})
  for (const entry of entries.sort((a,b) => a.name.localeCompare(b.name))) {
    const file = join(dir, entry.name)
    const rel = prefix + entry.name
    if (entry.isDirectory()) rows.push(rel + '/', await snapshotTree(file, rel + '/'))
    else if (entry.isFile()) rows.push(rel + ':' + createHash('sha256').update(await readFile(file)).digest('hex'))
    else rows.push(rel + ':other')
  }
  return rows.join('\n')
}

function closed(child: ChildProcessWithoutNullStreams) {
  return child.exitCode !== null || child.signalCode !== null
}

async function stopChild(child: ChildProcessWithoutNullStreams) {
  if (closed(child) || !child.pid) return
  const exit = once(child, 'close')
  // EOF invokes the desktop shutdown path on both platforms and lets the
  // backend drain each turn, including providers with their own process group.
  child.stdin.end()
  const timer = setTimeout(() => {
    if (closed(child)) return
    if (process.platform === 'win32' && child.pid && process.env.SystemRoot) {
      const kill = spawn(join(process.env.SystemRoot, 'System32', 'taskkill.exe'),
        ['/PID', String(child.pid), '/T', '/F'], {windowsHide:true, stdio:'ignore', timeout:3000})
      kill.once('error', () => child.kill('SIGKILL'))
      kill.once('close', () => { if (!closed(child)) child.kill('SIGKILL') })
    } else child.kill('SIGKILL')
  }, stopMs)
  try {
    await exit
  } finally {
    clearTimeout(timer)
  }
}

async function connect(child: ChildProcessWithoutNullStreams, signal: AbortSignal): Promise<Request> {
  const startup = AbortSignal.any([signal, AbortSignal.timeout(startMs)])
  const output = createInterface({input: child.stdout})
  try {
    const [line] = await Promise.race([
      once(output, 'line', {signal:startup}),
      once(child, 'exit', {signal:startup}).then(() => { throw new CheckError('start') }),
    ])
    const url = new URL(line)
    const token = new URLSearchParams(url.hash.slice(1)).get('token')
    if (!token || url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || !url.port || url.username || url.password) {
      throw new CheckError('start')
    }
    const headers = {authorization: 'Bearer ' + token}
    const socket = new WebSocket('ws://' + url.host + '/api/live', {headers})
    socket.on('error', () => {})
    try {
      const [data] = await once(socket, 'message', {signal:startup})
      if (JSON.parse(data.toString()).type !== 'update') throw new CheckError('live')
    } finally {
      socket.terminate()
    }
    return async function request<T>(path: string, body?: unknown): Promise<T> {
      const response = await fetch(url.origin + '/api/' + path, {
        method: body === undefined ? 'GET' : 'POST',
        redirect: 'error',
        signal: AbortSignal.any([signal, AbortSignal.timeout(httpMs)]),
        headers: body === undefined ? headers : {...headers, 'content-type':'application/json'},
        body: body === undefined ? undefined : JSON.stringify(body),
      })
      if (!response.ok) throw new CheckError('http')
      return await response.json() as T
    }
  } finally {
    output.close()
    child.stdout.resume()
  }
}

async function waitForTurn(request: Request, id: string, signal: AbortSignal) {
  const configured = Number(process.env.CHECK_PROVIDER_TURN_MS)
  const timeout = Number.isFinite(configured) && configured > 0 ? configured : 600_000
  const deadline = Date.now() + timeout
  do {
    const {sessions} = await request<Snapshot>('workspace')
    const session = sessions.find(s => s.id === id)
    if (!session) throw new CheckError('session')
    const participants = sessions.filter(s => s.id === id || s.team?.leadId === id)
    for (const s of participants) {
      if (s.writable !== false) throw new CheckError('permissions')
      if (s.status !== 'waiting') continue
      const pending = (await request<Entry[]>('events/' + s.id)).findLast(e => e.type === 'approval')
      if (!pending) throw new CheckError('approval')
      await request('sessions/' + s.id + '/approve', {entryId: pending.id, allow:false})
    }
    if (session.status === 'complete' && session.externalId) return {session, participants}
    if (session.status !== 'running' && session.status !== 'waiting') throw new CheckError('turn')
    await delay(200, undefined, {signal})
  } while (Date.now() < deadline)
  throw new CheckError('timeout')
}

async function answer(request: Request, id: string, prompt: string, turn: number) {
  const history = await request<Entry[]>('events/' + id)
  const users = history.filter(e => e.type === 'user')
  const last = history.findLast(e => e.type === 'agent')
  if (users.length !== turn || users.at(-1)?.text !== prompt || !last?.text.trim() ||
      last.id <= users[turn - 1].id || new Set(history.map(e => e.id)).size !== history.length ||
      history.some(e => e.type === 'error' || e.sessionId !== id)) throw new CheckError('turns')
  return last.text
}

type Target = {projectId: string; provider: Provider; model: string}

async function checkRecall(start: () => Promise<Request>, request: Request, target: Target, signal: AbortSignal) {
  const token = 'tok_' + randomBytes(6).toString('hex')
  const prompt = rememberPrompt(token)
  const {id} = await request<Session>('sessions', {...target, context:[], writable:false, prompt})
  const {session: first} = await waitForTurn(request, id, signal)
  const reply = await answer(request, id, prompt, 1)
  if (first.provider !== target.provider || first.projectId !== target.projectId || !/\bREADY\b/i.test(reply)) {
    throw new CheckError('first-turn')
  }

  const resumed = await start()
  const {sessions} = await resumed<Snapshot>('workspace')
  const saved = sessions.find(s => s.id === id)
  if (!saved || saved.externalId !== first.externalId || saved.status !== 'complete' || saved.writable !== false ||
      sessions.filter(s => s.projectId === target.projectId).length !== 1) throw new CheckError('restart')
  const follow = recallPrompt()
  await resumed('sessions/' + id + '/turn', {prompt: follow, context:[]})
  const {session: second} = await waitForTurn(resumed, id, signal)
  if (second.externalId !== first.externalId) throw new CheckError('followup')
  if (!(await answer(resumed, id, follow, 2)).includes(token)) throw new CheckError('recall')
}

async function checkTeam(request: Request, target: Target, signal: AbortSignal) {
  const markers = [randomBytes(5).toString('hex'), randomBytes(5).toString('hex')]
  const prompt = 'Test message routing only. Use no tools and do not read or modify any files. ' +
    'Each worker returns only its assigned sample value. The lead should reply with both sample values, North then South, separated by a single space.'
  const workers = ['North','South'].map((role, i) => ({
    role, brief: 'Return exactly this sample value with no additional words: ' + markers[i], writable:false,
  }))
  const {id} = await request<Session>('teams', {...target, context:[], workers, prompt})
  const {participants} = await waitForTurn(request, id, signal)
  const members = participants.sort((a,b) => (a.team?.index ?? -1) - (b.team?.index ?? -1))
  if (members.length !== 3 || members[0]?.id !== id || new Set(members.map(s => s.externalId)).size !== 3 ||
      members.some((s, index) => !s.externalId || s.team?.leadId !== id || s.team.index !== index ||
        s.status !== 'complete' || s.provider !== target.provider || s.projectId !== target.projectId)) throw new CheckError('team')
  for (const [i, worker] of workers.entries()) {
    const session = members[i+1]
    const reply = await answer(request, session.id, prompt, 1)
    if (session.team?.role !== worker.role || !reply.includes(markers[i]) || reply.includes(markers[1-i])) {
      throw new CheckError('worker')
    }
  }
  const summary = await answer(request, id, prompt, 1)
  if (!markers.every(marker => summary.includes(marker))) throw new CheckError('summary')
}

export async function runCheck(input: Options) {
  const cwd = input.cwd ?? root
  const serverPath = input.serverPath ?? join(cwd,'dist','server.mjs')
  if (!isAbsolute(serverPath)) throw new CheckError('server')
  const folder = await mkdtemp(join(tmpdir(), 'synapse-provider-'))
  const profile = join(folder, 'profile')
  const project = join(folder, 'repo')
  const vault = join(project, 'Notes')
  const signal = input.signal ?? new AbortController().signal
  let child: ChildProcessWithoutNullStreams | undefined
  async function start() {
    if (child) await stopChild(child)
    signal.throwIfAborted()
    const env: NodeJS.ProcessEnv = {...process.env, SYNAPSE_HOME:profile, SYNAPSE_PORT:'0', SYNAPSE_DESKTOP:'1'}
    delete env.SYNAPSE_DIRECTORY_PICKER
    child = spawn(process.execPath, [serverPath], {cwd, env, windowsHide:true, stdio:'pipe'})
    child.stdin.on('error', () => {})
    child.stderr.resume()
    try { return await connect(child, signal) }
    catch (error) { throw error instanceof CheckError ? error : new CheckError('start') }
  }
  try {
    await mkdir(profile)
    await mkdir(vault, {recursive:true})
    await writeFile(join(project, 'marker.txt'), 'synapse-provider-check\n')
    const before = await snapshotTree(project)
    const request = await start()
    const detected = await request<Snapshot['providers']>('providers/refresh', {})
    if (!detected[input.provider]) throw new CheckError('provider')
    const {id} = await request<Project>('projects', {name:'Provider check', root:project, vault, description:'', remote:'', remotePath:''})
    const target = {projectId:id, provider:input.provider, model:input.model ?? ''}
    if (input.team) await checkTeam(request, target, signal)
    else await checkRecall(start, request, target, signal)
    if (await snapshotTree(project) !== before) throw new CheckError('writes')
    return {ok:true, provider:input.provider}
  } catch (error) {
    throw error instanceof CheckError ? error : new CheckError(signal.aborted ? 'stopped' : 'check')
  } finally {
    if (child) await stopChild(child)
    await rm(folder, {recursive:true, force:true, maxRetries:8, retryDelay:50})
  }
}

if (import.meta.main) {
  const controller = new AbortController()
  const cancel = () => controller.abort()
  process.once('SIGINT', cancel)
  process.once('SIGTERM', cancel)
  try {
    const options = parseArgs(process.argv.slice(2))
    await runCheck({...options, signal:controller.signal})
    console.log('PASS', options.provider, options.team ? 'team' : 'restart')
  } catch (error) {
    if (error instanceof UsageError) {
      console.error(error.message)
      process.exitCode = 2
    } else {
      console.error('FAIL', error instanceof CheckError ? error.step : 'check')
      process.exitCode = 1
    }
  }
}
