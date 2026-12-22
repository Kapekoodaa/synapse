import { lstatSync } from 'node:fs'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'

const MAX_CHANGED_FILES = 300

function errno(err: unknown): string | undefined {
  if (typeof err === 'object' && err !== null && 'code' in err) {
    const code = (err as { code: unknown }).code
    if (typeof code === 'string') return code
  }
  return undefined
}

function driveOf(path: string): string | null {
  const match = /^([A-Za-z]):/.exec(path)
  return match ? match[1]!.toUpperCase() : null
}

function insideRoot(root: string, full: string): boolean {
  const base = resolve(root)
  const resolved = resolve(full)
  if (process.platform === 'win32') {
    const rootDrive = driveOf(base)
    const fullDrive = driveOf(resolved)
    if (rootDrive && fullDrive && rootDrive !== fullDrive) return false
  }
  const prefix = base.endsWith(sep) ? base : base + sep
  return resolved === base || resolved.startsWith(prefix)
}

function portablePartsValid(path: string): boolean {
  if (!path || path.includes('\0')) return false
  if (path.startsWith('/') || path.startsWith('\\') || /^[A-Za-z]:/.test(path)) return false
  return path.split('/').every((part) => part.length > 0 && part !== '.' && part !== '..')
}

// Stored session paths are portable. Convert Windows separators only on Windows so
// a Unix filename that contains a backslash stays a single path component.
export function portableChangedPath(value: string): string | null {
  if (typeof value !== 'string' || value.length === 0 || value.includes('\0')) return null
  const path = process.platform === 'win32' ? value.replaceAll('\\', '/') : value
  if (!portablePartsValid(path)) return null
  if (isAbsolute(path)) return null
  return path
}

export function normalizeChangedFiles(files: unknown): string[] | undefined {
  if (files === undefined) return undefined
  if (!Array.isArray(files)) return undefined
  const out: string[] = []
  const seen = new Set<string>()
  for (const file of files) {
    if (typeof file !== 'string') continue
    const path = portableChangedPath(file)
    if (!path || seen.has(path)) continue
    seen.add(path)
    out.push(path)
    if (out.length >= MAX_CHANGED_FILES) break
  }
  return out
}

function symlinkSafe(root: string, target: string): boolean {
  const base = resolve(root)
  const resolved = resolve(target)
  if (!insideRoot(base, resolved)) return false
  const rel = relative(base, resolved)
  if (!rel) return false
  let current = base
  for (const part of rel.split(sep)) {
    if (!part || part === '.') continue
    if (part === '..') return false
    current = join(current, part)
    try {
      if (lstatSync(current).isSymbolicLink()) return false
    } catch (err) {
      return errno(err) === 'ENOENT'
    }
  }
  return true
}

export function relativeChangedPath(root: string, reported: string): string | null {
  if (typeof root !== 'string' || typeof reported !== 'string') return null
  if (!root || !reported || root.includes('\0') || reported.includes('\0')) return null
  if (process.platform === 'win32') {
    if (reported.startsWith('\\\\') || reported.startsWith('//')) return null
    const reportedDrive = driveOf(reported)
    const rootDrive = driveOf(resolve(root))
    if (reportedDrive && !isAbsolute(reported)) return null
    if (reportedDrive && rootDrive && reportedDrive !== rootDrive) return null
  }
  const absolute = isAbsolute(reported) ? reported : resolve(root, reported)
  if (!insideRoot(root, absolute) || !symlinkSafe(root, absolute)) return null
  const local = relative(resolve(root), resolve(absolute))
  if (!local || isAbsolute(local)) return null
  return portableChangedPath(local.split(sep).join('/'))
}
