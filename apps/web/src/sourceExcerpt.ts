export const SEARCH_CAP = 80
export const MAX_EXCERPT_LINES = 120
export const MAX_EXCERPT_CHARS = 8000
export const PREVIEW_LINE_CAP = 4000

export type LineRange = { start: number; end: number }

export type PathSearch = { paths: string[]; matched: number; more: boolean }

export function normalizeRepoPath(path: string): string {
  return path.trim().replace(/\\/g, '/').replace(/^\.\//, '')
}

export function fileName(path: string): string {
  const slash = path.lastIndexOf('/')
  return slash >= 0 ? path.slice(slash + 1) : path
}

export function fileDir(path: string): string {
  const slash = path.lastIndexOf('/')
  return slash >= 0 ? path.slice(0, slash) : ''
}

export function uniquePaths(files: readonly string[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const file of files) {
    if (typeof file !== 'string') continue
    const path = normalizeRepoPath(file)
    if (!path || seen.has(path)) continue
    seen.add(path)
    out.push(path)
  }
  return out
}

export function searchPaths(files: readonly string[], query: string, cap = SEARCH_CAP): PathSearch {
  const q = query.trim().toLowerCase()
  if (!q) {
    return { paths: files.slice(0, cap), matched: files.length, more: files.length > cap }
  }

  const exact: string[] = []
  const prefixName: string[] = []
  const subName: string[] = []
  const prefixPath: string[] = []
  const subPath: string[] = []

  for (const path of files) {
    const lower = path.toLowerCase()
    const name = fileName(lower)
    if (name === q || lower === q) exact.push(path)
    else if (name.startsWith(q)) prefixName.push(path)
    else if (name.includes(q)) subName.push(path)
    else if (lower.startsWith(q)) prefixPath.push(path)
    else if (lower.includes(q)) subPath.push(path)
  }

  const ranked = [...exact, ...prefixName, ...subName, ...prefixPath, ...subPath]
  return { paths: ranked.slice(0, cap), matched: ranked.length, more: ranked.length > cap }
}

export function splitLines(text: string): string[] {
  if (text === '') return []
  const normalized = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n')
  const lines = normalized.split('\n')
  if (lines[lines.length - 1] === '') lines.pop()
  return lines
}

export function clampLine(value: number, lineCount: number): number {
  if (lineCount < 1) return 1
  if (!Number.isFinite(value)) return 1
  return Math.min(lineCount, Math.max(1, Math.trunc(value)))
}

export function clampRange(start: number, end: number, lineCount: number): LineRange | null {
  if (lineCount < 1) return null
  const a = clampLine(start, lineCount)
  const b = clampLine(end, lineCount)
  return a <= b ? { start: a, end: b } : { start: b, end: a }
}

export function rangeFromClick(anchor: number, line: number, extend: boolean, lineCount: number): LineRange | null {
  if (lineCount < 1) return null
  const next = clampLine(line, lineCount)
  if (!extend) return { start: next, end: next }
  return clampRange(anchor, next, lineCount)
}

export function parseLineInput(raw: string, fallback: number, lineCount: number): number {
  const trimmed = raw.trim()
  if (!trimmed) return clampLine(fallback, lineCount)
  const value = Number(trimmed)
  if (!Number.isFinite(value)) return clampLine(fallback, lineCount)
  return clampLine(value, lineCount)
}

export function excerptBody(lines: readonly string[], start: number, end: number): string {
  return lines.slice(start - 1, end).join('\n')
}

export function excerptLimitMessage(body: string, start: number, end: number): string | null {
  const count = end - start + 1
  if (count > MAX_EXCERPT_LINES) {
    return `Select at most ${MAX_EXCERPT_LINES} lines for an excerpt.`
  }
  if (body.length > MAX_EXCERPT_CHARS) {
    return `Select at most ${MAX_EXCERPT_CHARS} characters for an excerpt.`
  }
  return null
}

export function fenceFor(text: string): string {
  let longest = 0
  let run = 0
  for (const ch of text) {
    if (ch === '`') {
      run += 1
      if (run > longest) longest = run
    } else {
      run = 0
    }
  }
  return '`'.repeat(Math.max(3, longest + 1))
}

export function formatExcerpt(path: string, start: number, end: number, body: string): string {
  const range = start === end ? String(start) : `${start}-${end}`
  const info = `${normalizeRepoPath(path)}:${range}`
  const fence = fenceFor(`${info}\n${body}`)
  const inner = body.endsWith('\n') ? body : `${body}\n`
  return `${fence}${info}\n${inner}${fence}\n`
}

export function looksBinary(text: string): boolean {
  return text.includes('\0')
}

export function previewWindow(lineCount: number, range: LineRange | null, cap = PREVIEW_LINE_CAP): LineRange | null {
  if (lineCount < 1) return null
  if (lineCount <= cap) return { start: 1, end: lineCount }
  const focus = range ?? { start: 1, end: 1 }
  const half = Math.floor(cap / 2)
  let start = Math.max(1, focus.start - half)
  let end = Math.min(lineCount, start + cap - 1)
  start = Math.max(1, end - cap + 1)
  return { start, end }
}
