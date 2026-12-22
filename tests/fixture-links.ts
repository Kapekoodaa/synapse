import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

function errno(err: unknown): string | undefined {
  if (typeof err === 'object' && err !== null && 'code' in err) {
    const code = (err as { code: unknown }).code
    if (typeof code === 'string') return code
  }
  return undefined
}

function privilegeDenied(err: unknown): boolean {
  const code = errno(err)
  return code === 'EPERM' || code === 'EACCES'
}

function probe(kind: 'file' | 'dir'): boolean {
  const dir = mkdtempSync(join(tmpdir(), 'synapse-link-probe-'))
  try {
    const target = join(dir, kind === 'file' ? 'target.txt' : 'target-dir')
    const link = join(dir, 'link')
    if (kind === 'file') writeFileSync(target, 'probe\n')
    else mkdirSync(target)
    symlinkSync(target, link, kind)
    return true
  } catch (err) {
    if (privilegeDenied(err)) return false
    throw err
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

let fileSupport: boolean | undefined
let dirSupport: boolean | undefined

export function fileSymlinksSupported(): boolean {
  fileSupport ??= probe('file')
  return fileSupport
}

export function dirSymlinksSupported(): boolean {
  dirSupport ??= probe('dir')
  return dirSupport
}

export function createFileSymlink(target: string, path: string): void {
  symlinkSync(target, path, 'file')
}

export function createDirectoryLink(target: string, path: string): 'symlink' | 'junction' {
  const absolute = resolve(target)
  if (dirSymlinksSupported()) {
    try {
      symlinkSync(absolute, path, 'dir')
      return 'symlink'
    } catch (err) {
      if (!privilegeDenied(err)) throw err
    }
  }
  if (process.platform !== 'win32') {
    throw new Error('Directory symlink privilege is required on this platform.')
  }
  symlinkSync(absolute, path, 'junction')
  return 'junction'
}
