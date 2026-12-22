import {spawn} from 'node:child_process'
import {mkdir, mkdtemp, rm, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {afterEach, beforeEach, describe, expect, it} from 'vitest'
import {serve} from '../apps/server/src/server'
import type {Project} from '../packages/shared/src/model'

const FILE = 'src dir/hello 源.ts'
const STAGED = [
  'STAGED-LINE-1',
  'STAGED-LINE-2 keep',
  'STAGED-LINE-3 pick',
  'STAGED-LINE-4',
].join('\n') + '\n'
const DISK = 'DISK-ONLY-UNSTAGED\nDISK-ONLY-UNSTAGED-2\n'
const UNTRACKED = 'UNTRACKED-ONLY\n'
const OTHER = 'OTHER-REPO-BYTES\n'

type Live = Awaited<ReturnType<typeof serve>>
type CallResult = {status: number; data: unknown}

const temps: string[] = []

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function errorText(data: unknown): string {
  return isRecord(data) && typeof data.error === 'string' ? data.error : ''
}

function listedFiles(data: unknown): string[] {
  if (!isRecord(data) || !Array.isArray(data.files) || data.files.some(file => typeof file !== 'string')) {
    throw new Error('file list was not readable')
  }
  return data.files as string[]
}

function fileText(data: unknown): {path: string; text: string} {
  if (!isRecord(data) || typeof data.path !== 'string' || typeof data.text !== 'string') {
    throw new Error('file text was not readable')
  }
  return {path: data.path, text: data.text}
}

function runGit(cwd: string, args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn('git', args, {
      cwd,
      stdio: 'ignore',
      windowsHide: true,
      env: {...process.env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0'},
    })
    child.on('error', reject)
    child.on('close', code => {
      if (code === 0) resolve()
      else reject(new Error('git ' + args.join(' ') + ' exited ' + String(code)))
    })
  })
}

async function tempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  temps.push(dir)
  return dir
}

async function initRepo(): Promise<string> {
  const dir = await tempDir('synapse-code-repo-')
  await runGit(dir, ['init', '-q'])
  await runGit(dir, ['config', 'core.quotepath', 'false'])
  return dir
}

async function stageSource(repo: string, path: string, text: string): Promise<void> {
  const full = join(repo, ...path.split('/'))
  await mkdir(join(full, '..'), {recursive: true})
  await writeFile(full, text)
  await runGit(repo, ['add', '--', path])
}

describe('GET and POST /api/code/:id', () => {
  let home = ''
  let repo = ''
  let other = ''
  let live: Live | undefined
  let project: Project

  beforeEach(async () => {
    home = await tempDir('synapse-code-api-')
    repo = await initRepo()
    other = await initRepo()
    await stageSource(repo, FILE, STAGED)
    await writeFile(join(repo, ...FILE.split('/')), DISK)
    await writeFile(join(repo, 'fresh.ts'), UNTRACKED)
    await stageSource(other, 'secret.ts', OTHER)
    const vault = join(home, 'vault')
    await mkdir(vault, {recursive: true})
    live = await serve(home, '', 0)
    const created = await call('/api/projects', {
      name: 'Source',
      root: repo,
      vault,
    })
    expect(created.status).toBe(200)
    project = created.data as Project
  })

  afterEach(async () => {
    const current = live
    live = undefined
    if (current) await current.close()
    await Promise.all(temps.splice(0).map(dir => rm(dir, {recursive: true, force: true})))
  })

  function server(): Live {
    if (!live) throw new Error('server closed')
    return live
  }

  async function call(
    path: string,
    body?: unknown,
    token?: string,
    origin?: string,
  ): Promise<CallResult> {
    const current = server()
    const res = await fetch(current.origin + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        ...(token === '' ? {} : {authorization: 'Bearer ' + (token ?? current.token)}),
        ...(body === undefined ? {} : {'content-type': 'application/json'}),
        ...(origin ? {origin} : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    return {status: res.status, data: await res.json() as unknown}
  }

  function codePath(id = project.id): string {
    return '/api/code/' + encodeURIComponent(id)
  }

  function expectDenied(result: CallResult, status: number, leaked: string[]): void {
    expect(result.status).toBe(status)
    const message = errorText(result.data)
    expect(message.length).toBeGreaterThan(0)
    const blob = JSON.stringify(result.data)
    for (const value of leaked) {
      expect(message).not.toContain(value)
      expect(blob).not.toContain(value)
    }
    expect(blob).not.toContain(STAGED)
    expect(blob).not.toContain(DISK)
    expect(blob).not.toContain(UNTRACKED)
    expect(blob).not.toContain(OTHER)
  }

  it('lists and reads the staged Git index from the server project', async () => {
    const listed = await call(codePath())
    expect(listed.status).toBe(200)
    expect(listedFiles(listed.data)).toEqual([FILE])
    expect(listedFiles(listed.data)).not.toContain('fresh.ts')
    expect(listedFiles(listed.data)).not.toContain('secret.ts')

    const read = await call(codePath(), {path: FILE})
    expect(read.status).toBe(200)
    expect(fileText(read.data)).toEqual({path: FILE, text: STAGED})
    expect(fileText(read.data).text).not.toContain('DISK-ONLY-UNSTAGED')
    expect(fileText(read.data).text).not.toContain('UNTRACKED-ONLY')
  })

  it('ignores client query fields and still resolves the project on the server', async () => {
    const listed = await call(codePath() + '?root=' + encodeURIComponent(other) + '&path=' + encodeURIComponent('secret.ts'))
    expect(listed.status).toBe(200)
    expect(listedFiles(listed.data)).toEqual([FILE])
    expect(JSON.stringify(listed.data)).not.toContain(OTHER)
    expect(JSON.stringify(listed.data)).not.toContain(other)
  })

  it('requires auth and rejects a foreign origin', async () => {
    expectDenied(await call(codePath(), undefined, ''), 401, [repo, FILE, server().token])
    expectDenied(await call(codePath(), {path: FILE}, ''), 401, [repo, FILE, server().token])
    expectDenied(await call(codePath(), undefined, server().token, 'http://evil.test'), 403, [repo, FILE])
    expectDenied(await call(codePath(), {path: FILE}, server().token, 'http://evil.test'), 403, [repo, FILE])
  })

  it('rejects an unknown project and a client-supplied filesystem id', async () => {
    expectDenied(await call('/api/code/missing-project'), 400, [repo, FILE])
    expectDenied(await call('/api/code/missing-project', {path: FILE}), 400, [repo, FILE])
    expectDenied(await call('/api/code/' + encodeURIComponent(repo)), 400, [repo, FILE])
    expectDenied(await call('/api/code/' + encodeURIComponent(repo), {path: FILE}), 400, [repo, FILE])
  })

  it('rejects hostile paths and extra POST fields', async () => {
    const hostile = [
      {path: '../secret.ts'},
      {path: FILE, root: other},
      {path: FILE, extra: true},
      {path: join(repo, ...FILE.split('/'))},
      {path: FILE.replace(/\//g, '\\')},
      {path: 'fresh.ts'},
      {path: ''},
      {root: repo},
      ['path', FILE],
    ]
    for (const body of hostile) {
      expectDenied(await call(codePath(), body), 400, [repo, other, FILE, 'secret.ts'])
    }
  })

  it('rejects source browsing for a remote project', async () => {
    const created = await call('/api/projects', {
      name: 'Remote',
      remote: 'user@host',
      remotePath: '/srv/demo',
    })
    expect(created.status).toBe(200)
    const remote = created.data as Project
    expectDenied(await call(codePath(remote.id)), 400, [repo, remote.root, FILE])
    expectDenied(await call(codePath(remote.id), {path: FILE}), 400, [repo, remote.root, FILE])
    expect(errorText((await call(codePath(remote.id))).data)).toMatch(/local projects only/i)
  })
})
