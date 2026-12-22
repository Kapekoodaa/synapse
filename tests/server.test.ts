import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { serve } from '../apps/server/src/server'
import type { Project, Snapshot } from '../packages/shared/src/model'

it('exercises the local workspace server', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'synapse-'))
  const root = join(folder, 'project')
  const vault = join(root, 'vault')
  const secret = join(folder, 'secret.md')
  await mkdir(vault, { recursive: true })
  await writeFile(secret, 'keep-me')
  let live: Awaited<ReturnType<typeof serve>> | undefined
  const stop = async () => {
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
  try {
    live = await serve(folder, '', 0)
    expect((await call('/api/workspace', undefined, '')).status).toBe(401)
    expect((await call('/api/workspace', undefined, live.token, 'http://evil.test')).status).toBe(403)
    expect((await call('/api/providers/refresh', {}, '')).status).toBe(401)
    expect((await call('/api/providers/refresh', {path:secret})).status).toBe(400)
    const detected = await call('/api/providers/refresh', {})
    expect(detected.status).toBe(200)
    expect(detected.data).toEqual({codex:expect.any(Boolean), grok:expect.any(Boolean), opencode:expect.any(Boolean)})
    expect((await workspace()).providers).toEqual(detected.data)
    expect((await call('/api/projects', { name: '' })).status).toBe(400)
    for (const remotePath of ['relative', '/srv/\0demo', '/srv/demo\nextra', '/srv/demo\rextra']) {
      expect((await call('/api/projects', {name:'Remote', remote:'user@host', remotePath})).status).toBe(400)
    }
    const created = await call('/api/projects', { name: 'Demo', root, vault })
    expect(created.status).toBe(200)
    const project = created.data as Project
    const snap = await workspace()
    expect(snap.projects).toEqual(expect.arrayContaining([expect.objectContaining({ id: project.id, name: 'Demo' })]))
    expect(snap.notes.filter(n => n.projectId === project.id)).toEqual([])
    expect(snap.sessions).toEqual([])
    expect(snap.warnings).toEqual(expect.any(Array))
    expect(snap.positions).toEqual(expect.any(Object))
    expect(snap.providers).toEqual({
      codex: expect.any(Boolean),
      grok: expect.any(Boolean),
      opencode: expect.any(Boolean),
    })
    expect((await call('/api/notes', {
      projectId: project.id, kind: 'note', path: 'inbox/hello.md', body: 'unique-phrase',
    })).status).toBe(200)
    const note = (await workspace()).notes.find(n => n.path === 'inbox/hello.md')
    if (!note) throw new Error('note missing')
    expect(note.body).toBe('unique-phrase')
    const hits = await call('/api/search?q=' + encodeURIComponent('unique-phrase'))
    expect(hits.status).toBe(200)
    expect(hits.data).toContain(note.id)
    expect((await call('/api/notes/' + note.id, {
      revision: note.revision, body: 'updated-phrase', kind: 'note', done: false,
    })).status).toBe(200)
    expect((await call('/api/notes/' + note.id, {
      revision: note.revision, body: 'stale', kind: 'note', done: false,
    })).status).toBe(409)
    const current = (await workspace()).notes.find(n => n.id === note.id)
    if (!current) throw new Error('updated note missing')
    expect(current.body).toBe('updated-phrase')
    expect((await call('/api/notes/' + note.id + '/rename', {
      revision: current.revision, path: 'archive/deep/hello.md',
    })).status).toBe(200)
    expect((await workspace()).notes.find(n => n.id === note.id)?.path).toBe('archive/deep/hello.md')
    expect((await call('/api/notes', {
      projectId: project.id, kind: 'note', path: 'nope.txt', body: 'x',
    })).status).toBe(400)
    expect((await call('/api/notes', {
      projectId: project.id, kind: 'note', path: '../../secret.md', body: 'clobber',
    })).status).toBeGreaterThanOrEqual(400)
    expect(await readFile(secret, 'utf8')).toBe('keep-me')
    const previous = live.token
    await stop()
    live = await serve(folder, '', 0)
    expect((await call('/api/workspace', undefined, previous)).status).toBe(401)
    const restored = await workspace()
    expect(restored.projects.some(p => p.id === project.id)).toBe(true)
    const kept = restored.notes.find(n => n.id === note.id)
    if (!kept) throw new Error('persisted note missing')
    expect(kept.path).toBe('archive/deep/hello.md')
    expect(kept.body).toBe('updated-phrase')
    expect((await call('/api/notes/' + note.id + '/trash', { revision: kept.revision })).status).toBe(200)
    expect((await workspace()).notes.some(n => n.id === note.id)).toBe(false)
  } finally {
    await stop()
    await rm(folder, { recursive: true, force: true })
  }
})
