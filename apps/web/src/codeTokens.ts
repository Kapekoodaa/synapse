export type CodeTokenKind = 'plain' | 'comment' | 'string' | 'keyword' | 'number'

export type CodeToken = {
  kind: CodeTokenKind
  text: string
}

export type CodeLanguage = 'plain' | 'js' | 'json' | 'python' | 'shell' | 'rust' | 'c'

export const MAX_CODE_CHARS = 80_000
export const MAX_CODE_LINE = 4_000
export const MAX_CODE_TOKENS = 12_000
export const MAX_CODE_DEPTH = 8

const LANGUAGE_HINT_CAP = 160

const ALIASES: Record<string, CodeLanguage> = {
  js: 'js',
  jsx: 'js',
  mjs: 'js',
  cjs: 'js',
  javascript: 'js',
  ts: 'js',
  tsx: 'js',
  mts: 'js',
  cts: 'js',
  typescript: 'js',
  json: 'json',
  jsonc: 'json',
  py: 'python',
  pyw: 'python',
  python: 'python',
  sh: 'shell',
  bash: 'shell',
  zsh: 'shell',
  ksh: 'shell',
  shell: 'shell',
  rs: 'rust',
  rust: 'rust',
  c: 'c',
  h: 'c',
  cc: 'c',
  cpp: 'c',
  cxx: 'c',
  hpp: 'c',
  hh: 'c',
  hxx: 'c',
}

const JS_KEYWORDS = new Set([
  'as', 'async', 'await', 'break', 'case', 'catch', 'class', 'const', 'continue', 'debugger',
  'default', 'delete', 'do', 'else', 'enum', 'export', 'extends', 'false', 'finally', 'for',
  'from', 'function', 'get', 'if', 'implements', 'import', 'in', 'instanceof', 'interface',
  'let', 'new', 'null', 'of', 'package', 'private', 'protected', 'public', 'return', 'set',
  'static', 'super', 'switch', 'this', 'throw', 'true', 'try', 'type', 'typeof', 'undefined',
  'var', 'void', 'while', 'with', 'yield', 'abstract', 'declare', 'keyof', 'readonly',
  'satisfies', 'infer', 'namespace', 'module', 'is', 'asserts', 'override',
])

const JSON_KEYWORDS = new Set(['true', 'false', 'null'])

const PY_KEYWORDS = new Set([
  'False', 'None', 'True', 'and', 'as', 'assert', 'async', 'await', 'break', 'class',
  'continue', 'def', 'del', 'elif', 'else', 'except', 'finally', 'for', 'from', 'global',
  'if', 'import', 'in', 'is', 'lambda', 'nonlocal', 'not', 'or', 'pass', 'raise', 'return',
  'try', 'while', 'with', 'yield', 'match', 'case',
])

const SHELL_KEYWORDS = new Set([
  'if', 'then', 'else', 'elif', 'fi', 'for', 'while', 'until', 'do', 'done', 'case', 'esac',
  'in', 'function', 'select', 'time', 'coproc', 'return', 'exit', 'export', 'local',
  'readonly', 'unset', 'shift', 'break', 'continue', 'source', 'alias', 'eval', 'exec',
  'trap', 'wait', 'set',
])

const RUST_KEYWORDS = new Set([
  'as', 'async', 'await', 'break', 'const', 'continue', 'crate', 'dyn', 'else', 'enum',
  'extern', 'false', 'fn', 'for', 'if', 'impl', 'in', 'let', 'loop', 'match', 'mod', 'move',
  'mut', 'pub', 'ref', 'return', 'self', 'Self', 'static', 'struct', 'super', 'trait',
  'true', 'type', 'unsafe', 'use', 'where', 'while',
])

const C_KEYWORDS = new Set([
  'auto', 'break', 'case', 'char', 'const', 'continue', 'default', 'do', 'double', 'else',
  'enum', 'extern', 'float', 'for', 'goto', 'if', 'inline', 'int', 'long', 'register',
  'restrict', 'return', 'short', 'signed', 'sizeof', 'static', 'struct', 'switch',
  'typedef', 'union', 'unsigned', 'void', 'volatile', 'while', '_Bool', '_Complex',
  '_Imaginary', 'class', 'namespace', 'public', 'private', 'protected', 'template',
  'typename', 'using', 'new', 'delete', 'try', 'catch', 'throw', 'bool', 'true', 'false',
  'nullptr', 'this', 'operator', 'friend', 'virtual', 'override', 'constexpr', 'decltype',
  'noexcept', 'static_cast', 'dynamic_cast', 'reinterpret_cast', 'const_cast',
])

const C_DIRECTIVES = new Set([
  'include', 'define', 'undef', 'if', 'ifdef', 'ifndef', 'elif', 'else', 'endif', 'pragma',
  'error', 'line', 'warning',
])

const PY_PREFIXES = new Set(['r', 'f', 'b', 'u', 'rf', 'fr', 'br', 'rb'])

type Ctx = {
  src: string
  i: number
  out: CodeToken[]
  failed: boolean
}

export function resolveCodeLanguage(language?: string): CodeLanguage {
  if (typeof language !== 'string') return 'plain'
  const trimmed = language.trim()
  if (!trimmed) return 'plain'
  const sample = trimmed.length > LANGUAGE_HINT_CAP ? trimmed.slice(-LANGUAGE_HINT_CAP) : trimmed
  const lower = sample.toLowerCase().replace(/\\/g, '/')
  const slash = lower.lastIndexOf('/')
  const base = slash >= 0 ? lower.slice(slash + 1) : lower
  const token = base.split(/\s+/, 1)[0] ?? base
  if (!token) return 'plain'
  const direct = ALIASES[token]
  if (direct) return direct
  const dot = token.lastIndexOf('.')
  if (dot >= 0 && dot < token.length - 1) {
    const ext = token.slice(dot + 1)
    return ALIASES[ext] ?? 'plain'
  }
  return 'plain'
}

export function tokenizeCode(text: string, language?: string): CodeToken[] {
  const src = asText(text)
  if (!src) return []
  const lang = resolveCodeLanguage(language)
  if (lang === 'plain' || src.length > MAX_CODE_CHARS || hasHugeLine(src)) {
    return [{kind: 'plain', text: src}]
  }
  const ctx: Ctx = {src, i: 0, out: [], failed: false}
  if (lang === 'js') scanJs(ctx, false, 0)
  else if (lang === 'json') scanJson(ctx)
  else if (lang === 'python') scanPython(ctx)
  else if (lang === 'shell') scanShell(ctx)
  else if (lang === 'rust') scanRust(ctx)
  else scanC(ctx)
  if (ctx.failed || ctx.out.length > MAX_CODE_TOKENS) return [{kind: 'plain', text: src}]
  return ctx.out
}

function asText(value: unknown): string {
  if (typeof value === 'string') return value
  if (value == null) return ''
  return String(value)
}

function hasHugeLine(src: string): boolean {
  let start = 0
  for (let i = 0; i <= src.length; i++) {
    if (i === src.length || src.charCodeAt(i) === 10) {
      if (i - start > MAX_CODE_LINE) return true
      start = i + 1
    }
  }
  return false
}

function emit(ctx: Ctx, kind: CodeTokenKind, text: string): void {
  if (!text || ctx.failed) return
  const last = ctx.out[ctx.out.length - 1]
  if (last && last.kind === kind) {
    last.text += text
    return
  }
  if (ctx.out.length >= MAX_CODE_TOKENS) {
    ctx.failed = true
    return
  }
  ctx.out.push({kind, text})
}

function peek(ctx: Ctx, n = 0): string {
  return ctx.src[ctx.i + n] ?? ''
}

function starts(ctx: Ctx, lit: string): boolean {
  return ctx.src.startsWith(lit, ctx.i)
}

function isDigit(ch: string): boolean {
  return ch >= '0' && ch <= '9'
}

function isHex(ch: string): boolean {
  return isDigit(ch) || (ch >= 'a' && ch <= 'f') || (ch >= 'A' && ch <= 'F')
}

function isIdentStart(ch: string, js: boolean): boolean {
  return (ch >= 'A' && ch <= 'Z') || (ch >= 'a' && ch <= 'z') || ch === '_' || (js && ch === '$')
}

function isIdent(ch: string, js: boolean): boolean {
  return isIdentStart(ch, js) || isDigit(ch)
}

function isSpace(ch: string): boolean {
  return ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === '\f' || ch === '\v'
}

function scanPlainRun(ctx: Ctx, js: boolean): void {
  const start = ctx.i
  const ch = peek(ctx)
  if (isSpace(ch)) {
    ctx.i++
    while (isSpace(peek(ctx))) ctx.i++
    emit(ctx, 'plain', ctx.src.slice(start, ctx.i))
    return
  }
  ctx.i++
  while (ctx.i < ctx.src.length) {
    const next = peek(ctx)
    if (isSpace(next) || isIdentStart(next, js) || isDigit(next) || next === '"' || next === "'" || next === '`' || next === '/' || next === '#') break
    ctx.i++
  }
  emit(ctx, 'plain', ctx.src.slice(start, ctx.i))
}

function scanIdent(ctx: Ctx, js: boolean): string {
  const start = ctx.i
  ctx.i++
  while (isIdent(peek(ctx), js)) ctx.i++
  return ctx.src.slice(start, ctx.i)
}

function scanLineComment(ctx: Ctx): void {
  const start = ctx.i
  while (ctx.i < ctx.src.length && peek(ctx) !== '\n' && peek(ctx) !== '\r') ctx.i++
  emit(ctx, 'comment', ctx.src.slice(start, ctx.i))
}

function scanBlockComment(ctx: Ctx, nested: boolean): void {
  const start = ctx.i
  ctx.i += 2
  let depth = 1
  while (ctx.i < ctx.src.length && depth > 0) {
    if (nested && starts(ctx, '/*')) {
      depth++
      ctx.i += 2
      continue
    }
    if (starts(ctx, '*/')) {
      depth--
      ctx.i += 2
      continue
    }
    ctx.i++
  }
  emit(ctx, 'comment', ctx.src.slice(start, ctx.i))
}

function scanQuoted(ctx: Ctx, quote: string, multiline: boolean, escape: boolean): void {
  const start = ctx.i
  ctx.i += quote.length
  while (ctx.i < ctx.src.length) {
    const ch = peek(ctx)
    if (!multiline && (ch === '\n' || ch === '\r')) break
    if (starts(ctx, quote)) {
      ctx.i += quote.length
      break
    }
    if (escape && ch === '\\' && ctx.i + 1 < ctx.src.length) {
      ctx.i += 2
      continue
    }
    ctx.i++
  }
  emit(ctx, 'string', ctx.src.slice(start, ctx.i))
}

function scanNumber(ctx: Ctx, allowBigInt: boolean): boolean {
  const start = ctx.i
  let i = start
  const src = ctx.src
  if (src[i] === '.' && isDigit(src[i + 1] ?? '')) {
    i++
    while (isDigit(src[i] ?? '') || src[i] === '_') i++
  } else if (isDigit(src[i] ?? '')) {
    const second = src[i + 1] ?? ''
    if (src[i] === '0' && (second === 'x' || second === 'X' || second === 'b' || second === 'B' || second === 'o' || second === 'O')) {
      i += 2
      while (isHex(src[i] ?? '') || src[i] === '_') i++
    } else {
      while (isDigit(src[i] ?? '') || src[i] === '_') i++
    }
    if (src[i] === '.' && isDigit(src[i + 1] ?? '')) {
      i++
      while (isDigit(src[i] ?? '') || src[i] === '_') i++
    }
    if (src[i] === 'e' || src[i] === 'E') {
      let j = i + 1
      if (src[j] === '+' || src[j] === '-') j++
      if (isDigit(src[j] ?? '')) {
        i = j + 1
        while (isDigit(src[i] ?? '') || src[i] === '_') i++
      }
    }
    if (allowBigInt && src[i] === 'n') i++
  } else {
    return false
  }
  if (i === start) return false
  ctx.i = i
  emit(ctx, 'number', src.slice(start, i))
  return true
}

function scanJs(ctx: Ctx, stopAtBrace: boolean, depth: number): void {
  let braces = 0
  while (ctx.i < ctx.src.length && !ctx.failed) {
    const ch = peek(ctx)
    if (stopAtBrace && ch === '}' && braces === 0) return
    if (starts(ctx, '//')) {
      scanLineComment(ctx)
      continue
    }
    if (starts(ctx, '/*')) {
      scanBlockComment(ctx, false)
      continue
    }
    if (ch === '"' || ch === "'") {
      scanQuoted(ctx, ch, false, true)
      continue
    }
    if (ch === '`') {
      scanTemplate(ctx, depth)
      continue
    }
    if (scanNumber(ctx, true)) continue
    if (isIdentStart(ch, true)) {
      const ident = scanIdent(ctx, true)
      emit(ctx, JS_KEYWORDS.has(ident) ? 'keyword' : 'plain', ident)
      continue
    }
    if (stopAtBrace && ch === '{') braces++
    if (stopAtBrace && ch === '}') braces--
    scanPlainRun(ctx, true)
  }
}

function scanTemplate(ctx: Ctx, depth: number): void {
  const start = ctx.i
  ctx.i++
  let chunk = start
  while (ctx.i < ctx.src.length && !ctx.failed) {
    const ch = peek(ctx)
    if (ch === '`') {
      ctx.i++
      emit(ctx, 'string', ctx.src.slice(chunk, ctx.i))
      return
    }
    if (ch === '\\' && ctx.i + 1 < ctx.src.length) {
      ctx.i += 2
      continue
    }
    if (ch === '$' && peek(ctx, 1) === '{' && depth < MAX_CODE_DEPTH) {
      emit(ctx, 'string', ctx.src.slice(chunk, ctx.i))
      emit(ctx, 'plain', '${')
      ctx.i += 2
      scanJs(ctx, true, depth + 1)
      if (peek(ctx) === '}') {
        emit(ctx, 'plain', '}')
        ctx.i++
      }
      chunk = ctx.i
      continue
    }
    ctx.i++
  }
  emit(ctx, 'string', ctx.src.slice(chunk, ctx.i))
}

function scanJson(ctx: Ctx): void {
  while (ctx.i < ctx.src.length && !ctx.failed) {
    const ch = peek(ctx)
    if (starts(ctx, '//')) {
      scanLineComment(ctx)
      continue
    }
    if (starts(ctx, '/*')) {
      scanBlockComment(ctx, false)
      continue
    }
    if (ch === '"') {
      scanQuoted(ctx, '"', false, true)
      continue
    }
    if (scanNumber(ctx, false)) continue
    if (isIdentStart(ch, false)) {
      const ident = scanIdent(ctx, false)
      emit(ctx, JSON_KEYWORDS.has(ident) ? 'keyword' : 'plain', ident)
      continue
    }
    scanPlainRun(ctx, false)
  }
}

function scanPython(ctx: Ctx): void {
  while (ctx.i < ctx.src.length && !ctx.failed) {
    const ch = peek(ctx)
    if (ch === '#') {
      scanLineComment(ctx)
      continue
    }
    if (ch === '"' || ch === "'") {
      scanPythonString(ctx, '')
      continue
    }
    if (scanNumber(ctx, false)) continue
    if (isIdentStart(ch, false)) {
      const ident = scanIdent(ctx, false)
      const prefix = ident.toLowerCase()
      if (PY_PREFIXES.has(prefix) && (peek(ctx) === '"' || peek(ctx) === "'")) {
        scanPythonString(ctx, ident)
        continue
      }
      emit(ctx, PY_KEYWORDS.has(ident) ? 'keyword' : 'plain', ident)
      continue
    }
    scanPlainRun(ctx, false)
  }
}

function scanPythonString(ctx: Ctx, prefix: string): void {
  const start = ctx.i - prefix.length
  const quote = peek(ctx)
  const triple = peek(ctx, 1) === quote && peek(ctx, 2) === quote
  const mark = triple ? quote + quote + quote : quote
  ctx.i += mark.length
  while (ctx.i < ctx.src.length) {
    const ch = peek(ctx)
    if (!triple && (ch === '\n' || ch === '\r')) break
    if (starts(ctx, mark)) {
      ctx.i += mark.length
      break
    }
    if (ch === '\\' && ctx.i + 1 < ctx.src.length) {
      ctx.i += 2
      continue
    }
    ctx.i++
  }
  emit(ctx, 'string', ctx.src.slice(start, ctx.i))
}

function scanShell(ctx: Ctx): void {
  while (ctx.i < ctx.src.length && !ctx.failed) {
    const ch = peek(ctx)
    if (ch === '#' && shellCommentStart(ctx)) {
      scanLineComment(ctx)
      continue
    }
    if (ch === "'") {
      scanQuoted(ctx, "'", true, false)
      continue
    }
    if (ch === '"') {
      scanQuoted(ctx, '"', true, true)
      continue
    }
    if (scanNumber(ctx, false)) continue
    if (isIdentStart(ch, false)) {
      const ident = scanIdent(ctx, false)
      emit(ctx, SHELL_KEYWORDS.has(ident) ? 'keyword' : 'plain', ident)
      continue
    }
    scanPlainRun(ctx, false)
  }
}

function shellCommentStart(ctx: Ctx): boolean {
  if (ctx.i === 0) return true
  const prev = ctx.src[ctx.i - 1] ?? ''
  return isSpace(prev) || prev === ';' || prev === '|' || prev === '&' || prev === '(' || prev === ')' || prev === '<' || prev === '>'
}

function scanRust(ctx: Ctx): void {
  while (ctx.i < ctx.src.length && !ctx.failed) {
    const ch = peek(ctx)
    if (starts(ctx, '//')) {
      scanLineComment(ctx)
      continue
    }
    if (starts(ctx, '/*')) {
      scanBlockComment(ctx, true)
      continue
    }
    if (ch === '"') {
      scanQuoted(ctx, '"', true, true)
      continue
    }
    if (ch === "'") {
      scanRustCharOrLifetime(ctx)
      continue
    }
    if (scanNumber(ctx, false)) continue
    if (isIdentStart(ch, false)) {
      const ident = scanIdent(ctx, false)
      if ((ident === 'r' || ident === 'br') && (peek(ctx) === '"' || peek(ctx) === '#')) {
        if (scanRustRaw(ctx, ident)) continue
      }
      if (ident === 'b' && peek(ctx) === '"') {
        const start = ctx.i - ident.length
        ctx.i++
        while (ctx.i < ctx.src.length) {
          const next = peek(ctx)
          if (next === '\n' || next === '\r') break
          if (next === '"') {
            ctx.i++
            break
          }
          if (next === '\\' && ctx.i + 1 < ctx.src.length) {
            ctx.i += 2
            continue
          }
          ctx.i++
        }
        emit(ctx, 'string', ctx.src.slice(start, ctx.i))
        continue
      }
      emit(ctx, RUST_KEYWORDS.has(ident) ? 'keyword' : 'plain', ident)
      continue
    }
    scanPlainRun(ctx, false)
  }
}

function scanRustRaw(ctx: Ctx, prefix: string): boolean {
  let hashes = 0
  let i = ctx.i
  while (ctx.src[i] === '#') {
    hashes++
    i++
    if (hashes > 16) return false
  }
  if (ctx.src[i] !== '"') return false
  const start = ctx.i - prefix.length
  i++
  const close = '"' + '#'.repeat(hashes)
  while (i < ctx.src.length && !ctx.src.startsWith(close, i)) i++
  if (ctx.src.startsWith(close, i)) i += close.length
  ctx.i = i
  emit(ctx, 'string', ctx.src.slice(start, ctx.i))
  return true
}

function scanRustCharOrLifetime(ctx: Ctx): void {
  const start = ctx.i
  const next = peek(ctx, 1)
  if (next === '\\') {
    ctx.i += 2
    while (ctx.i < ctx.src.length && peek(ctx) !== "'" && peek(ctx) !== '\n') ctx.i++
    if (peek(ctx) === "'") ctx.i++
    emit(ctx, 'string', ctx.src.slice(start, ctx.i))
    return
  }
  if (next && peek(ctx, 2) === "'" && next !== "'") {
    ctx.i += 3
    emit(ctx, 'string', ctx.src.slice(start, ctx.i))
    return
  }
  ctx.i++
  emit(ctx, 'plain', "'")
}

function scanC(ctx: Ctx): void {
  while (ctx.i < ctx.src.length && !ctx.failed) {
    const ch = peek(ctx)
    if (starts(ctx, '//')) {
      scanLineComment(ctx)
      continue
    }
    if (starts(ctx, '/*')) {
      scanBlockComment(ctx, false)
      continue
    }
    if (ch === '"' || ch === "'") {
      scanQuoted(ctx, ch, false, true)
      continue
    }
    if (ch === '#' && atDirectiveStart(ctx)) {
      emit(ctx, 'plain', '#')
      ctx.i++
      while (peek(ctx) === ' ' || peek(ctx) === '\t') {
        emit(ctx, 'plain', peek(ctx))
        ctx.i++
      }
      if (isIdentStart(peek(ctx), false)) {
        const ident = scanIdent(ctx, false)
        emit(ctx, C_DIRECTIVES.has(ident) ? 'keyword' : 'plain', ident)
      }
      continue
    }
    if (scanNumber(ctx, false)) continue
    if (isIdentStart(ch, false)) {
      const ident = scanIdent(ctx, false)
      emit(ctx, C_KEYWORDS.has(ident) ? 'keyword' : 'plain', ident)
      continue
    }
    scanPlainRun(ctx, false)
  }
}

function atDirectiveStart(ctx: Ctx): boolean {
  let j = ctx.i - 1
  while (j >= 0 && (ctx.src[j] === ' ' || ctx.src[j] === '\t')) j--
  return j < 0 || ctx.src[j] === '\n' || ctx.src[j] === '\r'
}
