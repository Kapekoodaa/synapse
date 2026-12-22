import { spawn, type ChildProcess } from 'node:child_process'
import { accessSync, constants, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, isAbsolute, join } from 'node:path'
import { createInterface } from 'node:readline'
import type { Job, Provider, Project } from '../../../packages/shared/src/model'
import { isRemotePath, isSshHost } from '../../../packages/shared/src/model'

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

export function isNodeEntry(cli: string): boolean {
  return isAbsolute(cli) && /\.cjs$/i.test(cli)
}

function usable(path: string, mode = constants.X_OK): boolean {
  try {
    accessSync(path, mode)
    return statSync(path).isFile()
  } catch { return false }
}

function nativeCli(path: string, mode = constants.X_OK): string | undefined {
  if (process.platform === 'win32' && !/\.exe$/i.test(path)) {
    const exe = path + '.exe'
    return usable(exe, mode) ? exe : undefined
  }
  return usable(path, mode) ? path : undefined
}

function searchDir(entry: string): string | undefined {
  let dir = entry.trim()
  if (dir.length >= 2 && ((dir.startsWith('"') && dir.endsWith('"')) || (dir.startsWith("'") && dir.endsWith("'")))) {
    dir = dir.slice(1, -1).trim()
  }
  return dir && isAbsolute(dir) ? dir : undefined
}

export function resolveCli(cli: string): string | undefined {
  if (cli.includes('\0') || /\.(?:bat|cmd|ps1)$/i.test(cli)) return undefined
  if (isAbsolute(cli)) {
    if (isNodeEntry(cli)) return usable(cli, constants.R_OK) ? cli : undefined
    return nativeCli(cli)
  }
  if (!/^[A-Za-z0-9._+-]+$/.test(cli)) return undefined
  const extras = [join(homedir(), '.local/bin'), join(homedir(), '.opencode/bin'), join(homedir(), '.grok/bin')]
  for (const entry of [...(process.env.PATH ?? '').split(delimiter), ...extras]) {
    const dir = searchDir(entry)
    if (!dir) continue
    const found = nativeCli(join(dir, cli))
    if (found) return found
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

function cliStopped(child: ChildProcess): boolean {
  return child.exitCode !== null || child.signalCode !== null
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

function stopDirect(child: ChildProcess): void {
  try { child.kill() } catch { /* already exited */ }
  const timer = setTimeout(() => {
    try { child.kill() } catch { /* already exited */ }
  }, 2000)
  child.once('exit', () => clearTimeout(timer))
}

function stopCli(child: ChildProcess): void {
  if (process.platform === 'win32') stopDirect(child)
  else stopGroup(child)
}

function waitForCli(child: ChildProcess, ms: number): Promise<void> {
  if (cliStopped(child)) return Promise.resolve()
  return new Promise(resolve => {
    const timer = setTimeout(resolve, ms)
    const done = (): void => {
      clearTimeout(timer)
      resolve()
    }
    child.once('close', done)
    child.once('exit', done)
    child.once('error', done)
  })
}

async function ensureStopped(child: ChildProcess): Promise<void> {
  if (cliStopped(child)) return
  stopCli(child)
  await waitForCli(child, 5000)
  if (!cliStopped(child)) {
    try { child.kill() } catch { /* already exited */ }
    await waitForCli(child, 1000)
  }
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
    if (!isRemotePath(project.remotePath)) throw new Error('Remote path must be absolute')
    if (!isSshHost(remote)) throw new Error('Remote must be user@host')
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
  const child = spawn(file, args, {
    cwd: job.project.root,
    detached: process.platform !== 'win32',
    shell: false,
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'pipe'],
  })
  const stdin = child.stdin
  const stdout = child.stdout
  const stderr = child.stderr
  if (!stdin || !stdout || !stderr) {
    await ensureStopped(child)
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
      stopCli(child)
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
      stopCli(child)
      void waitForCli(child, 5000).then(() => finish(null))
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
  await ensureStopped(child)
  if (job.signal.aborted) {
    job.hooks.event('info', 'Stopped')
    return
  }
  if(protocolError)throw protocolError
  if (code === 0 && !state.session)throw new Error('No session ID was returned. Check provider sign-in and version.')
  if (state.text && state.session) job.hooks.message(state.text)
  if (remote && (code === 255 || code === null)) {
    const reason = err.trim() || 'The SSH connection ended unexpectedly.'
    const identified = Boolean(state.session || job.session.externalId)
    const next = identified
      ? 'Check the connection and remote task before sending another message. Nothing will be retried automatically.'
      : 'Check the connection and remote work before linking. Nothing will be retried automatically.'
    job.hooks.event('error', reason.slice(0, 8000) + '\n' + next)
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
