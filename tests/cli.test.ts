import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Hooks, Job, Project, Session } from '../packages/shared/src/model'

type SpawnCall = { file: string; args: string[]; cwd: string; detached: boolean; shell: boolean; windowsHide: boolean }
type Script = { stdout?: string; stderr?: string; code: number | null; hang?: boolean }
type FakeChild = { prompt?:string; pid?: number; exitCode: number | null; signalCode: NodeJS.Signals | null; killed: boolean; killCalls: number }

const spawnState = vi.hoisted(() => ({
  calls: [] as SpawnCall[],
  stopTree: vi.fn(),
  scripts: [] as Script[],
  children: [] as FakeChild[],
  pid: undefined as number | undefined,
}))

vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>()
  const { EventEmitter } = await import('node:events')
  const { PassThrough } = await import('node:stream')
  type ChildProcess = import('node:child_process').ChildProcess

  function fakeChild(script: Script): ChildProcess {
    const child = new EventEmitter() as ChildProcess
    const stdin = new PassThrough()
    const stdout = new PassThrough()
    const stderr = new PassThrough()
    let closed = false
    const finish = (code: number | null, signal: NodeJS.Signals | null = null): void => {
      if (closed) return
      closed = true
      Object.assign(child, {exitCode: code, signalCode: signal})
      if (!stdout.writableEnded) stdout.end()
      if (!stderr.writableEnded) stderr.end()
      setImmediate(() => {
        child.emit('exit', code, signal)
        child.emit('close', code, signal)
      })
    }
    Object.assign(child, {
      stdin,
      stdout,
      stderr,
      pid: spawnState.pid,
      exitCode: null,
      signalCode: null,
      killed: false,
      connected: false,
      killCalls: 0,
      kill: (signal?: NodeJS.Signals) => {
        Object.assign(child, {killed: true, killCalls: (child as unknown as FakeChild).killCalls + 1})
        finish(script.hang ? null : script.code, signal ?? 'SIGTERM')
        return true
      },
    })
    spawnState.children.push(child as unknown as FakeChild)
    stdin.on('data', data => {
      const fixture=child as unknown as FakeChild
      fixture.prompt=(fixture.prompt??'')+data.toString()
    })
    stdin.once('finish', () => {
      if (script.hang) return
      if (script.stderr) stderr.write(script.stderr)
      stderr.end()
      stdout.end(script.stdout ?? '')
      stdout.once('end', () => finish(script.code))
    })
    return child
  }

  return {
    ...actual,
    // A fake PID must never reach the operating system.
    execFile: (file: string, args: string[], options: object, callback: () => void) => {
      spawnState.stopTree(file, args, options)
      const child = spawnState.children[0] as (FakeChild & {kill: () => boolean}) | undefined
      child?.kill()
      setImmediate(callback)
    },
    spawn: (file: string, args: readonly string[] = [], options: { cwd?: string; detached?: boolean; shell?: boolean; windowsHide?: boolean } = {}) => {
      spawnState.calls.push({
        file,
        args: [...args],
        cwd: options.cwd ?? '',
        detached: options.detached === true,
        shell: options.shell === true,
        windowsHide: options.windowsHide === true,
      })
      const script = spawnState.scripts.shift() ?? { code: 1, stderr: 'missing synthetic script' }
      return fakeChild(script)
    },
  }
})

const { available, openCodeCommand, resolveCli, runCli } = await import('../apps/server/src/cli')

let dir = ''
let bin = ''
let empty = ''
let previousPath = ''
let previousHome = ''
let previousProfile = ''

const grokFresh = (writable: boolean): string[] => [
  '--model', 'grok-4.7', '--reasoning-effort', 'xhigh', '--output-format', 'stream-json',
  '--no-subagents', '--no-memory', '--permission-mode', writable ? 'default' : 'plan', '-p',
]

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
  const h: Hooks = {
    message: text => { messages.push(text) },
    stream: () => undefined,
    event: (type, text) => { events.push({ type, text }) },
    identify: id => { ids.push(id) },
    permission: async () => false,
  }
  return { h, messages, events, ids }
}

function job(over: Partial<Job> & Pick<Job, 'hooks'>): Job {
  return { session: session(), project: project(), prompt: 'hello', signal: new AbortController().signal, ...over }
}

function cliFile(name: string): string {
  return process.platform === 'win32' && !name.toLowerCase().endsWith('.exe') ? name + '.exe' : name
}

async function placeCli(name: string, directory = bin): Promise<string> {
  const path = join(directory, cliFile(name))
  await writeFile(path, 'synthetic-cli\n')
  await chmod(path, 0o755)
  return path
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'synapse-cli-'))
  bin = join(dir, 'bin')
  empty = join(dir, 'empty')
  await mkdir(bin)
  await mkdir(empty)
  previousPath = process.env.PATH ?? ''
  previousHome = process.env.HOME ?? ''
  previousProfile = process.env.USERPROFILE ?? ''
  process.env.PATH = empty + delimiter + bin
  process.env.HOME = dir
  process.env.USERPROFILE = dir
  spawnState.calls.length = 0
  spawnState.stopTree.mockClear()
  spawnState.scripts.length = 0
  spawnState.children.length = 0
  spawnState.pid = undefined
  await placeCli('grok')
  await placeCli('ssh')
  await placeCli('opencode')
})

afterEach(async () => {
  process.env.PATH = previousPath
  process.env.HOME = previousHome
  process.env.USERPROFILE = previousProfile
  spawnState.calls.length = 0
  spawnState.scripts.length = 0
  spawnState.children.length = 0
  spawnState.pid = undefined
  if (dir) await rm(dir, { recursive: true, force: true })
  dir = ''
})

describe('CLI resolution', () => {
  it('splits PATH with the platform delimiter and finds a later directory', async () => {
    const probe = 'synapseprobe'
    const placed = await placeCli(probe)
    expect(delimiter).toBe(process.platform === 'win32' ? ';' : ':')
    expect(resolveCli(probe)).toBe(placed)
    expect(available(probe)).toBe(true)
  })

  it('finds a native tool in a PATH directory that contains spaces', async () => {
    const spaced = join(dir, 'Program Files', 'Grok Tools')
    await mkdir(spaced, { recursive: true })
    const placed = await placeCli('grok', spaced)
    process.env.PATH = empty + delimiter + `"${spaced}"`
    expect(resolveCli('grok')).toBe(placed)
    expect(available('grok')).toBe(true)
  })

  it('finds Grok in the user .grok/bin directory when PATH does not include it', async () => {
    const grokBin = join(dir, '.grok', 'bin')
    await mkdir(grokBin, { recursive: true })
    const placed = await placeCli('grok', grokBin)
    process.env.PATH = empty
    expect(resolveCli('grok')).toBe(placed)
  })

  it('ignores command scripts and resolves a Windows native executable when present', async () => {
    await writeFile(join(bin, 'grok.cmd'), '@echo off\r\n')
    await writeFile(join(bin, 'grok.bat'), '@echo off\r\n')
    await writeFile(join(bin, 'grok.ps1'), 'Write-Output grok\r\n')
    expect(resolveCli(join(bin, 'grok.cmd'))).toBeUndefined()
    expect(resolveCli(join(bin, 'grok.bat'))).toBeUndefined()
    expect(resolveCli(join(bin, 'grok.ps1'))).toBeUndefined()
    if (process.platform === 'win32') {
      expect(resolveCli('grok')).toBe(join(bin, 'grok.exe'))
      await rm(join(bin, 'grok.exe'))
      await writeFile(join(bin, 'grok'), 'synthetic-cli\n')
      expect(resolveCli('grok')).toBeUndefined()
    }
  })

  it('treats an absolute SYNAPSE_CODEX .cjs path as available', async () => {
    const stub = join(dir, 'codex-stub.cjs')
    await writeFile(stub, 'module.exports = {}\n')
    // Node reads a module directly. Linux fixtures do not need execute permission.
    await chmod(stub, 0o600)
    expect(available(stub)).toBe(true)
    expect(resolveCli(stub)).toBe(stub)
    expect(available(join(dir, 'missing-codex.cjs'))).toBe(false)
  })
})

describe('remote OpenCode paths', () => {
  it('accepts a POSIX absolute remote path', () => {
    const command = openCodeCommand(project({ remote: 'kape@example.invalid', remotePath: '/srv/alpha' }), ['run'])
    expect(command.file).toBe(resolveCli('ssh'))
    expect(command.args.at(-1)).toContain("cd '/srv/alpha'")
  })

  it('rejects non-POSIX remote paths', () => {
    const remote = { remote: 'kape@example.invalid' }
    expect(() => openCodeCommand(project({ ...remote, remotePath: 'srv/alpha' }), ['run'])).toThrow('Remote path must be absolute')
    expect(() => openCodeCommand(project({ ...remote, remotePath: 'C:\\srv\\alpha' }), ['run'])).toThrow('Remote path must be absolute')
    expect(() => openCodeCommand(project({ ...remote, remotePath: '\\srv\\alpha' }), ['run'])).toThrow('Remote path must be absolute')
    expect(() => openCodeCommand(project({ ...remote, remotePath: '/srv/alpha\0hidden' }), ['run'])).toThrow('Remote path must be absolute')
    expect(() => openCodeCommand(project({ ...remote, remotePath: '/srv/alpha\nextra' }), ['run'])).toThrow('Remote path must be absolute')
    expect(() => openCodeCommand(project({ remote:'user@server/path', remotePath:'/srv/alpha' }), ['run'])).toThrow('Remote must be user@host')
  })
})

describe('SSH disconnect', () => {
  const remoteProject = (): Project => project({ remote: 'kape@example.invalid', remotePath: '/srv/alpha' })

  it('keeps the saved session ID and asks to resume after a disconnect', async () => {
    spawnState.scripts.push({
      stdout: JSON.stringify({ sessionID: 'ses_remote1', type: 'text', part: { id: 'p1', type: 'text', text: 'partial' } }) + '\n',
      stderr: 'Connection reset by peer',
      code: 255,
    })
    const { h, events, ids } = hooks()
    const result = await runCli(job({
      hooks: h,
      session: session({ provider: 'opencode', writable: false, location: 'kape@example.invalid:/srv/alpha' }),
      project: remoteProject(),
    }))
    expect(result).toBe('disconnected')
    expect(ids).toEqual(['ses_remote1'])
    expect(spawnState.calls).toHaveLength(1)
    expect(spawnState.calls[0]?.file).toBe(resolveCli('ssh'))
    expect(events.some(event => event.type === 'error' && event.text.includes('Connection reset by peer'))).toBe(true)
    expect(events.some(event => event.text.includes('before sending another message'))).toBe(true)
    expect(events.some(event => event.text.includes('Nothing will be retried automatically.'))).toBe(true)
    expect(events.some(event => event.text.includes('before linking'))).toBe(false)
  })

  it('asks to check remote work before linking when no session ID arrived', async () => {
    spawnState.scripts.push({ stdout: '', stderr: 'Connection timed out', code: 255 })
    const { h, events, ids } = hooks()
    const result = await runCli(job({
      hooks: h,
      session: session({ provider: 'opencode', writable: false, location: 'kape@example.invalid:/srv/alpha' }),
      project: remoteProject(),
    }))
    expect(result).toBe('disconnected')
    expect(ids).toEqual([])
    expect(spawnState.calls).toHaveLength(1)
    expect(events.some(event => event.type === 'error' && event.text.includes('Connection timed out'))).toBe(true)
    expect(events.some(event => event.text.includes('Check the connection and remote work before linking.'))).toBe(true)
    expect(events.some(event => event.text.includes('Nothing will be retried automatically.'))).toBe(true)
    expect(events.some(event => event.text.includes('before sending another message'))).toBe(false)
  })
})

describe('Grok argv and session identity', () => {
  it('separates public progress from a final review and omits nested tool payloads', async () => {
    const assistant = (text:string) => ({type:'assistant',message:{content:[{type:'text',text}]}})
    const tool_call = { readToolCall:{args:{private:'must not appear'}} }
    spawnState.scripts.push({
      stdout: [
        {type:'system',session_id:'review'}, assistant('Inspecting'),
        {type:'tool_call',subtype:'started',tool_call},
        {type:'tool_call',subtype:'completed',tool_call},
        assistant('APPROVED'), {type:'result',session_id:'review',result:'InspectingAPPROVED'},
      ].map(item=>JSON.stringify(item)).join('\n')+'\n', code:0,
    })
    const {h,messages} = hooks()
    const event=vi.spyOn(h,'event')
    await runCli(job({hooks:h,session:session()}))
    expect(messages).toEqual(['APPROVED'])
    expect(event.mock.calls).toEqual([['tool','read'],['info','Inspecting']])
  })

  it('rejects flag-shaped model names before starting Grok', async () => {
    const {h, events} = hooks()
    await runCli(job({hooks: h, session: session({model:'--allow'})}))
    expect(events).toContainEqual({type:'error', text:'Invalid Grok model ID.'})
    expect(spawnState.calls).toHaveLength(0)
  })

  it('uses the selected model without changing Grok permissions', async () => {
    spawnState.scripts.push({stdout: JSON.stringify({type:'system',session_id:'grok-model'}) + '\n', code:0})
    await runCli(job({hooks: hooks().h, session: session({model:'grok-alternate', writable:false})}))
    expect(spawnState.calls[0]?.args).toEqual(['--model', 'grok-alternate', ...grokFresh(false).slice(2)])
  })

  it('starts a fresh writable Grok turn with grok-4.7 xhigh', async () => {
    spawnState.scripts.push({
      stdout: [
        JSON.stringify({ type: 'system', session_id: 'grok-fresh' }),
        JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'Hello' }] } }),
      ].join('\n') + '\n',
      code: 0,
    })
    const { h, ids, messages } = hooks()
    await runCli(job({ hooks: h, session: session({ writable: true }) }))
    expect(spawnState.calls).toHaveLength(1)
    expect(spawnState.calls[0]?.args).toEqual(grokFresh(true))
    expect(spawnState.calls[0]?.args.includes('--resume')).toBe(false)
    expect(spawnState.calls[0]?.cwd).toBe(dir)
    expect(spawnState.calls[0]?.detached).toBe(process.platform !== 'win32')
    expect(spawnState.calls[0]?.shell).toBe(false)
    expect(spawnState.calls[0]?.windowsHide).toBe(true)
    expect(spawnState.calls[0]?.file).toBe(resolveCli('grok'))
    expect(ids).toEqual(['grok-fresh'])
    expect(messages).toEqual(['Hello'])
  })

  it('allows only relative file edits on opted-in worktree turns and resumes', async () => {
    const team = {leadId: 'lead', index: 1, role: 'Implementation', brief: 'Edit', base: 'a'.repeat(40)}
    for (const externalId of ['', 'grok-worker']) {
      spawnState.scripts.push({
        stdout: JSON.stringify({ type: 'system', session_id: 'grok-worker' }) + '\n',
        code: 0,
      })
      await runCli(job({hooks: hooks().h, session: session({team, externalId, writable: true})}))
      expect(spawnState.calls.at(-1)?.args).toEqual([
        ...grokFresh(true).slice(0, -1), '--allow', 'Edit(./**)', '--allow', 'Write(./**)',
        ...(externalId ? ['--resume', externalId] : []), '-p',
      ])
    }
  })

  it('starts a fresh read-only Grok turn in plan mode', async () => {
    spawnState.scripts.push({
      stdout: JSON.stringify({ type: 'system', session_id: 'grok-plan' }) + '\n',
      code: 0,
    })
    const { h } = hooks()
    await runCli(job({ hooks: h, session: session({ writable: false }) }))
    expect(spawnState.calls[0]?.args).toEqual(grokFresh(false))
  })

  it('resumes Grok with --resume and preserves permissions', async () => {
    spawnState.scripts.push({
      stdout: [
        JSON.stringify({ type: 'system', session_id: 'grok-keep' }),
        JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'Again' }] } }),
      ].join('\n') + '\n',
      code: 0,
    })
    const { h, ids, messages } = hooks()
    await runCli(job({ hooks: h, session: session({ externalId: 'grok-keep', writable: true }) }))
    expect(spawnState.calls[0]?.args).toEqual([
      '--model', 'grok-4.7', '--reasoning-effort', 'xhigh', '--output-format', 'stream-json',
      '--no-subagents', '--no-memory', '--permission-mode', 'default', '--resume', 'grok-keep', '-p',
    ])
    expect(ids).toEqual(['grok-keep'])
    expect(messages).toEqual(['Again'])
  })

  it('resumes a read-only Grok session in plan mode', async () => {
    spawnState.scripts.push({
      stdout: JSON.stringify({ type: 'result', session_id: 'grok-plan', result: 'Done' }) + '\n',
      code: 0,
    })
    const { h, ids } = hooks()
    await runCli(job({ hooks: h, session: session({ externalId: 'grok-plan', writable: false }) }))
    expect(spawnState.calls[0]?.args).toEqual([
      '--model', 'grok-4.7', '--reasoning-effort', 'xhigh', '--output-format', 'stream-json',
      '--no-subagents', '--no-memory', '--permission-mode', 'plan', '--resume', 'grok-plan', '-p',
    ])
    expect(ids).toEqual(['grok-plan'])
  })

  it('rejects a mismatched Grok session ID on resume', async () => {
    spawnState.scripts.push({
      stdout: JSON.stringify({ type: 'system', session_id: 'grok-other' }) + '\n',
      code: 0,
    })
    const { h, events, ids } = hooks()
    await runCli(job({ hooks: h, session: session({ externalId: 'grok-keep', writable: true }) }))
    expect(ids).toEqual([])
    expect(events.some(event => event.type === 'error' && event.text === 'The provider returned an unexpected session ID.')).toBe(true)
    expect(spawnState.calls).toHaveLength(1)
  })
})

describe('OpenCode spawn', () => {
  it('starts a local OpenCode turn with a hidden native executable', async () => {
    spawnState.scripts.push({
      stdout: JSON.stringify({ sessionID: 'ses_local1', type: 'text', part: { id: 'p1', type: 'text', text: 'Hi' } }) + '\n',
      code: 0,
    })
    const { h, ids, messages } = hooks()
    await runCli(job({ hooks: h, session: session({ provider: 'opencode', model: '', writable: true }) }))
    expect(spawnState.calls).toHaveLength(1)
    expect(spawnState.calls[0]?.file).toBe(resolveCli('opencode'))
    expect(spawnState.calls[0]?.args).toEqual(['run', '--format', 'json', '--agent', 'build'])
    expect(spawnState.calls[0]?.cwd).toBe(dir)
    expect(spawnState.calls[0]?.detached).toBe(process.platform !== 'win32')
    expect(spawnState.calls[0]?.shell).toBe(false)
    expect(spawnState.calls[0]?.windowsHide).toBe(true)
    expect(ids).toEqual(['ses_local1'])
    expect(messages).toEqual(['Hi'])
  })
})

describe('CLI stop', () => {
  it('stops a hanging child without leaving it active', async () => {
    spawnState.pid = 424242
    spawnState.scripts.push({ hang: true, code: null })
    const abort = new AbortController()
    const groupKill = vi.spyOn(process, 'kill').mockImplementation((_pid, signal) => {
      if (signal === 0) throw Object.assign(new Error('Group exited'), {code: 'ESRCH'})
      const hanging = spawnState.children[0] as (FakeChild & { kill: () => boolean }) | undefined
      hanging?.kill()
      return true
    })
    try {
      const { h, events } = hooks()
      const pending = runCli(job({ hooks: h, signal: abort.signal }))
      await vi.waitFor(() => {
        expect(spawnState.calls).toHaveLength(1)
        expect(spawnState.children).toHaveLength(1)
      })
      abort.abort()
      await pending
      const child = spawnState.children[0]
      expect(events.some(event => event.type === 'info' && event.text === 'Stopped')).toBe(true)
      expect(child?.killed).toBe(true)
      expect(child?.exitCode !== null || child?.signalCode !== null).toBe(true)
      expect(spawnState.calls[0]?.windowsHide).toBe(true)
      expect(spawnState.calls[0]?.shell).toBe(false)
      if (process.platform === 'win32') {
        expect(groupKill).not.toHaveBeenCalled()
        expect(spawnState.stopTree).toHaveBeenCalledTimes(1)
        expect(spawnState.stopTree).toHaveBeenCalledWith(
          join(process.env.SystemRoot!, 'System32', 'taskkill.exe'), ['/PID', '424242', '/T', '/F'],
          expect.objectContaining({shell:false, windowsHide:true}),
        )
        expect(spawnState.calls[0]?.detached).toBe(false)
        expect(child?.killCalls).toBeGreaterThan(0)
      } else {
        expect(groupKill).toHaveBeenCalledWith(-424242, 'SIGTERM')
        expect(spawnState.calls[0]?.detached).toBe(true)
      }
    } finally {
      groupKill.mockRestore()
    }
  })
})

describe('Grok milestone terminal boundaries',()=>{
  it.each([
    [undefined, []],
    ['Reading', []],
    ['ReadingAPPROVED\nChecked the diff.', ['APPROVED\nChecked the diff.']],
  ] as const)('does not promote a pre-tool message on exit (%s)',async (result,expected)=>{
    spawnState.scripts.push({
      stdout: [
        {type:'system',session_id:'review'},
        {type:'assistant',message:{content:[{type:'text',text:'Reading'}]}},
        {type:'tool_call',subtype:'started',name:'Read'},
        ...(result ? [{type:'result',session_id:'review',result}] : []),
      ].map(item=>JSON.stringify(item)).join('\n')+'\n', code:0,
    })
    const {h,messages}=hooks()
    const event=vi.spyOn(h,'event')
    await runCli(job({hooks:h,session:session({writable:false,team:{workflow:'milestone',leadId:'s1',index:0,role:'Lead',brief:''}})}))
    expect(messages).toEqual(expected)
    expect(event).toHaveBeenCalledWith('info','Reading')
    expect(spawnState.calls[0].args).toContain('Read,Glob,Grep')
  })
})

it('never accepts a Grok milestone response cut off before the terminal event',async()=>{
  spawnState.scripts.push({
    stdout:[{type:'system',session_id:'partial'},
      {type:'assistant',message:{content:[{type:'text',text:'APPROVED\nStill looking.'}]}}
    ].map(item=>JSON.stringify(item)).join('\n')+'\n', code:0,
  })
  const {h,messages}=hooks()
  await runCli(job({hooks:h,session:session({writable:false,team:{workflow:'milestone',leadId:'s1',index:0,role:'Lead',brief:''}})}))
  expect(messages).toEqual([])
})

describe('bounded Grok milestone assignments',()=>{
  const managed=(writable:boolean)=>session({writable,team:{workflow:'milestone',leadId:'s1',index:1,role:'Builder',brief:''}})
  it.each([[true,undefined,24],[false,undefined,16],[true,48000,3]] as const)(
    'limits provider turns and states the actual tool boundary (%s, %s)',async (writer,remainingTokens,turns)=>{
      spawnState.scripts.push({stdout:'{"type":"system","session_id":"x"}\n',code:0})
      await runCli(job({hooks:hooks().h,session:managed(writer),remainingTokens}))
      const args=spawnState.calls[0].args
      expect(args[args.indexOf('--max-turns')+1]).toBe(String(turns))
      expect(args[args.indexOf('--tools')+1]).toBe(writer?'Read,Glob,Grep,Edit,Write':'Read,Glob,Grep')
      expect(spawnState.children[0].prompt).toContain('No shell')
      expect(spawnState.children[0].prompt).toMatch(/hello$/)
    })
  it.each(['shell','read'])('ends an unavailable or excessive %s tool loop without accepting a verdict',async name=>{
    spawnState.scripts.push({stdout:[{type:'system',session_id:'x'},
      ...Array.from({length:3},()=>({type:'tool_call',subtype:'started',name})),
      {type:'result',session_id:'x',result:'APPROVED'}].map(value=>JSON.stringify(value)).join('\n')+'\n',code:0})
    const {h,events,messages}=hooks()
    await runCli(job({hooks:h,session:managed(false),remainingTokens:16000}))
    expect(messages).toEqual([])
    expect(events.some(e=>e.type==='error'&&/Shell unavailable|tool limit/.test(e.text))).toBe(true)
  })
})

it('stops five identical managed Grok lookups even when provider call IDs change',async()=>{
  spawnState.scripts.push({stdout:[{type:'system',session_id:'x'},
    ...Array.from({length:5},(_,i)=>({type:'tool_call',subtype:'started',name:'read',id:String(i),input:{path:'private.ts'}})),
    {type:'result',session_id:'x',result:'APPROVED'}].map(value=>JSON.stringify(value)).join('\n')+'\n',code:0})
  const {h,events,messages}=hooks()
  const stalled=vi.fn()
  await runCli(job({hooks:{...h,stalled},session:session({writable:false,team:{workflow:'milestone',leadId:'s1',index:0,role:'Lead',brief:''}})}))
  expect(stalled).toHaveBeenCalledOnce()
  expect(messages).toEqual([])
  expect(JSON.stringify(events)).not.toContain('private.ts')
})

it.each(['planning','synthesizing'] as const)('keeps the Grok lead focused on the supplied material in %s',async phase=>{
  spawnState.scripts.push({stdout:'{"type":"system","session_id":"x"}\n',code:0})
  await runCli(job({hooks:hooks().h,session:session({writable:false,team:{workflow:'milestone',leadId:'s1',index:0,role:'Lead',phase,brief:''}})}))
  const args=spawnState.calls[0].args
  expect(args[args.indexOf('--max-turns')+1]).toBe('4')
  expect(args[args.indexOf('--tools')+1]).toBe('Read')
  expect(spawnState.children[0].prompt).toContain('without tool calls')
})

it.each(['read','grep','glob'])('recognizes nested Grok %s lookups and ignores completion payloads',async name=>{
  spawnState.scripts.push({stdout:[{type:'system',session_id:'x'},
    ...Array.from({length:5},(_,i)=>['started','completed'].map(subtype=>({type:'tool_call',subtype,call_id:String(i),tool_call:{[name+'ToolCall']:{args:{path:'private.ts'},...(subtype==='completed'?{result:'private output'}:{})},startedAtMs:i}}))).flat(),
    {type:'result',session_id:'x',result:'APPROVED'}].map(value=>JSON.stringify(value)).join('\n')+'\n',code:0})
  const {h,events,messages}=hooks()
  const stalled=vi.fn()
  await runCli(job({hooks:{...h,stalled},session:session({writable:false,team:{workflow:'milestone',leadId:'s1',index:2,role:'Verifier',brief:''}})}))
  expect(stalled).toHaveBeenCalledOnce()
  expect(messages).toEqual([])
  expect(JSON.stringify(events)).not.toContain('private')
  const args=spawnState.calls[0].args
  expect(args[args.indexOf('--tools')+1]).toBe('Read')
})

it('limits direct Grok reviewers to targeted reads of dependencies', async()=>{
  spawnState.scripts.push({stdout:'{"type":"system","session_id":"x"}\n',code:0})
  await runCli(job({hooks:hooks().h,direct:true,session:session({writable:false,team:{workflow:'milestone',leadId:'s1',index:3,role:'Reviewer',brief:''}})}))
  const args=spawnState.calls[0].args
  expect(args[args.indexOf('--tools')+1]).toBe('Read')
  expect(args[args.indexOf('--rules')+1]).toContain('UNVERIFIED')
  expect(spawnState.children[0].prompt).not.toContain(args[args.indexOf('--rules')+1])
  expect(args).not.toContain('--verbatim')
})

describe('direct Grok writing', () => {
  it.each([
    ['named creation', true, true, '', false, 'Read,Edit,Write'],
    ['unspecified scope', true, false, '', false, 'Read,Glob,Grep,Edit,Write'],
    ['planned assignment', false, true, '', false, 'Read,Glob,Grep,Edit,Write'],
    ['resumed edit', true, true, 'existing', false, 'Read,Glob,Grep,Edit,Write'],
    ['restarted worker', true, true, '', true, 'Read,Glob,Grep,Edit,Write'],
  ] as const)('sets the correct tools for %s', async (_, direct, namedCreation, externalId, restarted, tools) => {
    spawnState.scripts.push({stdout:'{"type":"system","session_id":"x"}\n',code:0})
    const worker = session({externalId, team: {
      workflow:'milestone',leadId:'s1',index:4,role:'Test Builder',brief:'',
      restartUsage: restarted ? [50] : undefined,
    }})
    await runCli(job({hooks:hooks().h, direct, namedCreation, session:worker, prompt:'Private step text'}))
    const args=spawnState.calls[0].args
    expect(args[args.indexOf('--tools')+1]).toBe(tools)
    expect(args.join(' ')).not.toContain('Private step text')
    expect(args.includes('--rules')).toBe(direct)
    expect(args.includes('--verbatim')).toBe(tools==='Read,Edit,Write')
    expect(spawnState.children[0].prompt).toContain(tools.split(',').join(', '))
    expect(spawnState.children[0].prompt?.includes('cannot be inspected')).toBe(tools==='Read,Edit,Write')
  })
})

describe('Grok roadmap drafting', () => {
  const planner = () => session({writable:false, planningRoadmap:true})
  it('uses the goal on stdin without broad discovery, edits or a milestone review prompt', async () => {
    const draft = '[{"text":"Build","after":[],"tests":true,"checkpoint":false}]'
    spawnState.scripts.push({stdout:[
      {type:'system',session_id:'draft'},
      {type:'result',session_id:'draft',subtype:'success',result:draft},
    ].map(event=>JSON.stringify(event)).join('\n')+'\n',code:0})
    const {h,messages}=hooks()
    await runCli(job({hooks:h,session:planner(),prompt:'Private project goal'}))
    const args=spawnState.calls[0].args
    expect(args[args.indexOf('--tools')+1]).toBe('Read')
    expect(args[args.indexOf('--max-turns')+1]).toBe('4')
    expect(args[args.indexOf('--permission-mode')+1]).toBe('dontAsk')
    expect(args[args.indexOf('--rules')+1]).toContain('Do not call tools')
    expect(args.join(' ')).not.toContain('Private project goal')
    expect(args).not.toContain('--allow')
    expect(spawnState.children[0].prompt).toContain('Private project goal')
    expect(spawnState.children[0].prompt).not.toContain('Review the supplied')
    expect(messages).toEqual([draft])
  })

  it('reports the planning limit without recommending a nonexistent worktree', async () => {
    spawnState.scripts.push({stdout:[
      {type:'system',session_id:'draft'},
      ...Array.from({length:9},(_,i)=>({type:'tool_call',subtype:'started',name:'read',input:{path:String(i)}})),
    ].map(event=>JSON.stringify(event)).join('\n')+'\n',code:0})
    const {h,events,messages}=hooks()
    await runCli(job({hooks:h,session:planner()}))
    expect(messages).toEqual([])
    expect(events.filter(e=>e.type==='error')).toEqual([
      {type:'error',text:'Grok reached the planning tool limit before returning a draft.'},
    ])
  })
})

it('stops alternating Grok reads without logging paths or accepting a late verdict', async () => {
  spawnState.scripts.push({stdout:[{type:'system',session_id:'x'},
    ...Array.from({length:9},(_,i)=>({type:'tool_call',subtype:'started',name:'read',input:{path:'private'+(i%2)}})),
    {type:'result',session_id:'x',result:'APPROVED'}].map(value=>JSON.stringify(value)).join('\n')+'\n',code:0})
  const {h,events,messages}=hooks()
  const stalled=vi.fn()
  await runCli(job({hooks:{...h,stalled},session:session({writable:false,team:{workflow:'milestone',leadId:'s1',index:3,role:'Reviewer',brief:''}})}))
  expect(stalled).toHaveBeenCalledOnce()
  expect(messages).toEqual([])
  expect(JSON.stringify(events)).not.toContain('private')
})
