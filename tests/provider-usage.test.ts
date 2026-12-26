import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Hooks, Job, Project, Session, Usage } from '../packages/shared/src/model'
import {
  codexThreadUsage,
  emptyOpenCodeUsage,
  grokTurnUsage,
  openCodeTurnUsage,
} from '../apps/server/src/providerUsage'

type SpawnCall = { file: string; args: string[] }
type CliScript = { stdout?: string; stderr?: string; code: number | null }

const spawnState = vi.hoisted(() => ({
  calls: [] as SpawnCall[],
  cli: [] as CliScript[],
}))

const CODEX_STUB = `'use strict'
const {createInterface}=require('node:readline')
const send=o=>process.stdout.write(JSON.stringify(o)+'\\n')
createInterface({input:process.stdin}).on('line',line=>{
  const m=JSON.parse(line)
  if(m.method==='initialize')send({id:1})
  else if(m.method==='thread/start'||m.method==='thread/resume')send({id:2,result:{thread:{id:'thr-1'}}})
  else if(m.method==='turn/start'){
    send({id:3,result:{turn:{id:'turn-1'}}})
    send({method:'thread/tokenUsage/updated',params:{threadId:'thr-old',turnId:'turn-1',tokenUsage:{total:{inputTokens:99,outputTokens:99}}}})
    send({method:'thread/tokenUsage/updated',params:{threadId:'thr-1',turnId:'turn-old',tokenUsage:{total:{inputTokens:88,outputTokens:88}}}})
    send({method:'thread/tokenUsage/updated',params:{threadId:'thr-1',turnId:'turn-1',tokenUsage:{total:{inputTokens:'bad',outputTokens:2}}}})
    send({method:'thread/tokenUsage/updated',params:{threadId:'thr-1',turnId:'turn-1',tokenUsage:{total:{inputTokens:12,outputTokens:3},last:{inputTokens:4,outputTokens:1}}}})
    send({method:'thread/tokenUsage/updated',params:{threadId:'thr-1',turnId:'turn-1',tokenUsage:{total:{inputTokens:20,outputTokens:5},last:{inputTokens:8,outputTokens:2}}}})
    send({method:'item/completed',params:{item:{id:'a1',type:'agentMessage',text:'Hi there'}}})
    send({method:'turn/completed',params:{turn:{status:'completed'}}})
  }
})
`

vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>()
  const { EventEmitter } = await import('node:events')
  const { PassThrough } = await import('node:stream')
  type ChildProcess = import('node:child_process').ChildProcess

  function finishChild(child: ChildProcess, stdout: { writableEnded: boolean; end: () => void }, stderr: { writableEnded: boolean; end: () => void }, code: number | null, signal: NodeJS.Signals | null = null): void {
    if (child.exitCode !== null || child.signalCode !== null) return
    Object.assign(child, { exitCode: code, signalCode: signal })
    if (!stdout.writableEnded) stdout.end()
    if (!stderr.writableEnded) stderr.end()
    setImmediate(() => {
      child.emit('exit', code, signal)
      child.emit('close', code, signal)
    })
  }

  function fakeCli(script: CliScript): ChildProcess {
    const child = new EventEmitter() as ChildProcess
    const stdin = new PassThrough()
    const stdout = new PassThrough()
    const stderr = new PassThrough()
    Object.assign(child, {
      stdin, stdout, stderr, pid: 4242, exitCode: null, signalCode: null, killed: false, connected: false,
      kill: (signal?: NodeJS.Signals) => {
        Object.assign(child, { killed: true })
        finishChild(child, stdout, stderr, script.code, signal ?? 'SIGTERM')
        return true
      },
    })
    stdin.once('finish', () => {
      if (script.stderr) stderr.write(script.stderr)
      stderr.end()
      stdout.end(script.stdout ?? '')
      stdout.once('end', () => finishChild(child, stdout, stderr, script.code))
    })
    return child
  }

  return {
    ...actual,
    spawn: (file: string, args: readonly string[] = [], options?: object) => {
      if (args.includes('app-server')) return actual.spawn(file, [...args], options as never)
      spawnState.calls.push({ file, args: [...args] })
      const script = spawnState.cli.shift() ?? { code: 1, stderr: 'missing synthetic script' }
      return fakeCli(script)
    },
  }
})

const { runCli } = await import('../apps/server/src/cli')
const { runCodex } = await import('../apps/server/src/codex')

let dir = ''
let bin = ''
let empty = ''
let stub = ''
let previousPath = ''
let previousHome = ''
let previousProfile = ''

function project(over: Partial<Project> = {}): Project {
  return { id: 'p1', name: 'P', root: dir, vault: dir, description: '', remote: '', remotePath: '', ...over }
}

function session(over: Partial<Session> = {}): Session {
  return {
    id: 's1', projectId: 'p1', title: 'T', provider: 'grok', model: 'grok-4.7', externalId: '',
    status: 'running', context: [], updated: 0, writable: true, location: dir, ...over,
  }
}

function hooks() {
  const messages: string[] = []
  const events: { type: string; text: string }[] = []
  const ids: string[] = []
  const usages: Usage[] = []
  const h: Hooks = {
    message: text => { messages.push(text) },
    stream: () => undefined,
    event: (type, text) => { events.push({ type, text }) },
    identify: id => { ids.push(id) },
    permission: async () => false,
    usage: usage => { usages.push(usage) },
  }
  return { h, messages, events, ids, usages }
}

function job(over: Partial<Job> & Pick<Job, 'hooks'>): Job {
  return { session: session(), project: project(), prompt: 'hello', signal: new AbortController().signal, ...over }
}

function cliFile(name: string): string {
  return process.platform === 'win32' && !name.toLowerCase().endsWith('.exe') ? name + '.exe' : name
}

async function placeCli(name: string): Promise<void> {
  const path = join(bin, cliFile(name))
  await writeFile(path, 'synthetic-cli\n')
  await chmod(path, 0o755)
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'synapse-usage-'))
  bin = join(dir, 'bin')
  empty = join(dir, 'empty')
  stub = join(dir, 'codex-stub.cjs')
  await mkdir(bin)
  await mkdir(empty)
  await writeFile(stub, CODEX_STUB)
  await chmod(stub, 0o755)
  previousPath = process.env.PATH ?? ''
  previousHome = process.env.HOME ?? ''
  previousProfile = process.env.USERPROFILE ?? ''
  process.env.PATH = empty + delimiter + bin
  process.env.HOME = dir
  process.env.USERPROFILE = dir
  vi.stubEnv('SYNAPSE_CODEX', stub)
  spawnState.calls.length = 0
  spawnState.cli.length = 0
  await placeCli('grok')
  await placeCli('opencode')
})

afterEach(async () => {
  process.env.PATH = previousPath
  process.env.HOME = previousHome
  process.env.USERPROFILE = previousProfile
  vi.unstubAllEnvs()
  spawnState.calls.length = 0
  spawnState.cli.length = 0
  if (dir) await rm(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 50 })
  dir = ''
})

describe('provider usage parsers', () => {
  it('normalizes Grok turn usage from wire tokens and ignores reasoning and cost', () => {
    expect(grokTurnUsage({
      type: 'result',
      subtype: 'success',
      session_id: 'grok-1',
      usage: { inputTokens: 10, outputTokens: 4, cacheReadTokens: 3, cacheWriteTokens: 2, reasoningTokens: 9, costUsd: 1.25 },
    }, 'grok-1')).toEqual({ cachedInputTokens: 3, inputTokens: 15, outputTokens: 4, scope: 'turn' })
  })

  it('rejects invalid, unknown, and mismatched Grok usage', () => {
    const ok = { type: 'result', subtype: 'success', session_id: 'grok-1', usage: { inputTokens: 1, outputTokens: 1 } }
    expect(grokTurnUsage({ ...ok, subtype: 'error' }, 'grok-1')).toBeUndefined()
    expect(grokTurnUsage({ ...ok, session_id: 'grok-other' }, 'grok-1')).toBeUndefined()
    expect(grokTurnUsage({ ...ok, usage: { inputTokens: 1.5, outputTokens: 1 } }, 'grok-1')).toBeUndefined()
    expect(grokTurnUsage({ ...ok, usage: { inputTokens: -1, outputTokens: 1 } }, 'grok-1')).toBeUndefined()
    expect(grokTurnUsage({ ...ok, usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: '2' } }, 'grok-1')).toBeUndefined()
    expect(grokTurnUsage({ ...ok, usage: { inputTokens: Number.MAX_SAFE_INTEGER, outputTokens: 1, cacheReadTokens: 1 } }, 'grok-1')).toBeUndefined()
    expect(grokTurnUsage({ type: 'assistant', usage: { inputTokens: 1, outputTokens: 1 } }, 'grok-1')).toBeUndefined()
  })

  it('uses Codex total only for the current thread and turn', () => {
    const params = {
      threadId: 'thr-1',
      turnId: 'turn-1',
      tokenUsage: {
        total: { inputTokens: 40, outputTokens: 7 },
        last: { inputTokens: 8, outputTokens: 2 },
      },
    }
    expect(codexThreadUsage(params, 'thr-1', 'turn-1')).toEqual({ inputTokens: 40, outputTokens: 7, scope: 'thread' })
    expect(codexThreadUsage(params, 'thr-other', 'turn-1')).toBeUndefined()
    expect(codexThreadUsage(params, 'thr-1', 'turn-old')).toBeUndefined()
    expect(codexThreadUsage({ ...params, tokenUsage: { last: { inputTokens: 8, outputTokens: 2 } } }, 'thr-1', 'turn-1')).toBeUndefined()
    expect(codexThreadUsage({ ...params, tokenUsage: { total: { inputTokens: 1.2, outputTokens: 2 } } }, 'thr-1', 'turn-1')).toBeUndefined()
  })

  it('sums unique OpenCode steps and includes cost only when every step reports a positive cost', () => {
    const state = emptyOpenCodeUsage()
    const first = openCodeTurnUsage(state, {
      type: 'step_finish',
      sessionID: 'ses_1',
    }, {
      id: 'step-1',
      sessionID: 'ses_1',
      type: 'step-finish',
      tokens: { input: 5, output: 2, reasoning: 3, cache: { read: 4, write: 1 } },
      cost: 0.02,
    }, 'ses_1')
    expect(first).toEqual({ cachedInputTokens: 4, inputTokens: 10, outputTokens: 5, scope: 'turn', costUsd: 0.02 })
    expect(openCodeTurnUsage(state, { type: 'step_finish', sessionID: 'ses_1' }, {
      id: 'step-1', sessionID: 'ses_1', type: 'step-finish',
      tokens: { input: 50, output: 20, reasoning: 0, cache: { read: 0, write: 0 } }, cost: 9,
    }, 'ses_1')).toBeUndefined()
    const second = openCodeTurnUsage(state, { type: 'step_finish', sessionID: 'ses_1' }, {
      id: 'step-2', sessionID: 'ses_1', type: 'step-finish',
      tokens: { input: 1, output: 1, reasoning: 1, cache: { read: 0, write: 0 } },
    }, 'ses_1')
    expect(second).toEqual({ cachedInputTokens: 4, inputTokens: 11, outputTokens: 7, scope: 'turn' })
    expect(openCodeTurnUsage(state, { type: 'step_finish', sessionID: 'ses_other' }, {
      id: 'step-3', sessionID: 'ses_other', type: 'step-finish',
      tokens: { input: 1, output: 1 }, cost: 0.01,
    }, 'ses_1')).toBeUndefined()
    expect(openCodeTurnUsage(state, { type: 'step_finish', sessionID: 'ses_1' }, {
      id: 'step-4', sessionID: 'ses_1', type: 'step-finish',
      tokens: { input: -3, output: 1 }, cost: 0.01,
    }, 'ses_1')).toBeUndefined()
  })
})

describe('Grok usage reporting', () => {
  it('reports normalized turn usage from a successful result without changing argv', async () => {
    spawnState.cli.push({
      stdout: [
        JSON.stringify({ type: 'system', session_id: 'grok-fresh' }),
        JSON.stringify({
          type: 'result', subtype: 'success', session_id: 'grok-fresh', result: 'Hello',
          usage: { inputTokens: 11, outputTokens: 6, cacheReadTokens: 4, cacheWriteTokens: 1, reasoningTokens: 8 },
        }),
      ].join('\n') + '\n',
      code: 0,
    })
    const { h, usages, messages } = hooks()
    await runCli(job({ hooks: h }))
    expect(spawnState.calls[0]?.args).toEqual([
      '--model', 'grok-4.7', '--reasoning-effort', 'xhigh', '--output-format', 'stream-json',
      '--no-subagents', '--no-memory', '--permission-mode', 'default', '-p',
    ])
    expect(usages).toEqual([{ cachedInputTokens: 4, inputTokens: 16, outputTokens: 6, scope: 'turn' }])
    expect(messages).toEqual(['Hello'])
  })

  it('ignores invalid Grok usage and still completes the turn', async () => {
    spawnState.cli.push({
      stdout: [
        JSON.stringify({ type: 'system', session_id: 'grok-fresh' }),
        JSON.stringify({
          type: 'result', subtype: 'success', session_id: 'grok-fresh', result: 'Hello',
          usage: { inputTokens: '11', outputTokens: 6 },
        }),
      ].join('\n') + '\n',
      code: 0,
    })
    const { h, usages, messages } = hooks()
    await runCli(job({ hooks: h }))
    expect(usages).toEqual([])
    expect(messages).toEqual(['Hello'])
  })

  it('does not report Grok usage for a mismatched session', async () => {
    spawnState.cli.push({
      stdout: JSON.stringify({
        type: 'result', subtype: 'success', session_id: 'grok-other', result: 'Hello',
        usage: { inputTokens: 3, outputTokens: 1 },
      }) + '\n',
      code: 0,
    })
    const { h, usages, events } = hooks()
    await runCli(job({ hooks: h, session: session({ externalId: 'grok-keep' }) }))
    expect(usages).toEqual([])
    expect(events.some(event => event.type === 'error' && event.text === 'The provider returned an unexpected session ID.')).toBe(true)
  })
})

describe('OpenCode usage reporting', () => {
  it('sums unique current-run steps and logs tool names only', async () => {
    spawnState.cli.push({
      stdout: [
        JSON.stringify({ sessionID: 'ses_local1', type: 'text', part: { id: 'p1', type: 'text', text: 'Hi' } }),
        JSON.stringify({
          sessionID: 'ses_local1', type: 'tool_use',
          part: { id: 't1', type: 'tool_use', tool: 'read', text: 'SECRET_TOOL_PAYLOAD cat .env' },
        }),
        JSON.stringify({
          sessionID: 'ses_local1', type: 'step_finish',
          part: {
            id: 'step-1', sessionID: 'ses_local1', type: 'step-finish',
            tokens: { input: 5, output: 2, reasoning: 3, cache: { read: 4, write: 1 } }, cost: 0.01,
          },
        }),
        JSON.stringify({
          sessionID: 'ses_local1', type: 'step_finish',
          part: {
            id: 'step-1', sessionID: 'ses_local1', type: 'step-finish',
            tokens: { input: 50, output: 20, reasoning: 9, cache: { read: 0, write: 0 } }, cost: 1,
          },
        }),
        JSON.stringify({
          sessionID: 'ses_local1', type: 'step_finish',
          part: {
            id: 'step-2', sessionID: 'ses_local1', type: 'step-finish',
            tokens: { input: 2, output: 1, reasoning: 0, cache: { read: 1, write: 0 } }, cost: 0.03,
          },
        }),
      ].join('\n') + '\n',
      code: 0,
    })
    const { h, usages, events, messages } = hooks()
    await runCli(job({ hooks: h, session: session({ provider: 'opencode', model: '', writable: true }) }))
    expect(spawnState.calls[0]?.args).toEqual(['run', '--format', 'json', '--agent', 'build'])
    expect(usages).toEqual([
      { cachedInputTokens: 4, inputTokens: 10, outputTokens: 5, scope: 'turn', costUsd: 0.01 },
      { cachedInputTokens: 5, inputTokens: 13, outputTokens: 6, scope: 'turn', costUsd: 0.04 },
    ])
    expect(events).toContainEqual({ type: 'tool', text: 'read' })
    expect(events.some(event => event.text.includes('SECRET_TOOL_PAYLOAD'))).toBe(false)
    expect(messages).toEqual(['Hi'])
  })

  it('omits OpenCode cost when any step lacks a strictly positive reported cost', async () => {
    spawnState.cli.push({
      stdout: [
        JSON.stringify({ sessionID: 'ses_local1', type: 'text', part: { id: 'p1', type: 'text', text: 'Hi' } }),
        JSON.stringify({
          sessionID: 'ses_local1', type: 'step_finish',
          part: { id: 'step-1', sessionID: 'ses_local1', type: 'step-finish', tokens: { input: 2, output: 1 }, cost: 0 },
        }),
      ].join('\n') + '\n',
      code: 0,
    })
    const { h, usages } = hooks()
    await runCli(job({ hooks: h, session: session({ provider: 'opencode', model: '' }) }))
    expect(usages).toEqual([{ inputTokens: 2, outputTokens: 1, scope: 'turn' }])
  })

  it('ignores OpenCode usage for the wrong session and invalid tokens', async () => {
    spawnState.cli.push({
      stdout: [
        JSON.stringify({ sessionID: 'ses_keep', type: 'text', part: { id: 'p1', type: 'text', text: 'Hi' } }),
        JSON.stringify({
          sessionID: 'ses_keep', type: 'step_finish',
          part: { id: 'step-x', sessionID: 'ses_other', type: 'step-finish', tokens: { input: 9, output: 9 }, cost: 0.5 },
        }),
        JSON.stringify({
          sessionID: 'ses_keep', type: 'step_finish',
          part: { id: 'step-y', sessionID: 'ses_keep', type: 'step-finish', tokens: { input: 1.5, output: 1 }, cost: 0.5 },
        }),
      ].join('\n') + '\n',
      code: 0,
    })
    const { h, usages, messages } = hooks()
    await runCli(job({ hooks: h, session: session({ provider: 'opencode', model: '', externalId: 'ses_keep' }) }))
    expect(usages).toEqual([])
    expect(messages).toEqual(['Hi'])
  })
})

describe('Codex usage reporting', () => {
  it('reports matching thread totals and ignores last, replay, and the wrong thread', async () => {
    const { h, usages, messages } = hooks()
    await runCodex(job({ hooks: h, session: session({ provider: 'codex', model: 'm' }) }))
    expect(usages).toEqual([
      { inputTokens: 12, outputTokens: 3, scope: 'thread' },
      { inputTokens: 20, outputTokens: 5, scope: 'thread' },
    ])
    expect(messages).toEqual(['Hi there'])
  }, 10000)

  it('completes a Codex turn when the usage hook is absent', async () => {
    const { h, messages } = hooks()
    delete h.usage
    await runCodex(job({ hooks: h, session: session({ provider: 'codex', model: 'm' }) }))
    expect(messages).toEqual(['Hi there'])
  }, 10000)
})
