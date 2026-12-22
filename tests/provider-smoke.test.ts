import { spawnSync } from 'node:child_process'
import { mkdtemp, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'

import {
  CheckError, parseArgs, recallPrompt, rememberPrompt, runCheck, snapshotTree, UsageError,
} from '../scripts/check-provider.ts'

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const script = join(repo, 'scripts', 'check-provider.ts')
const temps: string[] = []

const MOCK = String.raw`
import { createServer } from 'node:http'
import { randomBytes } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { WebSocketServer } from '__WS_MODULE__'
const home = process.env.SYNAPSE_HOME
if (!home) throw new Error('missing profile')
mkdirSync(home, { recursive: true })
const statePath = join(home, 'mock-state.json')
const mode = process.env.MOCK_PROVIDER_MODE || 'ok'
const token = randomBytes(16).toString('hex')

function load() {
  if (!existsSync(statePath)) {
    return { boot: 0, projects: [], sessions: [], events: {}, nextEvent: 1, recall: '', projectRoot: '' }
  }
  return JSON.parse(readFileSync(statePath, 'utf8'))
}
function save(state) {
  writeFileSync(statePath, JSON.stringify(state))
}
const state = load()
state.boot += 1
save(state)

function json(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json' })
  res.end(JSON.stringify(body))
}
function readBody(req) {
  return new Promise((resolveBody, reject) => {
    const chunks = []
    req.on('data', chunk => chunks.push(chunk))
    req.on('end', () => {
      try { resolveBody(chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : {}) }
      catch (error) { reject(error) }
    })
    req.on('error', reject)
  })
}
function authorized(req) {
  return req.headers.authorization === 'Bearer ' + token
}
function addEvent(sessionId, type, text) {
  const entry = { id: state.nextEvent++, sessionId, time: Date.now(), type, text }
  state.events[sessionId] = [...(state.events[sessionId] || []), entry]
  save(state)
  return entry
}
function sessionById(id) {
  return state.sessions.find(item => item.id === id)
}

const server = createServer(async (req, res) => {
  const host = 'http://' + req.headers.host
  if (req.headers.origin && req.headers.origin !== host) return json(res, 403, { error: 'Invalid origin' })
  const url = new URL(req.url || '/', host)
  if (url.pathname.startsWith('/api/') && !authorized(req)) return json(res, 401, { error: 'auth' })
  try {
    if (req.method === 'GET' && url.pathname === '/api/workspace') {
      return json(res, 200, {
        projects: state.projects,
        notes: [],
        sessions: state.sessions,
        positions: {},
        warnings: [],
        providers: {
          codex: mode !== 'unavailable',
          grok: mode !== 'unavailable',
          opencode: mode !== 'unavailable',
        },
      })
    }
    if (req.method === 'GET' && url.pathname.startsWith('/api/events/')) {
      return json(res, 200, state.events[url.pathname.slice('/api/events/'.length)] || [])
    }
    const body = req.method === 'POST' ? await readBody(req) : {}
    if (req.method === 'POST' && url.pathname === '/api/providers/refresh') {
      return json(res, 200, {
        codex: mode !== 'unavailable',
        grok: mode !== 'unavailable',
        opencode: mode !== 'unavailable',
      })
    }
    if (req.method === 'POST' && url.pathname === '/api/projects') {
      const project = {
        id: 'proj-' + state.projects.length,
        name: body.name,
        root: body.root,
        vault: body.vault,
        description: '',
        remote: '',
        remotePath: '',
      }
      state.projects.push(project)
      state.projectRoot = body.root
      save(state)
      return json(res, 200, project)
    }
    if (req.method === 'POST' && url.pathname === '/api/teams') {
      if (!Array.isArray(body.workers) || body.workers.length !== 2 || body.workers.some(w => w.writable !== false)) {
        return json(res, 400, {error:'expected two read-only workers'})
      }
      const members = ['Lead', ...body.workers.map(w => w.role)]
      const tokens = body.workers.map(w => w.brief.match(/[a-f0-9]{10}/)[0])
      state.sessions = members.map((role, index) => {
        const session = {
          id:'s' + index, projectId:body.projectId, provider:body.provider, externalId:mode === 'duplicate-id' ? 'shared' : 'ext-' + index,
          status:'complete', writable:false, team:{leadId:'s0', index, role},
        }
        addEvent(session.id, 'user', body.prompt)
        addEvent(session.id, 'agent', index ? tokens[index - 1] : mode === 'missing-report' ? tokens[0] : tokens.join(' '))
        return session
      })
      save(state)
      return json(res, 200, state.sessions[0])
    }
    if (req.method === 'POST' && url.pathname === '/api/sessions') {
      const match = String(body.prompt || '').match(/tok_[0-9a-f]+/)
      state.recall = match ? match[0] : ''
      const session = {
        id: 'sess-1',
        projectId: body.projectId,
        title: 'check',
        provider: body.provider,
        model: body.model || '',
        externalId: mode === 'hang' ? '' : 'ext-1',
        status: mode === 'hang' ? 'running' : 'complete',
        context: [],
        updated: Date.now(),
        writable: body.writable === true,
        location: state.projectRoot,
      }
      state.sessions = [session]
      addEvent(session.id, 'user', body.prompt)
      if (mode !== 'hang') addEvent(session.id, 'agent', 'READY')
      if (mode === 'write' && state.projectRoot) writeFileSync(join(state.projectRoot, 'oops.txt'), 'wrote\n')
      save(state)
      const recorded = { first: body.prompt, model: body.model || '', writable: body.writable, recall: state.recall }
      writeFileSync(join(home, 'prompts.json'), JSON.stringify(recorded))
      if (process.env.MOCK_PROVIDER_LOG) writeFileSync(process.env.MOCK_PROVIDER_LOG, JSON.stringify(recorded))
      return json(res, 200, session)
    }
    const turn = url.pathname.match(/^\/api\/sessions\/([^/]+)\/turn$/)
    if (req.method === 'POST' && turn) {
      const session = sessionById(turn[1])
      if (!session) return json(res, 400, { error: 'missing' })
      session.status = 'complete'
      addEvent(session.id, 'user', body.prompt)
      const leaked = state.recall && String(body.prompt || '').includes(state.recall)
      const reply = mode === 'no-recall' || leaked ? 'forgotten' : state.recall
      addEvent(session.id, 'agent', reply)
      const previous = existsSync(join(home, 'prompts.json')) ? JSON.parse(readFileSync(join(home, 'prompts.json'), 'utf8')) : {}
      const recorded = { ...previous, follow: body.prompt, boot: state.boot, recall: state.recall }
      writeFileSync(join(home, 'prompts.json'), JSON.stringify(recorded))
      if (process.env.MOCK_PROVIDER_LOG) writeFileSync(process.env.MOCK_PROVIDER_LOG, JSON.stringify(recorded))
      save(state)
      return json(res, 200, session)
    }
    if (req.method === 'POST' && /\/approve$/.test(url.pathname)) return json(res, 200, { ok: true })
    json(res, 404, { error: 'missing' })
  } catch {
    json(res, 400, { error: 'bad' })
  }
})

const wss = new WebSocketServer({ noServer: true })
server.on('upgrade', (req, socket, head) => {
  const allowed = req.headers.authorization === 'Bearer ' + token || req.headers['sec-websocket-protocol'] === token
  if (!allowed) {
    socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n')
    socket.destroy()
    return
  }
  wss.handleUpgrade(req, socket, head, ws => {
    ws.send(JSON.stringify({ type: 'update' }))
  })
})

process.stdin.once('end', () => server.close(() => process.exit(0)))
process.stdin.resume()
server.listen(0, '127.0.0.1', () => {
  const address = server.address()
  const port = typeof address === 'object' && address ? address.port : 0
  process.stdout.write('http://127.0.0.1:' + port + '/#token=' + token + '\n')
})
`

async function tempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  temps.push(dir)
  return dir
}

async function writeMock(): Promise<string> {
  const dir = await tempDir('synapse-provider-mock-')
  const path = join(dir, 'mock-server.mjs')
  const wsModule = pathToFileURL(join(repo, 'node_modules', 'ws', 'wrapper.mjs')).href
  await writeFile(path, MOCK.replace('__WS_MODULE__', wsModule))
  return path
}

function cli(args: string[], env: NodeJS.ProcessEnv = process.env) {
  return spawnSync(process.execPath, [script, ...args], {
    cwd: repo,
    encoding: 'utf8',
    env,
    timeout: 20000,
    windowsHide: true,
  })
}

async function leftoverProviderDirs(before: Set<string>): Promise<string[]> {
  const names = await readdir(tmpdir())
  return names.filter(name =>
    name.startsWith('synapse-provider-') &&
    !name.startsWith('synapse-provider-mock-') &&
    !name.startsWith('synapse-provider-snap-') &&
    !name.startsWith('synapse-provider-log-') &&
    !before.has(name),
  )
}

afterEach(async () => {
  while (temps.length) {
    const dir = temps.pop()
    if (dir) await rm(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 50 })
  }
})

describe('provider diagnostic arguments', () => {
  it('accepts grok, codex, and opencode with an optional OpenCode model', () => {
    expect(parseArgs(['grok'])).toEqual({ provider: 'grok', model: '' })
    expect(parseArgs(['codex'])).toEqual({ provider: 'codex', model: '' })
    expect(parseArgs(['opencode'])).toEqual({ provider: 'opencode', model: '' })
    expect(parseArgs(['opencode', 'openai/gpt-5'])).toEqual({ provider: 'opencode', model: 'openai/gpt-5' })
  })

  it('rejects missing, unknown, and extra arguments', () => {
    expect(() => parseArgs([])).toThrow(UsageError)
    expect(() => parseArgs(['claude'])).toThrow(UsageError)
    expect(() => parseArgs(['grok', 'fast'])).toThrow(UsageError)
    expect(() => parseArgs(['opencode', 'bad model'])).toThrow(UsageError)
  })

  it('prints usage and exits without contacting a provider', () => {
    const result = cli([])
    expect(result.status).toBe(2)
    expect(result.stderr).toContain('Usage: node scripts/check-provider.ts')
    expect(result.stdout + result.stderr).not.toMatch(/https?:\/\//)
    expect(result.stdout + result.stderr).not.toMatch(/token=/i)
  })
})

describe('provider diagnostic prompts', () => {
  it('keeps the recall token out of the follow-up prompt', () => {
    const token = 'tok_ab12cd34'
    expect(rememberPrompt(token)).toContain(token)
    expect(recallPrompt()).not.toContain(token)
    expect(recallPrompt()).not.toContain('tok_')
  })

  it('only enables team mode when requested explicitly', () => {
    expect(parseArgs(['grok', '--team'])).toEqual({provider: 'grok', model: '', team: true})
    expect(parseArgs(['opencode', 'local/fixture', '--team'])).toEqual({provider: 'opencode', model: 'local/fixture', team: true})
    expect(() => parseArgs(['opencode', '--team', '--team'])).toThrow(UsageError)
  })
})

describe('provider diagnostic mock runs', {timeout: 30_000}, () => {
  it('requires three distinct conversations and both worker values in the lead response', async () => {
    const mock = await writeMock()
    const previous = process.env.MOCK_PROVIDER_MODE
    const check = () => runCheck({provider:'grok', team:true, serverPath:mock, cwd:repo})
    try {
      process.env.MOCK_PROVIDER_MODE = 'ok'
      await expect(check()).resolves.toEqual({ok:true, provider:'grok'})
      process.env.MOCK_PROVIDER_MODE = 'duplicate-id'
      await expect(check()).rejects.toMatchObject({step:'team'})
      process.env.MOCK_PROVIDER_MODE = 'missing-report'
      await expect(check()).rejects.toMatchObject({step:'summary'})
    } finally {
      if (previous === undefined) delete process.env.MOCK_PROVIDER_MODE
      else process.env.MOCK_PROVIDER_MODE = previous
    }
  })

  it('completes a two-turn recall across restart against a local mock', async () => {
    const mock = await writeMock()
    const logDir = await tempDir('synapse-provider-log-')
    const logPath = join(logDir, 'prompts.json')
    const before = new Set(await readdir(tmpdir()))
    const previousLog = process.env.MOCK_PROVIDER_LOG
    process.env.MOCK_PROVIDER_LOG = logPath
    try {
      const result = await runCheck({
        provider: 'opencode',
        model: 'test/model',
        serverPath: mock,
        cwd: repo,
      })
      expect(result).toEqual({ ok: true, provider: 'opencode' })
      const recorded = JSON.parse(await readFile(logPath, 'utf8')) as {
        first: string
        follow: string
        model: string
        writable: boolean
        boot: number
        recall: string
      }
      expect(recorded.writable).toBe(false)
      expect(recorded.model).toBe('test/model')
      expect(recorded.boot).toBeGreaterThanOrEqual(2)
      expect(recorded.recall).toMatch(/^tok_[0-9a-f]+$/)
      expect(recorded.first).toContain(recorded.recall)
      expect(recorded.follow).not.toContain(recorded.recall)
      expect(await leftoverProviderDirs(before)).toEqual([])
    } finally {
      if (previousLog === undefined) delete process.env.MOCK_PROVIDER_LOG
      else process.env.MOCK_PROVIDER_LOG = previousLog
    }
  })

  it('fails closed when the mock never recalls the token', async () => {
    const mock = await writeMock()
    const previous = process.env.MOCK_PROVIDER_MODE
    process.env.MOCK_PROVIDER_MODE = 'no-recall'
    try {
      await expect(runCheck({ provider: 'grok', serverPath: mock, cwd: repo })).rejects.toMatchObject({
        name: 'CheckError',
        step: 'recall',
      })
    } finally {
      if (previous === undefined) delete process.env.MOCK_PROVIDER_MODE
      else process.env.MOCK_PROVIDER_MODE = previous
    }
  })

  it('fails when the mock writes into the synthetic project', async () => {
    const mock = await writeMock()
    const previous = process.env.MOCK_PROVIDER_MODE
    process.env.MOCK_PROVIDER_MODE = 'write'
    try {
      await expect(runCheck({ provider: 'codex', serverPath: mock, cwd: repo })).rejects.toBeInstanceOf(CheckError)
      await expect(runCheck({ provider: 'codex', serverPath: mock, cwd: repo })).rejects.toMatchObject({ step: 'writes' })
    } finally {
      if (previous === undefined) delete process.env.MOCK_PROVIDER_MODE
      else process.env.MOCK_PROVIDER_MODE = previous
    }
  })

  it('times out a hung mock turn and removes owned temp resources', async () => {
    const mock = await writeMock()
    const before = new Set(await readdir(tmpdir()))
    const previousTurn = process.env.CHECK_PROVIDER_TURN_MS
    const previousMode = process.env.MOCK_PROVIDER_MODE
    process.env.CHECK_PROVIDER_TURN_MS = '800'
    process.env.MOCK_PROVIDER_MODE = 'hang'
    try {
      await expect(runCheck({ provider: 'grok', serverPath: mock, cwd: repo })).rejects.toMatchObject({ step: 'timeout' })
      expect(await leftoverProviderDirs(before)).toEqual([])
    } finally {
      if (previousTurn === undefined) delete process.env.CHECK_PROVIDER_TURN_MS
      else process.env.CHECK_PROVIDER_TURN_MS = previousTurn
      if (previousMode === undefined) delete process.env.MOCK_PROVIDER_MODE
      else process.env.MOCK_PROVIDER_MODE = previousMode
    }
  })

  it('keeps CLI failure output free of URLs and tokens', () => {
    const result = cli(['not-a-provider'])
    expect(result.status).toBe(2)
    expect(result.stdout.trim()).toBe('')
    expect(result.stderr).toContain('Usage: node scripts/check-provider.ts')
    expect(result.stdout + result.stderr).not.toMatch(/https?:\/\//)
    expect(result.stdout + result.stderr).not.toMatch(/#token=/)
  })
})

describe('provider diagnostic filesystem snapshot', () => {
  it('changes when a synthetic project file is rewritten', async () => {
    const dir = await tempDir('synapse-provider-snap-')
    await mkdir(join(dir, 'Notes'))
    await writeFile(join(dir, 'marker.txt'), 'one\n')
    const before = await snapshotTree(dir)
    await writeFile(join(dir, 'marker.txt'), 'two\n')
    expect(await snapshotTree(dir)).not.toBe(before)
    expect(await readFile(join(dir, 'marker.txt'), 'utf8')).toBe('two\n')
  })
})
