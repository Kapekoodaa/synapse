import { randomBytes } from 'node:crypto'
import { statSync } from 'node:fs'
import { resolve } from 'node:path'
import { createInterface } from 'node:readline'
import type { Readable, Writable } from 'node:stream'
import { z } from 'zod'

const MAX_PATH = 2048
const MAX_LINE = 4096
const DEFAULT_TIMEOUT_MS = 300_000
const ID = /^[0-9a-f]{32}$/

export type DirectoryTarget = 'root' | 'vault'

export type DirectoryPicker = {
  pick(target: DirectoryTarget): Promise<string | null>
  close(): void
}

type Pending = {
  id: string
  resolve: (path: string | null) => void
  reject: (error: Error) => void
  timer: ReturnType<typeof setTimeout>
}

const replyId = z.string().regex(ID)
const pickedPath = z.strictObject({
  type: z.literal('directoryPicked'),
  id: replyId,
  path: z.string().max(MAX_PATH).nullable(),
})
const pickedError = z.strictObject({
  type: z.literal('directoryPicked'),
  id: replyId,
  error: z.literal(true),
})
const pickedReply = z.union([pickedPath, pickedError])

function unsupportedPath(path: string): boolean {
  if (path.startsWith('\\\\') || path.startsWith('//') || path.startsWith('\\')) return true
  if (process.platform !== 'win32' && (path === '/dev' || path.startsWith('/dev/'))) return true
  return false
}

function localAbsolute(path: string): boolean {
  if (process.platform === 'win32') return /^[A-Za-z]:[\\/]/.test(path)
  return path.startsWith('/')
}

export function acceptedDirectory(value: unknown): string | null {
  if (typeof value !== 'string') return null
  if (!value || value.length > MAX_PATH || /[\0-\x1f\x7f]/.test(value)) return null
  if (!localAbsolute(value) || unsupportedPath(value)) return null
  const path = resolve(value)
  if (!path || path.length > MAX_PATH || !localAbsolute(path) || unsupportedPath(path)) return null
  try {
    if (!statSync(path).isDirectory()) return null
  } catch {
    return null
  }
  return path
}

function writeLine(output: Writable, payload: unknown): void {
  if (output.writableEnded || output.destroyed) throw new Error('The folder chooser closed.')
  output.write(JSON.stringify(payload) + '\n')
}

export function createDirectoryPicker(options: {
  input: Readable
  output: Writable
  timeoutMs?: number
}): DirectoryPicker {
  const timeoutMs = options.timeoutMs && options.timeoutMs > 0 ? options.timeoutMs : DEFAULT_TIMEOUT_MS
  const lines = createInterface({ input: options.input, crlfDelay: Infinity, terminal: false })
  let pending: Pending | undefined
  let closed = false

  const settle = (error?: Error, path?: string | null) => {
    const current = pending
    if (!current) return
    pending = undefined
    clearTimeout(current.timer)
    if (error) current.reject(error)
    else current.resolve(path ?? null)
  }

  const end = () => {
    closed = true
    settle(new Error('The folder chooser closed.'))
  }

  const onLine = (line: string) => {
    if (closed || !pending) return
    if (!line) return
    if (line.length > MAX_LINE) {
      settle(new Error('The selected folder is not available.'))
      return
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(line) as unknown
    } catch {
      return
    }
    if (!parsed || typeof parsed !== 'object' || !('id' in parsed) || parsed.id !== pending.id) return
    const picked = pickedReply.safeParse(parsed)
    if (!picked.success) {
      settle(new Error('The selected folder is not available.'))
      return
    }
    const reply = picked.data
    if ('error' in reply) {
      settle(new Error('The folder chooser failed.'))
      return
    }
    if (reply.path === null) {
      settle(undefined, null)
      return
    }
    const path = acceptedDirectory(reply.path)
    if (!path) {
      settle(new Error('The selected folder is not available.'))
      return
    }
    settle(undefined, path)
  }

  lines.on('line', onLine)
  lines.on('error', end)
  lines.on('close', end)
  options.input.on('end', end)
  options.input.on('close', end)
  options.input.on('error', end)
  options.output.on('error', end)
  if (options.input.readableEnded || options.input.destroyed) end()
  else options.input.resume()

  return {
    pick(target) {
      if (target !== 'root' && target !== 'vault') return Promise.reject(new Error('Folder chooser is unavailable.'))
      if (closed) return Promise.reject(new Error('The folder chooser closed.'))
      if (pending) return Promise.reject(new Error('A folder chooser is already open.'))
      const id = randomBytes(16).toString('hex')
      return new Promise<string | null>((resolvePick, rejectPick) => {
        const timer = setTimeout(() => settle(new Error('The folder chooser timed out.')), timeoutMs)
        pending = { id, resolve: resolvePick, reject: rejectPick, timer }
        try {
          writeLine(options.output, { type: 'pickDirectory', id, target })
        } catch {
          settle(new Error('The folder chooser closed.'))
        }
      })
    },
    close() {
      end()
      lines.removeListener('line', onLine)
      lines.close()
      options.input.removeListener('end', end)
      options.input.removeListener('close', end)
      options.input.removeListener('error', end)
      options.output.removeListener('error', end)
    },
  }
}
