import { createHash, randomBytes } from 'node:crypto'
import {
  chmodSync,
  closeSync,
  fsyncSync,
  realpathSync,
  linkSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { dirname, join, resolve, sep } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import type { Project } from '../../../packages/shared/src/model'

export const MAX_FILE = 1024 * 1024
export const MAX_TOTAL = 20 * 1024 * 1024
export const MAX_FILES = 10000

export class Conflict extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'Conflict'
  }
}

export class BusyNoteMove extends Conflict {
  constructor() { super('The note is in use. Close it in the other app and try again.') }
}

function errno(err: unknown): string | undefined {
  if (typeof err === 'object' && err !== null && 'code' in err) {
    const code = (err as { code: unknown }).code
    if (typeof code === 'string') return code
  }
  return undefined
}

export function bodyHash(body: string): string {
  return createHash('sha256').update(body, 'utf8').digest('hex')
}

function decode(buf: Buffer): string | null {
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(buf)
  } catch {
    return null
  }
}

function vaultRoot(project: Project): string {
  const path = resolve(project.vault)
  if (realpathSync(path) !== path || !lstatSync(path).isDirectory()) {
    throw new Conflict('The vault moved or was replaced. Check its location before saving.')
  }
  return path
}

function lstatOrNull(path: string): import("node:fs").Stats | null {
  try {
    return lstatSync(path)
  } catch (err) {
    if (errno(err) === 'ENOENT') return null
    throw err
  }
}

function assertInside(vault: string, full: string): void {
  const resolved = resolve(full)
  const prefix = vault.endsWith(sep) ? vault : vault + sep
  if (!resolved.startsWith(prefix)) throw new Error(`path escapes vault: ${full}`)
}

function partsOf(path: string): string[] {
  if (
    path.length === 0 ||
    path.includes('\0') ||
    path.includes('\\') ||
    path.startsWith('/') ||
    /^[A-Za-z]:/.test(path)
  ) {
    throw new Error(`invalid path: ${path}`)
  }
  const parts = path.split('/')
  if (process.platform === 'win32' && parts.some(part =>
    /[<>:"|?*]|[. ]$/.test(part) || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(part)
  )) throw new Error('Invalid Windows file name.')
  if (parts.some((part) => part.length === 0 || part === '.' || part === '..' || part === 'node_modules' || part.startsWith('.'))) {
    throw new Error(`invalid path: ${path}`)
  }
  const base = parts[parts.length - 1]
  if (base === undefined || !base.toLowerCase().endsWith('.md')) throw new Error(`invalid path: ${path}`)
  return parts
}

function walkNote(project: Project, path: string, missingOk: boolean): string {
  const vault = vaultRoot(project)
  const parts = partsOf(path)
  let current = vault
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i]
    if (part === undefined) throw new Error(`invalid path: ${path}`)
    current = join(current, part)
    const st = lstatOrNull(current)
    if (st === null) {
      if (!missingOk) throw new Conflict(`missing: ${path}`)
      current = join(vault, ...parts)
      assertInside(vault, current)
      return current
    }
    if (st.isSymbolicLink()) throw new Error(`symlink component: ${path}`)
    if (i < parts.length - 1 && !st.isDirectory()) throw new Error(`not a directory: ${path}`)
    if (i === parts.length - 1 && !st.isFile()) throw new Error(`not a file: ${path}`)
  }
  assertInside(vault, current)
  return current
}

function readRegular(full: string): { body: string; revision: string; mode: number } {
  const st = lstatSync(full)
  if (st.isSymbolicLink() || !st.isFile()) throw new Error(`not a regular file: ${full}`)
  if (st.size > MAX_FILE) throw new Conflict('This note is larger than 1 MiB.')
  const body = decode(readFileSync(full))
  if (body === null) throw new Error(`non-utf8 file: ${full}`)
  return { body, revision: bodyHash(body), mode: st.mode & 0o777 }
}

export function currentBodyHash(project: Project, path: string): string {
  return readRegular(walkNote(project, path, false)).revision
}

// A Windows reader can briefly block replacement of a just-created file.
export function isBusyReplacement(error: unknown): boolean {
  if (!error || typeof error !== 'object' || !('syscall' in error) || error.syscall !== 'rename') return false
  const code = errno(error)
  return code === 'EBUSY' || (process.platform === 'win32' && (code === 'EPERM' || code === 'EACCES'))
}

export const replacementDelays = [15, 40, 100, 250, 500, 1000] as const

// Retry only a failed atomic rename, never a partial multi-file operation.
// Re-enter the complete save so the editor revision and disk are checked again.
export async function saveWithRetry<T>(save: () => T): Promise<T> {
  for (const ms of replacementDelays) {
    try { return save() } catch (error) {
      if (!isBusyReplacement(error)) throw error
      await delay(ms)
    }
  }
  return save()
}

function atomicWrite(full: string, body: string, mode: number, expected: string | null): void {
  mkdirSync(dirname(full), { recursive: true })
  const tmp = join(dirname(full), `.tmp-${randomBytes(16).toString('hex')}`)
  let fd: number | undefined
  try {
    fd = openSync(tmp, 'wx', mode)
    writeFileSync(fd, body)
    fsyncSync(fd)
    closeSync(fd)
    fd = undefined
    chmodSync(tmp, mode)
    if (expected === null) {
      try {
        linkSync(tmp, full)
      } catch (err) {
        if (errno(err) === 'EEXIST') throw new Conflict(`exists: ${full}`)
        throw err
      }
      unlinkSync(tmp)
    } else {
      if (readRegular(full).revision !== expected) throw new Conflict("The note changed during save.")
      renameSync(tmp, full)
    }
  } catch (err) {
    if (fd !== undefined) closeSync(fd)
    try {
      unlinkSync(tmp)
    } catch {
      /* temp may already be gone */
    }
    throw err
  }
}

function moveExclusive(from: string, to: string): void {
  mkdirSync(dirname(to), { recursive: true })
  try {
    linkSync(from, to)
  } catch (err) {
    if (errno(err) === 'EEXIST') throw new Conflict(`exists: ${to}`)
    throw err
  }
  try { unlinkSync(from) } catch (error) {
    // A failed unlink must not leave two live paths for the same note.
    // Never remove a destination another writer has already replaced.
    const source = lstatOrNull(from)
    const linked = lstatOrNull(to)
    if (source && linked && source.dev === linked.dev && source.ino === linked.ino) unlinkSync(to)
    throw error
  }
}

export function readVault(project: Project): {
  files: { path: string; body: string; revision: string; updated: number }[]
  warnings: string[]
} {
  let vault: string
  try { vault = vaultRoot(project) } catch {
    return { files: [], warnings: ['unreadable: .'] }
  }
  const files: { path: string; body: string; revision: string; updated: number }[] = []
  const warnings: string[] = []
  let total = 0

  const walk = (dir: string, prefix: string): void => {
    let names: string[]
    try {
      names = readdirSync(dir)
    } catch {
      warnings.push(`unreadable: ${prefix || '.'}`)
      return
    }
    names.sort()
    for (const name of names) {
      if (name.startsWith('.') || name === 'node_modules') continue
      const full = join(dir, name)
      const rel = prefix === '' ? name : `${prefix}/${name}`
      const st = lstatOrNull(full)
      if (st === null) {
        warnings.push(`unreadable: ${rel}`)
        continue
      }
      if (st.isSymbolicLink()) {
        warnings.push(`skipped symlink: ${rel}`)
        continue
      }
      if (st.isDirectory()) {
        if (name.startsWith('.') || name === 'node_modules') continue
        walk(full, rel)
        continue
      }
      if (!st.isFile() || !name.toLowerCase().endsWith('.md') || name.startsWith('.')) continue
      try { partsOf(rel) } catch { warnings.push('skipped (invalid name): ' + rel); continue }
      if (files.length >= MAX_FILES) {
        warnings.push(`skipped (file limit): ${rel}`)
        continue
      }
      if (st.size > MAX_FILE) {
        warnings.push(`skipped (too large): ${rel}`)
        continue
      }
      if (total + st.size > MAX_TOTAL) {
        warnings.push(`skipped (vault size limit): ${rel}`)
        continue
      }
      let buf: Buffer
      try {
        buf = readFileSync(full)
      } catch {
        warnings.push(`unreadable: ${rel}`)
        continue
      }
      if (buf.length > MAX_FILE) {
        warnings.push(`skipped (too large): ${rel}`)
        continue
      }
      const body = decode(buf)
      if (body === null) {
        warnings.push(`skipped (non-utf8): ${rel}`)
        continue
      }
      files.push({ path: rel, body, revision: bodyHash(body), updated: st.mtimeMs })
      total += buf.length
    }
  }

  walk(vault, '')
  files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
  return { files, warnings }
}

const retryDelays = [8, 24, 64] as const
const pauseCell = new Int32Array(new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT))

type ReplacementBudget = { remainingMs: number }

// Share the allowance across every file in a rename. Rollback gets its own
// allowance even if a busy destination used up the forward write budget.
export function replacementBudget(): ReplacementBudget {
  return {remainingMs: retryDelays.reduce((sum, ms) => sum + ms, 0)}
}

export function writeNote(
  project: Project, path: string, body: string, expected: string | null,
  budget: ReplacementBudget | 'once' = replacementBudget(),
): number {
  if (Buffer.byteLength(body) > MAX_FILE) throw new Error("Notes are limited to 1 MiB each.")
  for (let attempt = 0; ; attempt++) {
    try {
      return writeOnce(project, path, body, expected)
    } catch (error) {
      const gap = retryDelays[attempt]
      if (budget === 'once' || gap === undefined || expected === null || !isBusyReplacement(error)) throw error
      // Another request must not run inside a partially applied synchronous
      // transaction. Give short Windows reader locks time to clear, then retry
      // just this file with fresh path and revision checks and a new temp file.
      if (process.platform === 'win32' && budget.remainingMs > 0) {
        const ms = Math.min(gap, budget.remainingMs)
        budget.remainingMs -= ms
        Atomics.wait(pauseCell, 0, 0, ms)
      }
    }
  }
}

function writeOnce(project: Project, path: string, body: string, expected: string | null): number {
  const full = walkNote(project, path, true)
  const st = lstatOrNull(full)
  if (expected === null) {
    if (st !== null) throw new Conflict(`exists: ${path}`)
    atomicWrite(full, body, 0o600, null)
    return lstatSync(full).mtimeMs
  }
  if (st === null) throw new Conflict(`missing: ${path}`)
  const current = readRegular(full)
  if (current.revision !== expected) throw new Conflict(`stale: ${path}`)
  // Task state and note type live in SQLite. An unchanged body still needs
  // a disk conflict check, but must not replace the file or touch its mtime.
  if (current.body === body) return st.mtimeMs
  atomicWrite(full, body, current.mode, expected)
  return lstatSync(full).mtimeMs
}

export function checkMoveTarget(project: Project, newPath: string): string {
  const to = walkNote(project, newPath, true)
  if (lstatOrNull(to) !== null) throw new Conflict(`exists: ${newPath}`)
  return to
}

export function moveNote(project: Project, path: string, newPath: string, expected: string): void {
  const from = walkNote(project, path, false)
  const current = readRegular(from)
  if (current.revision !== expected) throw new Conflict(`stale: ${path}`)
  if (path === newPath) return
  const to = checkMoveTarget(project, newPath)
  try {
    moveExclusive(from, to)
  } catch (error) {
    // Windows can deny deletion through an open reader even when making the
    // hard link succeeded. Only signal a clean failure after verifying that
    // the destination is absent and the original note is still intact.
    if (process.platform === 'win32' && error && typeof error === 'object' && 'syscall' in error &&
      (error.syscall === 'link' || error.syscall === 'unlink') &&
      ['EBUSY', 'EPERM', 'EACCES'].includes(errno(error) ?? '') &&
      lstatOrNull(to) === null && currentBodyHash(project, path) === expected) {
      throw new BusyNoteMove()
    }
    throw error
  }
}

export function trashNote(project: Project, path: string, expected: string): void {
  const from = walkNote(project, path, false)
  const current = readRegular(from)
  if (current.revision !== expected) throw new Conflict(`stale: ${path}`)
  const vault = vaultRoot(project)
  const trash = join(vault, '.synapse-trash')
  const trashStat = lstatOrNull(trash)
  if (trashStat?.isSymbolicLink()) throw new Error('symlink trash directory')
  if (trashStat !== null && !trashStat.isDirectory()) throw new Error('trash is not a directory')
  mkdirSync(trash, { recursive: true })
  const base = path.split('/').pop()
  if (base === undefined) throw new Error(`invalid path: ${path}`)
  for (;;) {
    const stamp = new Date().toISOString().replaceAll(':', '').replaceAll('.', '')
    const dest = join(trash, `${stamp}-${randomBytes(8).toString('hex')}-${base}`)
    if (lstatOrNull(dest) !== null) continue
    try {
      moveExclusive(from, dest)
      return
    } catch (err) {
      if (err instanceof Conflict) continue
      throw err
    }
  }
}
