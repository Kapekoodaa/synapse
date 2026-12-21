import { mkdtemp, mkdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import WebSocket from 'ws'
import { serve } from '../apps/server/src/server'
import type { Project, Signal } from '../packages/shared/src/model'

const fx = vi.hoisted(() => ({
  prompt: 'unique-user-prompt-xyz',
  secret: 'sk-partialreplaysecret99',
  stale: 'stale-partial-aaa',
  latest: 'latest-partial-bbb',
}))

vi.mock('../apps/server/src/cli', () => ({
  available: () => true,
  runCli: async (job: { hooks: { stream: (text: string) => void }; signal: AbortSignal }) => {
    job.hooks.stream(fx.stale)
    job.hooks.stream(fx.latest + ' ' + fx.secret)
    await new Promise<void>(resolve => {
      if (job.signal.aborted) resolve()
      else job.signal.addEventListener('abort', () => resolve(), { once: true })
    })
  },
}))

vi.mock('../apps/server/src/codex', () => ({
  runCodex: async () => undefined,
}))

const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))

it('replays the latest redacted stream when connecting to a running session', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'synapse-'))
  const root = join(folder, 'project')
  const vault = join(root, 'vault')
  await mkdir(vault, { recursive: true })
  let live: Awaited<ReturnType<typeof serve>> | undefined
  const sockets: WebSocket[] = []
  const stop = async () => {
    for (const socket of sockets) socket.close()
    sockets.length = 0
    const current = live
    live = undefined
    if (current) await current.close()
  }
  const openLive = async () => {
    if (!live) throw new Error('server closed')
    const socket = new WebSocket(live.origin.replace('http:', 'ws:') + '/api/live', live.token)
    sockets.push(socket)
    const messages: Signal[] = []
    socket.on('message', raw => { messages.push(JSON.parse(String(raw)) as Signal) })
    await new Promise<void>((resolve, reject) => {
      socket.once('open', () => resolve())
      socket.once('error', reject)
    })
    return messages
  }
  try {
    live = await serve(folder, '', 0)
    const call = async (path: string, body?: unknown) => {
      if (!live) throw new Error('server closed')
      const res = await fetch(live.origin + path, {
        method: body === undefined ? 'GET' : 'POST',
        headers: {
          authorization: 'Bearer ' + live.token,
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      })
      return { status: res.status, data: await res.json() as unknown }
    }
    const created = await call('/api/projects', { name: 'Demo', root, vault })
    expect(created.status).toBe(200)
    const project = created.data as Project
    const started = await call('/api/sessions', {
      projectId: project.id, provider: 'grok', model: '', writable: false,
      prompt: fx.prompt, context: [],
    })
    expect(started.status).toBe(200)
    const session = started.data as { id: string }
    await sleep(250)
    const first = await openLive()
    const until = Date.now() + 2000
    while (!first.some(m => m.type === 'stream') && Date.now() < until) await sleep(20)
    await sleep(50)
    const stream = first.find(m => m.type === 'stream')
    if (!stream || stream.type !== 'stream') throw new Error('missing stream')
    expect(stream.sessionId).toBe(session.id)
    expect(stream.text).toContain(fx.latest)
    expect(stream.text).not.toContain(fx.stale)
    expect(stream.text).not.toContain(fx.secret)
    expect(JSON.stringify(first)).not.toContain(fx.prompt)
    expect(first.some(m => m.type === 'event')).toBe(false)
    expect((await call('/api/sessions/' + session.id + '/stop', {})).status).toBe(200)
    await sleep(50)
    const second = await openLive()
    await sleep(250)
    expect(second.some(m => m.type === 'stream')).toBe(false)
    expect(JSON.stringify(second)).not.toContain(fx.prompt)
  } finally {
    await stop()
    await rm(folder, { recursive: true, force: true })
  }
})
