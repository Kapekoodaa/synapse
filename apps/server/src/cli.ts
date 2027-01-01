import { createHash } from 'node:crypto'
import { routedModel } from './roleRouting'
import { grokToolLabel } from './grokTool'
import { spawn } from 'node:child_process'
import { stopProviderProcess } from './providerProcess'
import { accessSync, constants, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, isAbsolute, join } from 'node:path'
import { createInterface } from 'node:readline'
import type { Job, Provider, Project } from '../../../packages/shared/src/model'
import { isRemotePath, isSshHost } from '../../../packages/shared/src/model'
import { emptyOpenCodeUsage, grokTurnUsage, openCodeTurnUsage, type OpenCodeUsageState } from './providerUsage'

type State = { lookups?: string[]; tools?: number; completed?: boolean; progress?: string; afterTool?: boolean; text: string; seen: boolean; ids: Map<string, string>; session: string; openUsage: OpenCodeUsageState }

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
      if (partType !== 'text' || !str(part.text)) continue
      // The CLI's result concatenates every public message. Only the final
      // response after tool use is the report or review verdict.
      if (state.afterTool && state.text) {
        state.progress = (state.progress ?? '') + state.text
        job.hooks.event('info', state.text)
        state.text = ''
      }
      state.afterTool = false
      takeText(job, state, str(part.text))
    }
    return
  }
  if (type === 'tool_call') {
    state.afterTool = true
    if (obj.subtype === 'completed') return
    const label = grokToolLabel(obj)
    if (managedGrok(job)) {
      if (label === 'shell') throw new Error('Shell unavailable to this Grok assignment. Use isolated checks in Synapse.')
      state.tools = (state.tools ?? 0) + 1
      // Bound repeated lookups even when two searches alternate. Do not retain arguments or provider call IDs.
      const call = rec(obj.tool_call) ? obj.tool_call : undefined
      // Grok's stream-json nests the request in readToolCall.args (likewise
      // grep/glob). Some earlier versions expose flat or function-style calls.
      const nested = call?.[label + 'ToolCall']
      const args = (rec(nested) ? nested.args : undefined) ?? obj.arguments ?? obj.input ??
        call?.args ?? (rec(call?.function) ? call.function.arguments : undefined)
      const lookup = ['grep','glob','read'].includes(label) && args != null
        ? createHash('sha256').update(JSON.stringify([label,args])).digest('hex') : undefined
      const recent = state.lookups ??= []
      if (lookup) {
        recent.push(lookup)
        if (recent.length > 10) recent.shift()
      } else recent.length = 0
      const looping = lookup && recent.filter(key => key === lookup).length >= 5
      if (state.tools > 2 * grokTurns(job) || looping) {
        if (job.session.planningRoadmap) {
          throw new Error('Grok reached the planning tool limit before returning a draft.')
        }
        job.hooks.stalled?.()
        if (looping) throw new Error('Grok tool limit reached after repeated lookups. Narrow the assignment before resuming.')
        throw new Error('Grok tool limit reached. Inspect the worktree and narrow the assignment before resuming.')
      }
    }
    job.hooks.event('tool', label)
    return
  }
  if (type === 'result') {
    const result = str(obj.result)
    identify(job,state,str(obj.session_id))
    const usage = grokTurnUsage(obj, state.session)
    if (usage) job.hooks.usage?.(usage)
    if (obj.is_error === true || (obj.subtype && obj.subtype !== 'success')) {
      job.hooks.event('error', 'Grok did not finish successfully. Check the provider session.')
      return
    }
    state.completed = true
    if (state.afterTool || !state.seen) {
      // Some CLI versions put the last answer only in result. Strip the
      // exact public transcript prefix, never replay a pre-tool status.
      const prefix = (state.progress ?? '') + state.text
      if (state.text) job.hooks.event('info', state.text)
      state.text = ''
      if (result.startsWith(prefix)) takeText(job, state, result.slice(prefix.length))
      state.afterTool = false
    }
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
  if (type === 'step_finish' || partType === 'step-finish') {
    const usage = openCodeTurnUsage(state.openUsage, obj, part, state.session)
    if (usage) job.hooks.usage?.(usage)
    return
  }
  if (partType === 'text' || type === 'text') takeText(job, state, str(part.text), str(part.id))
  else if (partType === 'tool_use' || type === 'tool_use') job.hooks.event('tool', str(part.tool) || str(part.name) || 'tool')
}

function managedGrok(job: Job) {
  return job.session.planningRoadmap || job.session.team?.workflow === 'milestone'
}

// Grok can report an entire tool loop only at exit. Limit the loop itself
// and shorten it near exhaustion. This is a dispatch heuristic, not billing.
function grokCoordinator(job: Job) {
  if (job.session.planningRoadmap) return true
  const team=job.session.team
  return team?.workflow==='milestone' && team.index===0 &&
    (team.phase==='planning' || team.phase==='synthesizing')
}

function grokTurns(job: Job) {
  const max = grokCoordinator(job) ? 4 : grokChecklist(job) ? 5 : namedCreation(job) ? 10 : job.session.writable ? 24 : 16
  return job.remainingTokens === undefined ? max : Math.max(1, Math.min(max, Math.floor(job.remainingTokens / 16000)))
}

function grokChecklist(job: Job) {
  const team=job.session.team
  return team?.workflow==='milestone' && team.role==='Verifier' && !job.session.writable
}

function targetedRead(job: Job) {
  return grokCoordinator(job) || grokChecklist(job) || (job.direct && !job.session.writable)
}

function namedCreation(job: Job) {
  return job.direct && job.namedCreation && job.session.writable && !job.session.externalId &&
    !job.session.team?.restartUsage?.length
}

function grokTools(job: Job) {
  if (targetedRead(job)) return 'Read'
  if (namedCreation(job)) return 'Read,Edit,Write'
  return job.session.writable ? 'Read,Glob,Grep,Edit,Write' : 'Read,Glob,Grep'
}

function focusedAssignment(job: Job): string {
  if (grokCoordinator(job)) return 'Summarize only the supplied results. Do not call tools.'
  if (grokChecklist(job)) return 'This is a contract-only checklist, not code review. No tools needed. Return up to eight concise input and expected outcome pairs from the requirements, including boundary and failure cases. Keep optional suggestions separate. Do not prescribe implementation details or add requirements. The separate reviewer will verify implementation details. Do not claim tests ran.'
  if (!job.session.writable) return [
    'Independently check the full supplied patch against each requirement and the verification evidence. Trace edge cases and test coverage. Report concrete defects. Treat checklist suggestions as probes against the user contract, never as new requirements.',
    'Your checkout predates this patch. Never look for proposed files in it. For unresolved risks, batch reads of existing dependencies by exact path. Aim for one batch of up to three reads. Never repeat a read or probe guessed paths.',
    'If essential evidence remains missing, return UNVERIFIED with the specific gap. Never lower the review standard to save calls.',
  ].join(' ')
  if (job.session.team?.repairs) return 'Fix the substantiated defects in the existing patch. Reuse earlier context, batch targeted reads of changed files and update affected tests. Do not restart discovery. Check the revised behavior against each finding.'
  if (namedCreation(job)) return [
    'Treat explicit new targets as absent. Do not search for them. If a type is unavailable use the smallest structural input type that satisfies the stated contract. After at most three targeted reads, write your assigned files. Do not probe variations of a missing path.',
    'Before writing, validate your approach against the contract and applicable verifier cases. Account for missing or partial inputs and common variants where required. Use the explicit file paths and contract below. The checkout is isolated. Do not inventory the repo or look up examples, configs or sibling tests.',
    job.session.team?.role === 'Test Builder'
      ? 'The implementation is being written in a separate checkout and cannot be inspected. Write the test file directly against the contract. Use typed fixtures and assert behavior, including negative cases.'
      : 'Write your assigned files directly. Batch independent writes. Only read an exact dependency if its interface is needed, or a target before modifying existing content.',
    'Respect repository instructions. A successful write is confirmation. Do not read it back. Check the contract against the content you sent and report any gaps.',
  ].join(' ')
  return 'Work directly on the named targets. For a new file with a complete contract, write it immediately. Only inspect the exact types or adjacent code you need. Batch independent reads. Do not search for examples, read back a successful edit, or repeat repository discovery. Check the requested edge cases against the change, then finish.'
}

const roadmapRules = [
  'Draft a roadmap from the supplied goal only. Do not call tools or inspect the repository.',
  'Workers will locate and verify the relevant files. Do not invent file paths or claim any checks ran.',
  'Return the requested JSON array immediately, with no prose or Markdown.',
].join(' ')

function grokPrompt(job: Job) {
  if (job.session.planningRoadmap) return roadmapRules + '\n' + job.prompt
  const tools = grokTools(job).split(',').join(', ')
  return [
    grokCoordinator(job)
      ? 'Coordinate from the supplied brief and reports only. Return the requested format immediately without tool calls. Workers own repository inspection. Do not search or explore the repository.'
      : 'Execution constraints for this assignment: only ' + tools + ' are available.',
    'No shell, command runner, package installation, browser or delegation is available. Never attempt them or search for alternatives.',
    'Synapse runs configured checks separately. If asked to run tests, write requested test files only when authorized, then report what remains unverified. Never claim a test passed without supplied results.',
    // Direct roles already receive fixed guidance via --rules. Keep it
    // inline for --verbatim, which can bypass provider prompt assembly.
    job.direct ? (namedCreation(job) || grokChecklist(job) ? focusedAssignment(job) : '') : grokChecklist(job)
      ? 'Return an independent acceptance checklist based on the task. You do not have the patch yet. Do not explore the repository. If essential, read at most two explicitly named files. Distinguish proposed tests from executed checks.'
      : job.session.writable
        ? 'Start with files explicitly named in the assignment. Use targeted lookups, no broad scans. Make the first edit within eight lookups. Do not reread unchanged files. Leave verification to Synapse.'
        : job.session.team?.role === 'Reviewer' ? focusedAssignment(job) : 'Use the supplied evidence first. Limit additional inspection to directly relevant files. Avoid broad repository searches.',
    'Every tool call counts, including parallel lookups. Stop well before ' + (2*grokTurns(job)) + ' calls.',
    'Finish with the requested output format within ' + grokTurns(job) + ' turns.',
    job.prompt,
  ].join('\n')
}

function grokArgs(job: Job): string[] {
  const milestone = managedGrok(job)
  const mode = job.session.writable ? 'default' : milestone ? 'dontAsk' : 'plan'
  if (!routedModel.safeParse(job.session.model).success) throw new Error('Invalid Grok model ID.')
  const args = ['--model', job.session.model || 'grok-4.7', '--reasoning-effort', 'xhigh', '--output-format', 'stream-json', '--no-subagents', '--no-memory', '--permission-mode', mode]
  if (milestone) {
    // Plan mode may end at a plan approval in a noninteractive session.
    // Use an explicit read-only tool set for non-writers instead.
    args.push('--max-turns', String(grokTurns(job)), '--no-plan', '--tools', grokTools(job))
    if (job.session.planningRoadmap) {
      args.push('--rules', roadmapRules, '--verbatim')
    } else if (job.direct) {
      // Only fixed role guidance belongs on the command line. The user's
      // request, attached notes and review evidence stay on stdin.
      args.push('--rules', focusedAssignment(job))
      if (namedCreation(job) || grokChecklist(job)) args.push('--verbatim')
    }
  }
  // Headless Grok can't prompt for an edit. Only grant file edits relative to
  // a verified, opted-in worker checkout. Never auto-approve shell commands.
  if (job.session.writable && job.session.team?.base && job.session.team.index > 0) {
    args.push('--allow', 'Edit(./**)', '--allow', 'Write(./**)')
  }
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
  job.signal.throwIfAborted()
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
    await stopProviderProcess(child)
    throw new Error('Failed to open CLI pipes')
  }
  const state: State = { text: '', seen: false, ids: new Map(), session: '', openUsage: emptyOpenCodeUsage() }
  let err = ''
  stderr.on('data', (chunk: Buffer | string) => {
    if (err.length < 8000) err += String(chunk).slice(0, 8000 - err.length)
  })
  const rl = createInterface({ input: stdout, crlfDelay: Infinity })
  let protocolError: Error|undefined
  let stopping: Promise<void> | undefined
  const code = await new Promise<number | null>((resolve) => {
    const finish = (exit: number | null): void => {
      job.signal.removeEventListener('abort', stop)
      resolve(exit)
    }
    const stop = (): void => {
      stopping ??= stopProviderProcess(child)
      void stopping.then(() => finish(null))
    }
    rl.on('line', (line) => {
      if (protocolError || job.signal.aborted) return
      const trimmed = line.trim()
      if (!trimmed) return
      try {
        const parsed: unknown = JSON.parse(trimmed)
        if (!rec(parsed)) return
        if (provider === 'grok') grokLine(job, state, parsed)
        else openLine(job, state, parsed)
      } catch (error) {
        if (error instanceof SyntaxError) return
        protocolError = error instanceof Error ? error : new Error('Provider response failed')
        stop()
      }
    })
    child.once('error', stop)
    child.once('close', finish)
    job.signal.addEventListener('abort', stop, {once: true})
    stdin.on('error', () => undefined)
    if (job.signal.aborted) stop()
    else stdin.end(provider === 'grok' && managedGrok(job) ? grokPrompt(job) : job.prompt)
  })
  rl.close()
  // The provider may close before its tools. Do not release the session early.
  await stopping
  if (job.signal.aborted) {
    job.hooks.event('info', 'Stopped')
    return
  }
  if(protocolError)throw protocolError
  if (code === 0 && !state.session)throw new Error('No session ID was returned. Check provider sign-in and version.')
  if (state.text && state.session) {
    if (provider === 'grok' && (state.afterTool || (!state.completed && managedGrok(job)))) {
      job.hooks.event('info', state.text)
    }
    else job.hooks.message(state.text)
  }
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
