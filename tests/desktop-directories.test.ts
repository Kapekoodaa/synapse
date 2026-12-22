import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { PassThrough } from 'node:stream'
import { afterEach, describe, expect, it } from 'vitest'
import { acceptedDirectory, createDirectoryPicker, type DirectoryPicker } from '../apps/server/src/desktopDirectories'
import { serve } from '../apps/server/src/server'

type Live = Awaited<ReturnType<typeof serve>>
type PickMessage = { type: 'pickDirectory'; id: string; target: 'root' | 'vault' }

const temps: string[] = []
const pickers: DirectoryPicker[] = []
const servers: Live[] = []

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function errorText(data: unknown): string {
  return isRecord(data) && typeof data.error === 'string' ? data.error : ''
}

async function tempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  temps.push(dir)
  return dir
}

function transport(timeoutMs = 1000) {
  const input = new PassThrough()
  const output = new PassThrough()
  const picker = createDirectoryPicker({ input, output, timeoutMs })
  pickers.push(picker)
  const queued: string[] = []
  const waiters: Array<(line: string) => void> = []
  let buffer = ''
  output.on('data', chunk => {
    buffer += chunk.toString()
    for (;;) {
      const index = buffer.indexOf('\n')
      if (index < 0) return
      const line = buffer.slice(0, index)
      buffer = buffer.slice(index + 1)
      const waiter = waiters.shift()
      if (waiter) waiter(line)
      else queued.push(line)
    }
  })
  const readLine = () => new Promise<string>((resolveLine, reject) => {
    const queuedLine = queued.shift()
    if (queuedLine !== undefined) {
      resolveLine(queuedLine)
      return
    }
    const timer = setTimeout(() => reject(new Error('picker wrote no request')), 1000)
    waiters.push(line => {
      clearTimeout(timer)
      resolveLine(line)
    })
  })
  return { input, output, picker, readLine }
}

function parsePick(line: string): PickMessage {
  const value = JSON.parse(line) as unknown
  if (!isRecord(value) || value.type !== 'pickDirectory' || (value.target !== 'root' && value.target !== 'vault')) {
    throw new Error('picker request was not readable')
  }
  if (typeof value.id !== 'string' || !/^[0-9a-f]{32}$/.test(value.id)) {
    throw new Error('picker request id was invalid')
  }
  expect(Object.keys(value).sort()).toEqual(['id', 'target', 'type'])
  return { type: 'pickDirectory', id: value.id, target: value.target }
}

afterEach(async () => {
  for (const picker of pickers.splice(0)) picker.close()
  for (const live of servers.splice(0)) await live.close()
  await Promise.all(temps.splice(0).map(dir => rm(dir, { recursive: true, force: true })))
})

describe('desktop directory picker transport', () => {
  it('writes one pick request and accepts an existing local folder', async () => {
    const folder = await tempDir('synapse-pick-')
    const chosen = join(folder, 'project root')
    await mkdir(chosen)
    const channel = transport()
    const pending = channel.picker.pick('root')
    const request = parsePick(await channel.readLine())
    expect(request.target).toBe('root')
    channel.input.write(JSON.stringify({ type: 'directoryPicked', id: request.id, path: chosen }) + '\n')
    await expect(pending).resolves.toBe(resolve(chosen))
  })

  it('returns null when the chooser is cancelled', async () => {
    const channel = transport()
    const pending = channel.picker.pick('vault')
    const request = parsePick(await channel.readLine())
    expect(request.target).toBe('vault')
    channel.input.write(JSON.stringify({ type: 'directoryPicked', id: request.id, path: null }) + '\n')
    await expect(pending).resolves.toBeNull()
  })

  it('rejects a second request while one chooser is open', async () => {
    const channel = transport()
    const first = channel.picker.pick('root')
    const request = parsePick(await channel.readLine())
    await expect(channel.picker.pick('vault')).rejects.toThrow('A folder chooser is already open.')
    channel.input.write(JSON.stringify({ type: 'directoryPicked', id: request.id, path: null }) + '\n')
    await expect(first).resolves.toBeNull()
  })

  it('ignores mismatched and late replies', async () => {
    const folder = await tempDir('synapse-pick-late-')
    const channel = transport()
    const first = channel.picker.pick('root')
    const request = parsePick(await channel.readLine())
    channel.input.write(JSON.stringify({
      type: 'directoryPicked',
      id: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      path: folder,
    }) + '\n')
    channel.input.write('not-json\n')
    channel.input.write(JSON.stringify({ type: 'directoryPicked', id: request.id, path: folder }) + '\n')
    await expect(first).resolves.toBe(resolve(folder))
    channel.input.write(JSON.stringify({ type: 'directoryPicked', id: request.id, path: null }) + '\n')
    const second = channel.picker.pick('vault')
    const next = parsePick(await channel.readLine())
    expect(next.id).not.toBe(request.id)
    channel.input.write(JSON.stringify({ type: 'directoryPicked', id: request.id, path: folder }) + '\n')
    channel.input.write(JSON.stringify({ type: 'directoryPicked', id: next.id, path: null }) + '\n')
    await expect(second).resolves.toBeNull()
  })

  it('rejects unsupported, missing, and non-folder paths', async () => {
    const folder = await tempDir('synapse-pick-bad-')
    const file = join(folder, 'note.md')
    await writeFile(file, 'keep')
    const channel = transport()
    const cases = [
      'relative',
      file,
      join(folder, 'missing'),
      folder + '\\..\\' + 'x'.repeat(2048),
      process.platform === 'win32' ? '\\\\server\\share' : '/dev/null',
    ]
    for (const path of cases) {
      const pending = channel.picker.pick('root')
      const request = parsePick(await channel.readLine())
      channel.input.write(JSON.stringify({ type: 'directoryPicked', id: request.id, path }) + '\n')
      await expect(pending).rejects.toThrow('The selected folder is not available.')
    }
    expect(acceptedDirectory(folder)).toBe(resolve(folder))
    expect(acceptedDirectory(file)).toBeNull()
  })

  it('fails when the parent reports an error, the pipe ends, or the wait times out', async () => {
    const failed = transport()
    const errorPick = failed.picker.pick('root')
    const errorRequest = parsePick(await failed.readLine())
    failed.input.write(JSON.stringify({ type: 'directoryPicked', id: errorRequest.id, error: true }) + '\n')
    await expect(errorPick).rejects.toThrow('The folder chooser failed.')

    const ended = transport()
    const endedPick = ended.picker.pick('vault')
    parsePick(await ended.readLine())
    ended.input.end()
    await expect(endedPick).rejects.toThrow('The folder chooser closed.')
    await expect(ended.picker.pick('root')).rejects.toThrow('The folder chooser closed.')

    const timed = transport(40)
    const timedPick = timed.picker.pick('root')
    const timedRequest = parsePick(await timed.readLine())
    await expect(timedPick).rejects.toThrow('The folder chooser timed out.')
    timed.input.write(JSON.stringify({ type: 'directoryPicked', id: timedRequest.id, path: null }) + '\n')
    const next = timed.picker.pick('vault')
    const nextRequest = parsePick(await timed.readLine())
    timed.input.write(JSON.stringify({ type: 'directoryPicked', id: nextRequest.id, path: null }) + '\n')
    await expect(next).resolves.toBeNull()
  })
})

describe('POST /api/desktop/pick-directory', () => {
  async function start(picker?: DirectoryPicker) {
    const home = await tempDir('synapse-pick-api-')
    const live = await serve(home, '', 0, picker)
    servers.push(live)
    const call = async (path: string, body?: unknown, token?: string, origin?: string) => {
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
    return { live, call, home }
  }

  it('keeps the chooser unavailable in the browser server', async () => {
    const { call } = await start()
    const workspace = await call('/api/workspace')
    expect(workspace.status).toBe(200)
    expect(isRecord(workspace.data) && workspace.data.canPickDirectory).toBeFalsy()
    expect((await call('/api/desktop/pick-directory', { target: 'root' }, '')).status).toBe(401)
    const missing = await call('/api/desktop/pick-directory', { target: 'root' })
    expect(missing.status).toBe(400)
    expect(errorText(missing.data)).toBe('Folder chooser is unavailable.')
  })

  it('requires auth, a strict payload, and a matching origin', async () => {
    const channel = transport()
    const { live, call } = await start(channel.picker)
    expect((await call('/api/desktop/pick-directory', { target: 'root' }, '')).status).toBe(401)
    expect((await call('/api/desktop/pick-directory', { target: 'root' }, live.token, 'http://evil.test')).status).toBe(403)
    for (const body of [{}, { target: 'home' }, { target: 'root', path: 'C:\\Windows' }, { target: 'root', extra: true }]) {
      expect((await call('/api/desktop/pick-directory', body)).status).toBe(400)
    }
    const workspace = await call('/api/workspace')
    expect(isRecord(workspace.data) && workspace.data.canPickDirectory).toBe(true)
  })

  it('returns the chosen folder from the injected callback', async () => {
    const folder = await tempDir('synapse-pick-chosen-')
    const channel = transport()
    const { call } = await start(channel.picker)
    const pending = call('/api/desktop/pick-directory', { target: 'vault' })
    const request = parsePick(await channel.readLine())
    expect(request.target).toBe('vault')
    channel.input.write(JSON.stringify({ type: 'directoryPicked', id: request.id, path: folder }) + '\n')
    await expect(pending).resolves.toEqual({ status: 200, data: { path: resolve(folder) } })

    const cancelled = call('/api/desktop/pick-directory', { target: 'root' })
    const cancelRequest = parsePick(await channel.readLine())
    channel.input.write(JSON.stringify({ type: 'directoryPicked', id: cancelRequest.id, path: null }) + '\n')
    await expect(cancelled).resolves.toEqual({ status: 200, data: { path: null } })
  })
})
