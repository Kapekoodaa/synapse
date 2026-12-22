import { mkdtemp, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { removeTree } from './codex-fixture'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import WebSocket from 'ws'
import { serve } from '../apps/server/src/server'
import type { Project, Signal, Snapshot } from '../packages/shared/src/model'

const fx = vi.hoisted(() => ({
  secret: 'sk-partialreplaysecret99',
  alpha: {
    prompt: 'unique-user-prompt-alpha',
    stale: 'stale-partial-alpha',
    latest: 'latest-partial-alpha',
  },
  beta: {
    prompt: 'unique-user-prompt-beta',
    stale: 'stale-partial-beta',
    latest: 'latest-partial-beta',
  },
}))

vi.mock('../apps/server/src/cli', () => ({
  available: () => true,
  runCli: async (job: { prompt: string; hooks: { stream: (text: string) => void }; signal: AbortSignal }) => {
    const spec = job.prompt.includes(fx.beta.prompt) ? fx.beta : fx.alpha
    job.hooks.stream(spec.stale)
    job.hooks.stream(spec.latest + ' ' + fx.secret)
    await new Promise<void>(resolve => {
      if (job.signal.aborted) resolve()
      else job.signal.addEventListener('abort', () => resolve(), { once: true })
    })
  },
}))

vi.mock('../apps/server/src/codex', () => ({
  runCodex: async () => undefined,
}))

const OPEN_MS = 5000
const MESSAGE_MS = 5000
const CLOSE_MS = 5000
const SETTLE_MS = 400

type Live = Awaited<ReturnType<typeof serve>>
type StreamSignal = Extract<Signal, { type: 'stream' }>
type Client = { socket: WebSocket; messages: Signal[] }

async function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      promise,
      new Promise<T>((_, reject) => {
        timer = setTimeout(() => reject(new Error(label)), ms)
      }),
    ])
  } finally {
    if (timer) clearTimeout(timer)
  }
}

async function waitUntil(ready: () => boolean, ms: number, label: string): Promise<void> {
  const deadline = Date.now() + ms
  while (!ready()) {
    if (Date.now() >= deadline) throw new Error(label)
    await new Promise<void>(resolve => setTimeout(resolve, 15))
  }
}

function streamsOf(messages: Signal[]): StreamSignal[] {
  return messages.filter((message): message is StreamSignal => message.type === 'stream')
}

function streamFor(messages: Signal[], sessionId: string): StreamSignal | undefined {
  return streamsOf(messages).find(message => message.sessionId === sessionId)
}

function closed(socket: WebSocket): Promise<void> {
  if (socket.readyState === WebSocket.CLOSED) return Promise.resolve()
  return withTimeout(new Promise(resolve => socket.once('close', () => resolve())), CLOSE_MS, 'websocket close timed out')
}

describe('partial stream replay', () => {
  let folder = ''
  let root = ''
  let vault = ''
  let live: Live | undefined
  const sockets: WebSocket[] = []

  beforeEach(async () => {
    folder = await mkdtemp(join(tmpdir(), 'synapse-replay-'))
    root = resolve(folder, 'project')
    vault = resolve(root, 'vault')
    await mkdir(vault, { recursive: true })
    live = await serve(folder, '', 0)
  })

  afterEach(async () => {
    const pending = sockets.splice(0)
    await Promise.all(pending.map(async socket => {
      try {
        if (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING) socket.close()
        await closed(socket)
      } catch {
        socket.terminate()
      }
    }))
    const current = live
    live = undefined
    if (current) await withTimeout(current.close(), CLOSE_MS, 'server close timed out')
    if (folder) await removeTree(folder)
  })

  function server(): Live {
    if (!live) throw new Error('server closed')
    return live
  }

  async function call(path: string, body?: unknown): Promise<{ status: number; data: unknown }> {
    const current = server()
    const res = await fetch(current.origin + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        authorization: 'Bearer ' + current.token,
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    return { status: res.status, data: await res.json() as unknown }
  }

  async function openLive(): Promise<Client> {
    const current = server()
    const socket = new WebSocket(current.origin.replace('http:', 'ws:') + '/api/live', current.token)
    sockets.push(socket)
    const messages: Signal[] = []
    socket.on('message', raw => { messages.push(JSON.parse(String(raw)) as Signal) })
    await withTimeout(new Promise<void>((resolve, reject) => {
      socket.once('open', () => resolve())
      socket.once('error', reject)
      socket.once('unexpected-response', (_req, res) => {
        res.resume()
        reject(new Error('websocket rejected with ' + String(res.statusCode)))
      })
    }), OPEN_MS, 'websocket open timed out')
    await waitUntil(() => messages.some(message => message.type === 'update'), MESSAGE_MS, 'missing workspace update')
    return { socket, messages }
  }

  async function closeLive(client: Client): Promise<void> {
    const index = sockets.indexOf(client.socket)
    if (index !== -1) sockets.splice(index, 1)
    if (client.socket.readyState === WebSocket.OPEN || client.socket.readyState === WebSocket.CONNECTING) {
      client.socket.close()
    }
    try {
      await closed(client.socket)
    } catch (error) {
      client.socket.terminate()
      throw error
    }
  }

  async function createProject(): Promise<Project> {
    const created = await call('/api/projects', { name: 'Demo', root, vault })
    expect(created.status).toBe(200)
    return created.data as Project
  }

  async function startSession(projectId: string, prompt: string): Promise<string> {
    const started = await call('/api/sessions', {
      projectId, provider: 'grok', model: '', writable: false, prompt, context: [],
    })
    expect(started.status).toBe(200)
    return (started.data as { id: string }).id
  }

  async function stopSession(sessionId: string): Promise<void> {
    expect((await call('/api/sessions/' + sessionId + '/stop', {})).status).toBe(200)
    const workspace = await call('/api/workspace')
    expect(workspace.status).toBe(200)
    const session = (workspace.data as Snapshot).sessions.find(item => item.id === sessionId)
    expect(session?.status).toBe('stopped')
  }

  async function waitForLatest(client: Client, sessionId: string, latest: string): Promise<StreamSignal> {
    await waitUntil(() => {
      const stream = streamFor(client.messages, sessionId)
      return Boolean(stream && stream.text.includes(latest))
    }, MESSAGE_MS, 'missing latest stream for ' + sessionId)
    const stream = streamFor(client.messages, sessionId)
    if (!stream) throw new Error('missing stream for ' + sessionId)
    return stream
  }

  function assertRedactedLatest(stream: StreamSignal, sessionId: string, latest: string, stale: string): void {
    expect(stream.sessionId).toBe(sessionId)
    expect(stream.text).toContain(latest)
    expect(stream.text).not.toContain(stale)
    expect(stream.text).not.toContain(fx.secret)
  }

  function assertNoLeak(messages: Signal[], forbidden: string[]): void {
    const payload = JSON.stringify(messages)
    for (const marker of forbidden) expect(payload).not.toContain(marker)
  }

  it('replays the latest redacted stream when connecting to a running session', async () => {
    const project = await createProject()
    const sessionId = await startSession(project.id, fx.alpha.prompt)

    const watcher = await openLive()
    await waitForLatest(watcher, sessionId, fx.alpha.latest)
    await closeLive(watcher)

    const first = await openLive()
    const stream = await waitForLatest(first, sessionId, fx.alpha.latest)
    assertRedactedLatest(stream, sessionId, fx.alpha.latest, fx.alpha.stale)
    assertNoLeak(first.messages, [fx.alpha.prompt, fx.alpha.stale, fx.secret])
    expect(first.messages.some(message => message.type === 'event')).toBe(false)

    await stopSession(sessionId)
    await closeLive(first)

    const second = await openLive()
    await new Promise<void>(resolve => setTimeout(resolve, SETTLE_MS))
    expect(streamsOf(second.messages)).toEqual([])
    assertNoLeak(second.messages, [fx.alpha.prompt, fx.alpha.latest, fx.alpha.stale, fx.secret])
  }, 20000)

  it('replays simultaneous sessions after disconnect and keeps stopped output isolated', async () => {
    const project = await createProject()
    const alphaId = await startSession(project.id, fx.alpha.prompt)
    const betaId = await startSession(project.id, fx.beta.prompt)

    const watcher = await openLive()
    await waitForLatest(watcher, alphaId, fx.alpha.latest)
    await waitForLatest(watcher, betaId, fx.beta.latest)
    await closeLive(watcher)

    const left = await openLive()
    const right = await openLive()
    const leftAlpha = await waitForLatest(left, alphaId, fx.alpha.latest)
    const leftBeta = await waitForLatest(left, betaId, fx.beta.latest)
    const rightAlpha = await waitForLatest(right, alphaId, fx.alpha.latest)
    const rightBeta = await waitForLatest(right, betaId, fx.beta.latest)

    assertRedactedLatest(leftAlpha, alphaId, fx.alpha.latest, fx.alpha.stale)
    assertRedactedLatest(leftBeta, betaId, fx.beta.latest, fx.beta.stale)
    assertRedactedLatest(rightAlpha, alphaId, fx.alpha.latest, fx.alpha.stale)
    assertRedactedLatest(rightBeta, betaId, fx.beta.latest, fx.beta.stale)
    expect(leftAlpha.text).not.toContain(fx.beta.latest)
    expect(leftBeta.text).not.toContain(fx.alpha.latest)
    expect(rightAlpha.text).not.toContain(fx.beta.latest)
    expect(rightBeta.text).not.toContain(fx.alpha.latest)
    assertNoLeak(left.messages, [fx.alpha.prompt, fx.beta.prompt, fx.secret])
    assertNoLeak(right.messages, [fx.alpha.prompt, fx.beta.prompt, fx.secret])

    await closeLive(left)
    await closeLive(right)

    const reconnected = await openLive()
    const replayAlpha = await waitForLatest(reconnected, alphaId, fx.alpha.latest)
    const replayBeta = await waitForLatest(reconnected, betaId, fx.beta.latest)
    assertRedactedLatest(replayAlpha, alphaId, fx.alpha.latest, fx.alpha.stale)
    assertRedactedLatest(replayBeta, betaId, fx.beta.latest, fx.beta.stale)
    expect(replayAlpha.text).not.toContain(fx.beta.latest)
    expect(replayBeta.text).not.toContain(fx.alpha.latest)

    await stopSession(alphaId)
    await closeLive(reconnected)

    const afterStop = await openLive()
    const remaining = await waitForLatest(afterStop, betaId, fx.beta.latest)
    assertRedactedLatest(remaining, betaId, fx.beta.latest, fx.beta.stale)
    await new Promise<void>(resolve => setTimeout(resolve, SETTLE_MS))
    expect(streamsOf(afterStop.messages).every(stream => stream.sessionId === betaId)).toBe(true)
    expect(remaining.text).not.toContain(fx.alpha.latest)
    expect(remaining.text).not.toContain(fx.alpha.stale)
    assertNoLeak(afterStop.messages, [fx.alpha.prompt, fx.alpha.latest, fx.alpha.stale, fx.beta.prompt, fx.secret])
    expect(afterStop.messages.some(message => message.type === 'event')).toBe(false)

    await stopSession(betaId)
    await closeLive(afterStop)

    const idle = await openLive()
    await new Promise<void>(resolve => setTimeout(resolve, SETTLE_MS))
    expect(streamsOf(idle.messages)).toEqual([])
    assertNoLeak(idle.messages, [
      fx.alpha.prompt, fx.alpha.latest, fx.alpha.stale,
      fx.beta.prompt, fx.beta.latest, fx.beta.stale,
      fx.secret,
    ])
  }, 20000)
})
