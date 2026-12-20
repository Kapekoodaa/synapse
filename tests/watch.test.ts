import { WebSocket as WsClient } from 'ws'
import { tmpdir } from 'node:os'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { serve } from '../apps/server/src/server'
import type { DraftRecord, Preferences, Project, Snapshot } from '../packages/shared/src/model'

it('watches vault notes and persists drafts across restart', async () => {
  const temp=await mkdtemp(join(tmpdir(), 'synapse-watch-'))
  const folder=join(temp,'.local','share')
  const root = join(folder, 'project')
  const vault = join(root, 'vault')
  await mkdir(vault, { recursive: true })
  let live: Awaited<ReturnType<typeof serve>> | undefined
  let socket: WebSocket | undefined
  const stop = async () => {
    const currentSocket = socket
    socket = undefined
    if (currentSocket && currentSocket.readyState < 2) {
      await new Promise<void>((resolve) => {
        currentSocket.addEventListener('close', () => resolve(), { once: true })
        currentSocket.close()
      })
    }
    const current = live
    live = undefined
    if (current) await current.close()
  }
  const call = async (path: string, body?: unknown, token?: string, origin?: string) => {
    if (!live) throw new Error('server closed')
    const res = await fetch(live.origin + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        ...(token === '' ? {} : { authorization: 'Bearer ' + (token ?? live.token) }),
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        ...(origin ? { origin } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    return { status: res.status, data: await res.json() as unknown }
  }
  const workspace = async () => (await call('/api/workspace')).data as Snapshot
  const nextMessage = (peer: WebSocket) => new Promise<string>((resolve, reject) => {
    const onMessage = (event: MessageEvent) => {
      cleanup()
      resolve(String(event.data))
    }
    const onError = () => {
      cleanup()
      reject(new Error('websocket error'))
    }
    const cleanup = () => {
      peer.removeEventListener('message', onMessage)
      peer.removeEventListener('error', onError)
    }
    peer.addEventListener('message', onMessage)
    peer.addEventListener('error', onError)
  })
  try {
    live = await serve(folder, '', 0)
    expect((await call('/api/workspace', undefined, live.token, 'http://evil.test')).status).toBe(403)
    const denied = new WsClient(live.origin.replace('http:', 'ws:') + '/api/live')
    const status = await new Promise<number|undefined>((resolve,reject)=>{
      denied.once('unexpected-response',(_,res)=>{res.destroy();resolve(res.statusCode)})
      denied.once('open',()=>{denied.close();reject(new Error('Upgrade accepted without authorization'))})
      denied.once('error',reject)
    })
    expect(status).toBe(401)
    const created = await call('/api/projects', { name: 'Watch', root, vault })
    expect(created.status).toBe(200)
    const project = created.data as Project
    expect((await call('/api/notes', {
      projectId: project.id, kind: 'note', path: 'inbox/seed.md', body: 'seed',
    })).status).toBe(200)
    const seed = (await workspace()).notes.find(n => n.path === 'inbox/seed.md')
    if (!seed) throw new Error('seed note missing')
    const prefs: Preferences = {
      projectId: project.id,
      openId: seed.id,
      selected: seed.id,
      view: 'notes',
      reduceMotion: true,
      noGlow: false,
      inspector: true,
    }
    expect((await call('/api/preferences', prefs)).status).toBe(200)
    const draftBody = {
      version: '',
      draft: { revision: seed.revision, body: 'draft-body', kind: 'note' as const, done: false },
    }
    const saved=await call('/api/drafts/' + seed.id, draftBody)
    expect(saved.status).toBe(200)
    draftBody.version=(saved.data as DraftRecord).version
    expect(draftBody.version).toBeTruthy()
    socket = new WebSocket(live.origin.replace('http:', 'ws:') + '/api/live', live.token)
    const initial=nextMessage(socket)
    await new Promise<void>((resolve, reject) => {
      if (!socket) throw new Error('socket missing')
      socket.addEventListener('open', () => resolve(), { once: true })
      socket.addEventListener('error', () => reject(new Error('websocket open failed')), { once: true })
    })
    expect(JSON.parse(await initial)).toEqual({ type: 'update' })
    const update = nextMessage(socket)
    await writeFile(join(vault, 'external.md'), 'from-disk')
    await vi.waitFor(async () => {
      const snap = await workspace()
      expect(snap.notes.some(n => n.path === 'external.md' && n.body === 'from-disk')).toBe(true)
    }, { timeout: 8000, interval: 50 })
    expect(JSON.parse(await update)).toEqual({ type: 'update' })
    await mkdir(join(vault, '.hidden'), { recursive: true })
    await mkdir(join(vault, 'node_modules'), { recursive: true })
    await writeFile(join(vault, '.hidden', 'secret.md'), 'hidden')
    await writeFile(join(vault, 'node_modules', 'pkg.md'), 'pkg')
    await writeFile(join(vault, 'visible.md'), 'visible')
    await vi.waitFor(async () => {
      const snap = await workspace()
      expect(snap.notes.some(n => n.path === 'visible.md')).toBe(true)
    }, { timeout: 8000, interval: 50 })
    const after = await workspace()
    expect(after.notes.some(n => n.path.includes('.hidden') || n.path.includes('node_modules'))).toBe(false)
    await stop()
    live = await serve(folder, '', 0)
    expect((await workspace()).preferences).toEqual(prefs)
    expect((await call('/api/drafts/' + seed.id)).data as DraftRecord).toEqual(draftBody)
  } finally {
    await stop()
    await rm(temp, { recursive: true, force: true })
  }
}, 20000)
