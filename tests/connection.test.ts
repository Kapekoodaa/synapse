import { randomBytes } from 'node:crypto'
import { mkdtemp, mkdir, rm } from 'node:fs/promises'
import { request } from 'node:http'
import { connect, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { WebSocket } from 'ws'
import { serve } from '../apps/server/src/server'

type Live = Awaited<ReturnType<typeof serve>>

function liveUrl(origin: string): string {
  return origin.replace('http:', 'ws:') + '/api/live'
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function isUpdate(value: unknown): boolean {
  return isRecord(value) && value.type === 'update'
}

function parseJson(text: string): unknown {
  return JSON.parse(text) as unknown
}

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

async function http(
  origin: string,
  path: string,
  headers: Record<string, string>,
  body?: unknown,
): Promise<{ status: number; data: unknown }> {
  const url = new URL(origin)
  const payload = body === undefined ? undefined : JSON.stringify(body)
  return await new Promise((resolve, reject) => {
    const req = request({
      hostname: url.hostname,
      port: url.port,
      path,
      method: payload === undefined ? 'GET' : 'POST',
      headers: {
        host: url.host,
        ...headers,
        ...(payload === undefined ? {} : {
          'content-type': 'application/json',
          'content-length': String(Buffer.byteLength(payload)),
        }),
      },
    }, res => {
      const chunks: Buffer[] = []
      res.on('data', (chunk: Buffer | string) => {
        chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk)
      })
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8')
        resolve({ status: res.statusCode ?? 0, data: text ? parseJson(text) : null })
      })
    })
    req.on('error', reject)
    if (payload !== undefined) req.write(payload)
    req.end()
  })
}

async function handshake(
  origin: string,
  headers: Record<string, string>,
): Promise<{ status: number; socket: Socket }> {
  const url = new URL(origin)
  const socket = connect({ host: url.hostname, port: Number(url.port) })
  await withTimeout(new Promise<void>((resolve, reject) => {
    socket.once('connect', () => resolve())
    socket.once('error', reject)
  }), 5000, 'tcp connect timed out')
  const key = randomBytes(16).toString('base64')
  const lines = [
    'GET /api/live HTTP/1.1',
    'Host: ' + (headers.host ?? url.host),
    'Upgrade: websocket',
    'Connection: Upgrade',
    'Sec-WebSocket-Version: 13',
    'Sec-WebSocket-Key: ' + key,
  ]
  for (const [name, value] of Object.entries(headers)) {
    if (name.toLowerCase() === 'host') continue
    lines.push(name + ': ' + value)
  }
  socket.write(lines.join('\r\n') + '\r\n\r\n')
  const status = await withTimeout(new Promise<number>((resolve, reject) => {
    let buffer = ''
    const onData = (chunk: Buffer | string) => {
      buffer += typeof chunk === 'string' ? chunk : chunk.toString('utf8')
      const split = buffer.indexOf('\r\n\r\n')
      if (split === -1) return
      socket.off('data', onData)
      const match = /^HTTP\/1\.\d\s+(\d+)/.exec(buffer)
      resolve(match ? Number(match[1]) : 0)
    }
    socket.on('data', onData)
    socket.once('error', reject)
    socket.once('close', () => reject(new Error('upgrade socket closed')))
  }), 5000, 'websocket handshake timed out')
  return { status, socket }
}

function openSocket(
  url: string,
  options: { protocol?: string; headers?: Record<string, string>; origin?: string },
): Promise<WebSocket> {
  const socket = options.protocol
    ? new WebSocket(url, options.protocol, { headers: options.headers, origin: options.origin })
    : new WebSocket(url, { headers: options.headers, origin: options.origin })
  return withTimeout(new Promise<WebSocket>((resolve, reject) => {
    // The server can deliver the first update in the same frame as the handshake.
    socket.once('open', () => {
      nextMessage(socket).then(message => {
        if (isUpdate(message)) resolve(socket)
        else reject(new Error('Expected initial workspace update'))
      }, reject)
    })
    socket.once('error', reject)
    socket.once('unexpected-response', (_req, res) => {
      res.resume()
      reject(new Error('websocket rejected with ' + String(res.statusCode)))
    })
  }), 5000, 'websocket open timed out')
}

function nextMessage(socket: WebSocket): Promise<unknown> {
  return withTimeout(new Promise((resolve, reject) => {
    socket.once('message', data => {
      try {
        resolve(parseJson(String(data)))
      } catch (error) {
        reject(error instanceof Error ? error : new Error('invalid websocket payload'))
      }
    })
    socket.once('error', reject)
    socket.once('close', () => reject(new Error('websocket closed before message')))
  }), 5000, 'websocket message timed out')
}

function closed(socket: WebSocket): Promise<void> {
  if (socket.readyState === WebSocket.CLOSED) return Promise.resolve()
  return withTimeout(new Promise(resolve => socket.once('close', () => resolve())), 5000, 'websocket close timed out')
}

describe('local profile connections', () => {
  let folder = ''
  let live: Live | undefined

  beforeEach(async () => {
    folder = await mkdtemp(join(tmpdir(), 'synapse-'))
    live = await serve(folder, '', 0)
  })

  afterEach(async () => {
    const current = live
    live = undefined
    if (current) await current.close()
    if (folder) await rm(folder, { recursive: true, force: true })
  })

  function server(): Live {
    if (!live) throw new Error('server closed')
    return live
  }

  it('allows a browser profile connection from the printed origin', async () => {
    const current = server()
    const result = await http(current.origin, '/api/workspace', {
      authorization: 'Bearer ' + current.token,
      origin: current.origin,
    })
    expect(result.status).toBe(200)
    expect(isRecord(result.data) && Array.isArray(result.data.projects)).toBe(true)
  })

  it('allows a desktop profile connection that omits the Origin header', async () => {
    const current = server()
    const result = await http(current.origin, '/api/workspace', {
      authorization: 'Bearer ' + current.token,
    })
    expect(result.status).toBe(200)
    expect(isRecord(result.data) && Array.isArray(result.data.projects)).toBe(true)
  })

  it('rejects requests whose Host or Origin does not match the printed origin', async () => {
    const current = server()
    const url = new URL(current.origin)
    const wrongHost = await http(current.origin, '/api/workspace', {
      host: 'localhost:' + url.port,
      authorization: 'Bearer ' + current.token,
    })
    expect(wrongHost.status).toBe(403)
    expect(wrongHost.data).toEqual({ error: 'Invalid origin' })

    const wrongOrigin = await http(current.origin, '/api/workspace', {
      authorization: 'Bearer ' + current.token,
      origin: current.origin.replace('127.0.0.1', 'localhost'),
    })
    expect(wrongOrigin.status).toBe(403)
    expect(wrongOrigin.data).toEqual({ error: 'Invalid origin' })
  })

  it('accepts a browser websocket handshake that presents the profile token as the protocol', async () => {
    const current = server()
    const accepted = await handshake(current.origin, {
      origin: current.origin,
      'sec-websocket-protocol': current.token,
    })
    try {
      expect(accepted.status).toBe(101)
    } finally {
      accepted.socket.destroy()
    }
  })

  it('streams workspace updates to an authenticated desktop websocket', async () => {
    const current = server()
    const socket = await openSocket(liveUrl(current.origin), {
      headers: { authorization: 'Bearer ' + current.token },
    })
    try {
      expect(socket.readyState).toBe(WebSocket.OPEN)
      const root = join(folder, 'project')
      const vault = join(root, 'vault')
      await mkdir(vault, { recursive: true })
      const pending = nextMessage(socket)
      const created = await http(current.origin, '/api/projects', {
        authorization: 'Bearer ' + current.token,
      }, { name: 'Live', root, vault })
      expect(created.status).toBe(200)
      expect(isRecord(created.data) && created.data.name === 'Live').toBe(true)
      expect(isUpdate(await pending)).toBe(true)
    } finally {
      socket.close()
      await closed(socket)
    }
  })

  it('streams the initial update to a browser websocket authenticated by protocol', async () => {
    const current = server()
    const socket = await openSocket(liveUrl(current.origin), {
      protocol: current.token,
      origin: current.origin,
    })
    try {
      expect(socket.readyState).toBe(WebSocket.OPEN)
    } finally {
      socket.close()
      await closed(socket)
    }
  })

  it('rejects websocket upgrades from a foreign origin or without the profile token', async () => {
    const current = server()
    const foreign = await handshake(current.origin, {
      origin: 'http://evil.test',
      'sec-websocket-protocol': current.token,
    })
    try {
      expect(foreign.status).toBe(403)
    } finally {
      foreign.socket.destroy()
    }

    const missing = await handshake(current.origin, {
      origin: current.origin,
    })
    try {
      expect(missing.status).toBe(401)
    } finally {
      missing.socket.destroy()
    }

    await expect(openSocket(liveUrl(current.origin), {
      protocol: current.token,
      origin: 'http://evil.test',
    })).rejects.toThrow()
    await expect(openSocket(liveUrl(current.origin), {
      origin: current.origin,
    })).rejects.toThrow()
  })

  it('closes live peers and leftover upgrade sockets without hanging', async () => {
    const current = server()
    const socket = await openSocket(liveUrl(current.origin), {
      headers: { authorization: 'Bearer ' + current.token },
    })
    expect(socket.readyState).toBe(WebSocket.OPEN)

    const leftover = await handshake(current.origin, {
      origin: current.origin,
    })
    expect(leftover.status).toBe(401)

    const peerClosed = closed(socket)
    live = undefined
    await withTimeout(current.close(), 5000, 'server close timed out')
    await peerClosed
    leftover.socket.destroy()

    await expect(http(current.origin, '/api/workspace', {
      authorization: 'Bearer ' + current.token,
    })).rejects.toThrow()
  })
})
