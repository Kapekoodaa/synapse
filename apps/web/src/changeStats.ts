import {permitsSourcePath} from '../../../packages/shared/src/sourcePath'

export type DiffRowKind = 'meta' | 'hunk' | 'context' | 'add' | 'del' | 'note'

export type DiffRow = {
  kind: DiffRowKind
  text: string
  oldLine: number | null
  newLine: number | null
}

export type ChangeCount = {
  additions: number
  deletions: number
}

const HUNK = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/

function stripCr(line: string): string {
  return line.endsWith('\r') ? line.slice(0, -1) : line
}

export function splitDiffLines(diff: string): string[] {
  if (!diff) return []
  const lines = diff.split('\n').map(stripCr)
  if (lines.length && lines[lines.length - 1] === '') lines.pop()
  return lines
}

export function diffRows(diff: string): DiffRow[] {
  const rows: DiffRow[] = []
  let inHunk = false
  let oldLine = 0
  let newLine = 0
  for (const line of splitDiffLines(diff)) {
    if (line.startsWith('diff --git ')) {
      inHunk = false
      rows.push({kind: 'meta', text: line, oldLine: null, newLine: null})
      continue
    }
    if (line.startsWith('@@')) {
      inHunk = true
      const hunk = HUNK.exec(line)
      if (hunk) {
        oldLine = Number(hunk[1])
        newLine = Number(hunk[2])
      }
      rows.push({kind: 'hunk', text: line, oldLine: null, newLine: null})
      continue
    }
    if (!inHunk) {
      rows.push({kind: 'meta', text: line, oldLine: null, newLine: null})
      continue
    }
    if (line.startsWith('\\')) {
      rows.push({kind: 'note', text: line, oldLine: null, newLine: null})
      continue
    }
    if (line.startsWith('+')) {
      rows.push({kind: 'add', text: line, oldLine: null, newLine})
      newLine += 1
      continue
    }
    if (line.startsWith('-')) {
      rows.push({kind: 'del', text: line, oldLine, newLine: null})
      oldLine += 1
      continue
    }
    rows.push({kind: 'context', text: line, oldLine, newLine})
    oldLine += 1
    newLine += 1
  }
  return rows
}

export function isBinaryDiff(diff: string): boolean {
  return diffRows(diff).some(row =>
    row.kind === 'meta' && (row.text.startsWith('Binary files ') || row.text.startsWith('GIT binary patch')),
  )
}

export function changeStats(diff: string): ChangeCount | null {
  if (!diff) return null
  let additions = 0
  let deletions = 0
  let sawGit = false
  let sawHunk = false
  for (const row of diffRows(diff)) {
    if (row.kind === 'meta' && row.text.startsWith('diff --git ')) sawGit = true
    if (row.kind === 'hunk') sawHunk = true
    if (row.kind === 'add') additions += 1
    if (row.kind === 'del') deletions += 1
  }
  if (isBinaryDiff(diff) && !sawHunk) return null
  return sawGit || sawHunk ? {additions, deletions} : null
}

function windowsNames(): boolean {
  if (typeof process !== 'undefined' && typeof process.platform === 'string') {
    return process.platform === 'win32'
  }
  if (typeof navigator !== 'undefined') {
    return /Windows/i.test(navigator.userAgent) || navigator.platform.startsWith('Win')
  }
  return false
}

export function isPermittedIndexPath(path: string): boolean {
  return permitsSourcePath(path, windowsNames())
}

export function fileStatusLabel(status: string): string {
  if (status.includes('?')) return 'Untracked'
  if (status.includes('U') || status === 'AA' || status === 'DD') return 'Conflict'
  if (status === ' A') return 'Intent to add'
  if (status.includes('R')) return 'Renamed'
  if (status.includes('C')) return 'Copied'
  if (status.includes('A')) return 'Added'
  if (status.includes('D')) return 'Deleted'
  if (status.includes('M')) return 'Modified'
  if (status.includes('T')) return 'Type changed'
  return status.trim() || 'Changed'
}

export function isUntrackedStatus(status: string): boolean {
  return status.includes('?')
}

function hasReadableIndexCopy(status: string): boolean {
  if (status.length !== 2) return false
  if (isUntrackedStatus(status) || status.includes('!')) return false
  if (status.includes('U') || status === 'AA' || status === 'DD') return false
  if (status === ' A') return false
  if (status[0] === 'D') return false
  return true
}

export function canInspectTrackedFile(path: string | undefined, status: string | undefined): boolean {
  if (!path || !status) return false
  if (!isPermittedIndexPath(path)) return false
  return hasReadableIndexCopy(status)
}

export function fileBaseName(path: string): string {
  const slash = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'))
  return slash === -1 ? path : path.slice(slash + 1)
}

export function fileDirName(path: string): string {
  const slash = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'))
  return slash === -1 ? '' : path.slice(0, slash)
}
