import { spawn, type ChildProcess } from 'node:child_process'
import { accessSync, constants } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, isAbsolute, join } from 'node:path'
import { createInterface } from 'node:readline'
import type { Job, Provider, Project } from '../../../packages/shared/src/model'

type State = { text: string; seen: boolean; ids: Map<string, string>; session: string }

function rec(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function str(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function quote(value: string): string {
  return `'${value.replaceAll("'", `'\\''`)}'`
}

export function resolveCli(cli: string): string | undefined {
  if (isAbsolute(cli)) {
    try { accessSync(cli,constants.X_OK);return cli } catch { return undefined }
  }
  if (!/^[A-Za-z0-9._+-]+$/.test(cli)) return undefined
  const dirs = [...(process.env.PATH ?? '').split(delimiter), join(homedir(), '.local/bin'), join(homedir(), '.opencode/bin')]
  for (const dir of dirs) {
    if (!dir) continue
    const path = join(dir, cli)
    try {
      accessSync(path, constants.X_OK)
      return path
    } catch {
      continue
    }
  }
  return undefined
}

export function available(cli: string): boolean {
  return resolveCli(cli) !== undefined
}

function identify(job: Job, state: State, id: string): void {
  if (!id || id === state.session) return
  if ((job.session.externalId && id!==job.session.externalId) || state.session) throw new Error('The provider returned an unexpected session ID.')
  state.session = id
  job.hooks.identify(id)
}

function takeText(job: Job, state: State, text: string, id = ''): void {
  if (!text) return
  let chunk = text
  if (id) {
    const prev = state.ids.get(id) ?? ''
    chunk = text.startsWith(prev) ? text.slice(prev.length) : text
    state.ids.set(id, text)
  }
  if (!chunk) return
  state.seen = true
  state.text += chunk
  job.hooks.stream(state.text)
}

function grokLine(job: Job, state: State, obj: Record<string, unknown>): void {
  const type = str(obj.type)
  if (type === 'thinking' || type === 'reasoning') return
  if (type === 'system') {
    identify(job, state, str(obj.session_id))
    return
  }
  if (job.session.externalId && !state.session && type==='assistant')return
  if (type === 'assistant' && rec(obj.message) && Array.isArray(obj.message.content)) {
    for (const part of obj.message.content) {
      if (!rec(part)) continue
      const partType = str(part.type)
      if (partType === 'thinking' || partType === 'reasoning' || partType === 'thought') continue
      if (partType === 'text') takeText(job, state, str(part.text))
    }
    return
  }
  if (type === 'tool_call') {
    job.hooks.event('tool', str(obj.name) || str(obj.tool_name) || 'tool')
    return
  }
  if (type === 'result') {
    const result = str(obj.result)
    identify(job,state,str(obj.session_id))
    if (obj.is_error === true) job.hooks.event('error', result || 'Grok reported an error')
    else if (result && !state.seen) takeText(job, state, result)
    return
  }
  if (type === 'error') job.hooks.event('error', str(obj.message) || str(obj.error) || 'Grok error')
}

function openLine(job: Job, state: State, obj: Record<string, unknown>): void {
  const props = rec(obj.properties) ? obj.properties : undefined
  identify(job, state, str(obj.sessionID) || (props ? str(props.sessionID) || (rec(props.info) ? str(props.info.id) : '') : ''))
  const type = str(obj.type)
  if (type === 'error' || obj.error) {
    const detail = str(obj.error) || str(obj.message) || (props ? str(props.message) : '')
    job.hooks.event('error', detail || 'OpenCode error')
    return
  }
  if (job.session.externalId && !state.session) return
  const part = rec(obj.part) ? obj.part : props && rec(props.part) ? props.part : undefined
  if (!part) return
  const partType = str(part.type)
  if (partType === 'reasoning' || partType === 'thinking') return
  if (partType === 'text' || type === 'text') takeText(job, state, str(part.text), str(part.id))
  else if (partType === 'tool_use' || type === 'tool_use') job.hooks.event('tool', str(part.text) || str(part.tool) || 'tool')
}

function stopGroup(child: ChildProcess): void {
  const pid = child.pid
  const kill = (sig: NodeJS.Signals): void => {
    try {
      if (pid) process.kill(-pid, sig)
      else child.kill(sig)
    } catch {
      try { child.kill(sig) } catch { /* already exited */ }
    }
  }
  kill('SIGTERM')
  const timer = setTimeout(() => kill('SIGKILL'), 2000)
  child.once('exit', () => clearTimeout(timer))
}

function grokArgs(job: Job): string[] {
  const args = ['--model', 'grok-4.7', '--reasoning-effort', 'xhigh', '--output-format', 'stream-json', '--no-subagents', '--no-memory', '--permission-mode', job.session.writable ? 'default' : 'plan']
  if (job.session.externalId) args.push('--resume', job.session.externalId)
  args.push('-p')
  return args
}

function openArgs(job: Job): string[] {
  const args = ['run', '--format', 'json']
  if (job.session.model) args.push('--model', job.session.model)
  args.push('--agent', job.session.writable ? 'build' : 'plan')
  if (job.session.externalId) args.push('--session', job.session.externalId)
  return args
}

export function openCodeCommand(project: Project, options: string[]): {file: string; args: string[]} {
  const remote = project.remote.trim()
  if (remote) {
    if (!isAbsolute(project.remotePath) || project.remotePath.includes('\0')) throw new Error('Remote path must be absolute')
    if (!/^[A-Za-z0-9._-]+@[A-Za-z0-9._:-]+$/.test(remote)) throw new Error('Remote must be user@host')
    const ssh = resolveCli('ssh')
    if (!ssh) throw new Error('ssh is not available')
    const inner = ['opencode', ...options].map(quote).join(' ')
    const args = ['-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes', '-o', 'ConnectTimeout=10', '-o', 'ConnectionAttempts=1', '-o', 'ServerAliveInterval=15', '-o', 'ServerAliveCountMax=3', '--', remote, `export PATH="$HOME/.opencode/bin:$PATH"; cd ${quote(project.remotePath)} && ${inner}`]
    return { file: ssh, args }
  }
  const file = resolveCli('opencode')
  if (!file) throw new Error('OpenCode is not available')
  return { file, args: options }
}

async function launch(job: Job, provider: Provider): Promise<void | 'disconnected'> {
  const remote = job.project.remote.trim()
  if (provider === 'grok' && remote) throw new Error('Remote Grok is not supported')
  const {file, args} = provider === 'opencode'
    ? openCodeCommand(job.project, openArgs(job))
    : {file: resolveCli('grok'), args: grokArgs(job)}
  if (!file) throw new Error('Grok Build is not available')
  const child = spawn(file, args, { cwd: job.project.root, detached: true, shell: false, stdio: ['pipe', 'pipe', 'pipe'] })
  const stdin = child.stdin
  const stdout = child.stdout
  const stderr = child.stderr
  if (!stdin || !stdout || !stderr) {
    stopGroup(child)
    throw new Error('Failed to open CLI pipes')
  }
  const state: State = { text: '', seen: false, ids: new Map(), session: '' }
  let err = ''
  stderr.on('data', (chunk: Buffer | string) => {
    if (err.length < 8000) err += String(chunk).slice(0, 8000 - err.length)
  })
  const rl = createInterface({ input: stdout, crlfDelay: Infinity })
  let protocolError: Error|undefined
  rl.on('line', (line) => {
    if(protocolError || job.signal.aborted)return
    const trimmed = line.trim()
    if (!trimmed) return
    try {
      const parsed: unknown = JSON.parse(trimmed)
      if (!rec(parsed)) return
      if (provider === 'grok') grokLine(job, state, parsed)
      else openLine(job, state, parsed)
    } catch(error) {
      if(error instanceof SyntaxError) return
      protocolError=error instanceof Error?error:new Error('Provider response failed')
      stopGroup(child)
    }
  })
  const code = await new Promise<number | null>((resolve) => {
    let settled = false
    const finish = (exit: number | null): void => {
      if (settled) return
      settled = true
      resolve(exit)
    }
    const onAbort = (): void => {
      stopGroup(child)
      setTimeout(() => finish(null), 5000)
    }
    job.signal.addEventListener('abort', onAbort, { once: true })
    if (job.signal.aborted) onAbort()
    child.once('error', () => finish(null))
    child.once('close', (exit) => {
      job.signal.removeEventListener('abort', onAbort)
      finish(exit)
    })
    stdin.on('error', () => undefined)
    stdin.end(job.prompt)
  })
  rl.close()
  if (child.exitCode === null && child.signalCode === null) stopGroup(child)
  if (job.signal.aborted) {
    job.hooks.event('info', 'Stopped')
    return
  }
  if(protocolError)throw protocolError
  if (code === 0 && !state.session)throw new Error('No session ID was returned. Check provider sign-in and version.')
  if (state.text && state.session) job.hooks.message(state.text)
  if (remote && (code === 255 || code === null)) {
    const reason = err.trim() || 'The SSH connection ended unexpectedly.'
    job.hooks.event('error', reason.slice(0, 8000) + '\nCheck the connection and remote task before sending another message. Nothing will be retried automatically.')
    return 'disconnected'
  }
  if (code !== 0) job.hooks.event('error', (err.trim() || `CLI exited with code ${String(code)}`).slice(0, 8000))
}

export async function runCli(job: Job): Promise<void | 'disconnected'> {
  try {
    if (job.session.provider === 'codex') {
      job.hooks.event('error', 'Codex is not supported by this runner')
      return
    }
    return await launch(job, job.session.provider)
  } catch (error) {
    job.hooks.event('error', error instanceof Error ? error.message : 'CLI runner failed')
  }
}
