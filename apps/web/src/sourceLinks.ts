import {fileDir, fileName, normalizeRepoPath} from './sourceExcerpt'

export type SourceLinkKind = 'import' | 'test' | 'source'

export type SourceLink = {
  path: string
  kind: SourceLinkKind
}

export const SOURCE_LINKS_TEXT_CAP = 1_000_000
export const SOURCE_LINKS_FILE_CAP = 2_000
export const SOURCE_LINKS_CAP = 64

/**
 * Conservative file-graph links for one already-open staged file.
 *
 * Uses only `path`, the exact staged `text`, and the eligible staged `files`
 * list. It does not read the filesystem, follow packages, or scan other files.
 *
 * Detection limits:
 * - Import scanning runs only for JS/TS/JSX/TSX (and mjs/cjs/mts/cts).
 * - Only relative `./` and `../` specifiers are kept. Bare, absolute, URL,
 *   package, `@types/*`, and type-package specifiers are ignored.
 * - Recognized forms: static `import` / `export ... from`, plus quoted or
 *   uninterpolated-template `import(...)` and `require(...)`.
 * - Commented-out, string-embedded, interpolated, concatenated, and computed
 *   specifiers are ignored. This is not a full parser: import-like text in
 *   JSX children or regular expressions can still be misread.
 * - Resolution is exact-case against `files`, then conventional JS/TS
 *   extension substitution and `/index` files. Missing or ambiguous paths
 *   are omitted. `..` cannot leave the repository root.
 * - Test/implementation links use exact filename stems (`git.ts` ↔
 *   `git.test.ts` / `git.spec.ts`). Weak stems such as `index` match only
 *   in the same directory. A test reverse-links only when one implementation
 *   is clearly selected: same directory, or a unique stem.
 * - Work is bounded by text, file-list, statement, and result caps.
 */

const MAX_PATH = 512
const MAX_SPEC = 512
const MAX_SPECS = 128
const MAX_STATEMENT = 4_000
const SCRIPT_EXTS = ['.tsx', '.ts', '.jsx', '.js', '.mts', '.cts', '.mjs', '.cjs'] as const
const BARE_RESOLVE_EXTS = ['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs'] as const
const WEAK_STEMS = new Set(['index', 'main', 'mod'])

type ScriptInfo = {
  stem: string
  test: boolean
}

export function sourceLinks(path: string, text: string, files: readonly string[]): SourceLink[] {
  const selected = canonicalFile(path)
  if (!selected) return []

  const eligible = eligibleFiles(files)
  const seen = new Set<string>([selected])
  const links: SourceLink[] = []

  if (scriptInfo(selected) && typeof text === 'string' && text.length > 0) {
    const source = text.length > SOURCE_LINKS_TEXT_CAP ? text.slice(0, SOURCE_LINKS_TEXT_CAP) : text
    const specs = collectRelativeSpecs(source)
    for (const spec of specs) {
      if (links.length >= SOURCE_LINKS_CAP) break
      const resolved = resolveSpecifier(selected, spec, eligible.set)
      if (!resolved || seen.has(resolved)) continue
      seen.add(resolved)
      links.push({path: resolved, kind: 'import'})
    }
  }

  if (links.length < SOURCE_LINKS_CAP) {
    addNameLinks(selected, eligible.list, seen, links)
  }
  return links
}

function eligibleFiles(files: readonly string[]): {set: Set<string>; list: string[]} {
  const set = new Set<string>()
  const list: string[] = []
  if (!Array.isArray(files)) return {set, list}
  const cap = Math.min(files.length, SOURCE_LINKS_FILE_CAP)
  for (let i = 0; i < cap; i++) {
    const raw = files[i]
    if (typeof raw !== 'string') continue
    const path = canonicalFile(raw)
    if (!path || set.has(path)) continue
    set.add(path)
    list.push(path)
  }
  return {set, list}
}

function canonicalFile(path: string): string {
  if (typeof path !== 'string') return ''
  const next = normalizeRepoPath(path)
  if (!next || next.length > MAX_PATH) return ''
  if (next.startsWith('/') || next.includes('\\') || next.includes(':')) return ''
  const parts = next.split('/')
  for (const part of parts) {
    if (!part || part === '.' || part === '..' || hasControl(part)) return ''
  }
  return next
}

function hasControl(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i)
    if (code < 32 || code === 127) return true
  }
  return false
}

function scriptInfo(path: string): ScriptInfo | null {
  const name = fileName(path)
  const ext = scriptExt(name)
  if (!ext) return null
  const base = name.slice(0, -ext.length)
  if (base.endsWith('.test') && base.length > 5) return {stem: base.slice(0, -5), test: true}
  if (base.endsWith('.spec') && base.length > 5) return {stem: base.slice(0, -5), test: true}
  if (!base) return null
  return {stem: base, test: false}
}

function scriptExt(name: string): string {
  for (const ext of SCRIPT_EXTS) {
    if (name.length > ext.length && name.endsWith(ext)) return ext
  }
  return ''
}

function collectRelativeSpecs(text: string): string[] {
  const specs: string[] = []
  const end = text.length
  let i = 0
  while (i < end && specs.length < MAX_SPECS) {
    const code = text.charCodeAt(i)
    if (code === 47) {
      const next = text.charCodeAt(i + 1)
      if (next === 47) {
        i = skipLineComment(text, i + 2, end)
        continue
      }
      if (next === 42) {
        i = skipBlockComment(text, i + 2, end)
        continue
      }
    }
    if (code === 39 || code === 34) {
      i = skipQuoted(text, i, end, code)
      continue
    }
    if (code === 96) {
      i = skipTemplate(text, i, end)
      continue
    }
    if (isIdentStart(code) && !insideIdent(text, i)) {
      const identEnd = readIdentEnd(text, i, end)
      const word = text.slice(i, identEnd)
      if (word === 'import') {
        const after = skipTrivia(text, identEnd, end)
        const dynamic = after < end && text.charCodeAt(after) === 40
        if (dynamic || atStatementKeyword(text, i)) {
          const parsed = readImportSpec(text, identEnd, end)
          if (parsed) {
            pushRelative(specs, parsed.spec)
            i = parsed.end
            continue
          }
        }
      } else if (word === 'export' && atStatementKeyword(text, i)) {
        const parsed = readExportSpec(text, identEnd, end)
        if (parsed) {
          pushRelative(specs, parsed.spec)
          i = parsed.end
          continue
        }
      } else if (word === 'require') {
        const parsed = readCallSpec(text, identEnd, end)
        if (parsed) {
          pushRelative(specs, parsed.spec)
          i = parsed.end
          continue
        }
      }
      i = identEnd
      continue
    }
    i += 1
  }
  return specs
}

function pushRelative(specs: string[], spec: string): void {
  if (specs.length >= MAX_SPECS) return
  if (!isRelativeSpec(spec)) return
  specs.push(spec)
}

function isRelativeSpec(spec: string): boolean {
  if (spec.length < 2 || spec.length > MAX_SPEC) return false
  if (!(spec.startsWith('./') || spec.startsWith('../'))) return false
  if (spec.includes('\\') || spec.includes(':') || spec.includes('?') || spec.includes('#')) return false
  return !hasControl(spec)
}

function readImportSpec(text: string, start: number, end: number): {spec: string; end: number} | null {
  let i = skipTrivia(text, start, end)
  if (i >= end) return null
  if (text.charCodeAt(i) === 40) return readCallSpec(text, start, end)

  const sideEffect = readLiteral(text, i, end)
  if (sideEffect) return sideEffect

  if (matchWord(text, i, end, 'type')) {
    i = skipTrivia(text, i + 4, end)
  }

  const limit = Math.min(end, start + MAX_STATEMENT)
  let depth = 0
  while (i < limit) {
    i = skipTrivia(text, i, limit)
    if (i >= limit) return null
    const code = text.charCodeAt(i)
    if (code === 123) {
      depth += 1
      i += 1
      continue
    }
    if (code === 125) {
      if (depth === 0) return null
      depth -= 1
      i += 1
      continue
    }
    if (code === 39 || code === 34) {
      i = skipQuoted(text, i, limit, code)
      continue
    }
    if (code === 59 && depth === 0) return null
    if (isIdentStart(code)) {
      const identEnd = readIdentEnd(text, i, limit)
      if (depth === 0 && text.slice(i, identEnd) === 'from') {
        const litStart = skipTrivia(text, identEnd, limit)
        return readLiteral(text, litStart, limit)
      }
      i = identEnd
      continue
    }
    i += 1
  }
  return null
}

function readExportSpec(text: string, start: number, end: number): {spec: string; end: number} | null {
  let i = skipTrivia(text, start, end)
  if (matchWord(text, i, end, 'type')) i = skipTrivia(text, i + 4, end)
  if (i >= end) return null
  const limit = Math.min(end, start + MAX_STATEMENT)
  const code = text.charCodeAt(i)
  if (code === 123) {
    i = skipBalanced(text, i, limit, 123, 125)
    if (i < 0) return null
  } else if (code === 42) {
    i = skipTrivia(text, i + 1, limit)
    if (matchWord(text, i, limit, 'as')) {
      i = skipTrivia(text, i + 2, limit)
      if (!isIdentStart(text.charCodeAt(i))) return null
      i = readIdentEnd(text, i, limit)
    }
  } else {
    return null
  }
  i = skipTrivia(text, i, limit)
  if (!matchWord(text, i, limit, 'from')) return null
  i = skipTrivia(text, i + 4, limit)
  return readLiteral(text, i, limit)
}

function readCallSpec(text: string, start: number, end: number): {spec: string; end: number} | null {
  let i = skipTrivia(text, start, end)
  if (text.charCodeAt(i) !== 40) return null
  i = skipTrivia(text, i + 1, end)
  const lit = readLiteral(text, i, end)
  if (!lit) return null
  i = skipTrivia(text, lit.end, end)
  if (text.charCodeAt(i) !== 41) return null
  return {spec: lit.spec, end: i + 1}
}

function readLiteral(text: string, start: number, end: number): {spec: string; end: number} | null {
  if (start >= end) return null
  const quote = text.charCodeAt(start)
  if (quote !== 39 && quote !== 34 && quote !== 96) return null
  let i = start + 1
  while (i < end) {
    const code = text.charCodeAt(i)
    if (code === 92) return null
    if (quote === 96 && code === 36 && text.charCodeAt(i + 1) === 123) return null
    if (code === quote) {
      const spec = text.slice(start + 1, i)
      if (!spec || spec.length > MAX_SPEC) return null
      return {spec, end: i + 1}
    }
    if (code === 10 || code === 13) return null
    i += 1
  }
  return null
}

function resolveSpecifier(fromPath: string, spec: string, files: Set<string>): string | null {
  const joined = resolveRelative(fromPath, spec)
  if (!joined) return null
  if (files.has(joined)) return joined

  const subst = substitutionExts(joined)
  for (const candidate of subst) {
    if (files.has(candidate)) return candidate
  }

  if (hasKnownExt(joined) || spec.endsWith('/')) {
    if (spec.endsWith('/')) return resolveIndex(joined.replace(/\/$/, ''), files)
    return null
  }

  for (const ext of BARE_RESOLVE_EXTS) {
    const candidate = joined + ext
    if (files.has(candidate)) return candidate
  }
  return resolveIndex(joined, files)
}

function substitutionExts(path: string): string[] {
  if (path.endsWith('.js')) return [path.slice(0, -3) + '.ts', path.slice(0, -3) + '.tsx']
  if (path.endsWith('.jsx')) return [path.slice(0, -4) + '.tsx']
  if (path.endsWith('.mjs')) return [path.slice(0, -4) + '.mts']
  if (path.endsWith('.cjs')) return [path.slice(0, -4) + '.cts']
  return []
}

function resolveIndex(dir: string, files: Set<string>): string | null {
  if (!dir) return null
  for (const ext of BARE_RESOLVE_EXTS) {
    const candidate = dir + '/index' + ext
    if (files.has(candidate)) return candidate
  }
  return null
}

function hasKnownExt(path: string): boolean {
  const name = fileName(path)
  const dot = name.lastIndexOf('.')
  return dot > 0
}

function resolveRelative(fromPath: string, spec: string): string | null {
  const dir = fileDir(fromPath)
  const parts = dir ? dir.split('/') : []
  const bits = spec.split('/')
  for (const bit of bits) {
    if (!bit || bit === '.') continue
    if (bit === '..') {
      if (parts.length === 0) return null
      parts.pop()
      continue
    }
    if (hasControl(bit) || bit.includes('\\')) return null
    parts.push(bit)
  }
  if (parts.length === 0) return null
  const next = parts.join('/')
  return next.length > MAX_PATH ? null : next
}

function addNameLinks(selected: string, files: readonly string[], seen: Set<string>, links: SourceLink[]): void {
  const info = scriptInfo(selected)
  if (!info) return
  const selectedDir = fileDir(selected)
  const sources: string[] = []
  const tests: string[] = []
  const named = new Set<string>()
  const consider = (file: string) => {
    if (named.has(file)) return
    const other = scriptInfo(file)
    if (!other || other.stem !== info.stem) return
    named.add(file)
    if (other.test) tests.push(file)
    else sources.push(file)
  }
  consider(selected)
  for (const file of files) consider(file)

  const stemOk = info.stem.length >= 2 && !WEAK_STEMS.has(info.stem)

  if (!info.test) {
    const uniqueSource = sources.length === 1
    const uniqueTest = tests.length === 1
    for (const file of tests) {
      if (links.length >= SOURCE_LINKS_CAP) return
      if (seen.has(file)) continue
      const sameDir = fileDir(file) === selectedDir
      if (!sameDir && !(stemOk && (uniqueSource || uniqueTest))) continue
      seen.add(file)
      links.push({path: file, kind: 'test'})
    }
    return
  }

  const sameDirSources = sources.filter((file) => fileDir(file) === selectedDir)
  let candidates: string[] = []
  if (sameDirSources.length === 1) candidates = sameDirSources
  else if (sameDirSources.length === 0 && sources.length === 1 && stemOk) candidates = sources
  for (const file of candidates) {
    if (links.length >= SOURCE_LINKS_CAP) return
    if (seen.has(file)) continue
    seen.add(file)
    links.push({path: file, kind: 'source'})
  }
}

function atStatementKeyword(text: string, index: number): boolean {
  let i = index - 1
  while (i >= 0) {
    const code = text.charCodeAt(i)
    if (code === 32 || code === 9) {
      i -= 1
      continue
    }
    if (code === 10 || code === 13) return true
    return code === 59 || code === 123 || code === 125
  }
  return true
}

function skipTrivia(text: string, start: number, end: number): number {
  let i = start
  while (i < end) {
    const code = text.charCodeAt(i)
    if (code === 32 || code === 9 || code === 10 || code === 13) {
      i += 1
      continue
    }
    if (code === 47 && text.charCodeAt(i + 1) === 47) {
      i = skipLineComment(text, i + 2, end)
      continue
    }
    if (code === 47 && text.charCodeAt(i + 1) === 42) {
      i = skipBlockComment(text, i + 2, end)
      continue
    }
    break
  }
  return i
}

function skipLineComment(text: string, start: number, end: number): number {
  let i = start
  while (i < end) {
    const code = text.charCodeAt(i)
    if (code === 10 || code === 13) return i
    i += 1
  }
  return end
}

function skipBlockComment(text: string, start: number, end: number): number {
  let i = start
  while (i + 1 < end) {
    if (text.charCodeAt(i) === 42 && text.charCodeAt(i + 1) === 47) return i + 2
    i += 1
  }
  return end
}

function skipQuoted(text: string, start: number, end: number, quote: number): number {
  let i = start + 1
  while (i < end) {
    const code = text.charCodeAt(i)
    if (code === 92) {
      i += 2
      continue
    }
    if (code === quote) return i + 1
    if (code === 10 || code === 13) return i
    i += 1
  }
  return end
}

function skipTemplate(text: string, start: number, end: number): number {
  let i = start + 1
  while (i < end) {
    const code = text.charCodeAt(i)
    if (code === 92) {
      i += 2
      continue
    }
    if (code === 96) return i + 1
    if (code === 36 && text.charCodeAt(i + 1) === 123) {
      i = skipInterpolation(text, i + 2, end)
      continue
    }
    i += 1
  }
  return end
}

function skipInterpolation(text: string, start: number, end: number): number {
  let i = start
  let depth = 1
  while (i < end && depth > 0) {
    const code = text.charCodeAt(i)
    if (code === 47 && text.charCodeAt(i + 1) === 47) {
      i = skipLineComment(text, i + 2, end)
      continue
    }
    if (code === 47 && text.charCodeAt(i + 1) === 42) {
      i = skipBlockComment(text, i + 2, end)
      continue
    }
    if (code === 39 || code === 34) {
      i = skipQuoted(text, i, end, code)
      continue
    }
    if (code === 96) {
      i = skipTemplate(text, i, end)
      continue
    }
    if (code === 123) depth += 1
    else if (code === 125) depth -= 1
    i += 1
  }
  return i
}

function skipBalanced(text: string, start: number, end: number, open: number, close: number): number {
  let i = start
  let depth = 0
  while (i < end) {
    i = skipTrivia(text, i, end)
    if (i >= end) return -1
    const code = text.charCodeAt(i)
    if (code === 39 || code === 34) {
      i = skipQuoted(text, i, end, code)
      continue
    }
    if (code === 96) {
      i = skipTemplate(text, i, end)
      continue
    }
    if (code === open) depth += 1
    else if (code === close) {
      depth -= 1
      if (depth === 0) return i + 1
    }
    i += 1
  }
  return -1
}

function matchWord(text: string, start: number, end: number, word: string): boolean {
  if (start + word.length > end) return false
  if (text.slice(start, start + word.length) !== word) return false
  const next = start + word.length
  return next >= end || !isIdent(text.charCodeAt(next))
}

function insideIdent(text: string, index: number): boolean {
  if (index === 0) return false
  const prev = text.charCodeAt(index - 1)
  return isIdent(prev) || prev === 46
}

function readIdentEnd(text: string, start: number, end: number): number {
  let i = start + 1
  while (i < end && isIdent(text.charCodeAt(i))) i += 1
  return i
}

function isIdentStart(code: number): boolean {
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || code === 36 || code === 95
}

function isIdent(code: number): boolean {
  return isIdentStart(code) || (code >= 48 && code <= 57)
}
