import {parseLinks} from '../../../packages/shared/src/links'
import {normalizePath, type NoteIndex} from '../../../packages/shared/src/noteIndex'
import type {Note} from '../../../packages/shared/src/model'

export type Inline =
  | {type: 'text'; text: string}
  | {type: 'code'; text: string}
  | {type: 'wiki'; target: string; label: string}

export type ListItem = {
  task: boolean
  checked: boolean
  start: number
  end: number
}

export type Block =
  | {type: 'heading'; level: 1 | 2 | 3 | 4 | 5 | 6; start: number; end: number}
  | {type: 'paragraph'; start: number; end: number}
  | {type: 'list'; ordered: boolean; start: number; items: ListItem[]}
  | {type: 'code'; language: string; text: string}
  | {type: 'quote'; parts: {start: number; end: number}[]}
  | {type: 'rule'}

export type WikiResolution =
  | {status: 'resolved'; note: Note; matches: Note[]}
  | {status: 'missing'; matches: Note[]}
  | {status: 'ambiguous'; matches: Note[]}

type Line = {text: string; start: number; end: number}
type Fence = {mark: string; language: string}

const MAX_PARSE = 400_000

export function parsePreview(text: string): Block[] {
  if (!text) return []
  if (text.length > MAX_PARSE) return [{type: 'paragraph', start: 0, end: text.length}]
  const lines = splitLines(text)
  const blocks: Block[] = []
  let i = 0
  while (i < lines.length) {
    const line = lines[i]!
    if (isBlank(line.text)) {
      i++
      continue
    }
    const fence = readFence(line.text)
    if (fence) {
      const body: string[] = []
      i++
      while (i < lines.length && !closesFence(lines[i]!.text, fence.mark)) {
        body.push(lines[i]!.text)
        i++
      }
      if (i < lines.length) i++
      blocks.push({type: 'code', language: fence.language, text: body.join('\n')})
      continue
    }
    if (isRule(line.text)) {
      blocks.push({type: 'rule'})
      i++
      continue
    }
    const heading = readHeading(line)
    if (heading) {
      blocks.push(heading)
      i++
      continue
    }
    if (isQuote(line.text)) {
      const parts = [{start: quoteContentStart(line), end: line.end}]
      i++
      while (i < lines.length && (isQuote(lines[i]!.text) || (!isBlank(lines[i]!.text) && !startsBlock(lines[i]!.text)))) {
        const next = lines[i]!
        parts.push({start: isQuote(next.text) ? quoteContentStart(next) : next.start, end: next.end})
        i++
      }
      blocks.push({type: 'quote', parts})
      continue
    }
    const item = readListItem(line)
    if (item) {
      const items: ListItem[] = [item]
      const ordered = itemOrdered(line.text)
      const start = ordered ? listStart(line.text) : 1
      i++
      while (i < lines.length) {
        const next = lines[i]!
        if (isBlank(next.text)) {
          const peek = lines[i + 1]
          if (peek && readListItem(peek) && itemOrdered(peek.text) === ordered) {
            i++
            continue
          }
          break
        }
        const more = readListItem(next)
        if (more && itemOrdered(next.text) === ordered) {
          items.push(more)
          i++
          continue
        }
        if (!startsBlock(next.text)) {
          const last = items[items.length - 1]!
          last.end = next.end
          i++
          continue
        }
        break
      }
      blocks.push({type: 'list', ordered, start, items})
      continue
    }
    const start = line.start
    let end = line.end
    i++
    while (i < lines.length && !isBlank(lines[i]!.text) && !startsBlock(lines[i]!.text)) {
      end = lines[i]!.end
      i++
    }
    blocks.push({type: 'paragraph', start, end})
  }
  return blocks
}

export function parsePreviewInlines(body: string, start: number, end: number, links = parseLinks(body)): Inline[] {
  const out: Inline[] = []
  let i = start
  let text = ''
  let linkIndex = 0
  while (linkIndex < links.length && links[linkIndex]!.end <= start) linkIndex++
  const flush = () => {
    if (!text) return
    out.push({type: 'text', text})
    text = ''
  }
  while (i < end) {
    const ch = body[i]!
    if (ch === '\\' && i + 1 < end) {
      text += body[i + 1]
      i += 2
      continue
    }
    if (ch === '`') {
      const n = runLength(body, i, '`', end)
      const close = findRun(body, i + n, end, '`', n)
      if (close !== -1) {
        flush()
        out.push({type: 'code', text: body.slice(i + n, close)})
        i = close + n
        continue
      }
      text += body.slice(i, i + n)
      i += n
      continue
    }
    const link = links[linkIndex]
    if (link && link.start === i && link.end <= end) {
      flush()
      out.push({type: 'wiki', target: link.target, label: link.label})
      i = link.end
      linkIndex++
      continue
    }
    if (ch === '!' && body[i + 1] === '[') {
      const image = readMarkdownDest(body, i + 1, end)
      if (image) {
        flush()
        const alt = image.label.trim()
        out.push({type: 'text', text: alt || image.dest})
        i = image.next
        continue
      }
    }
    if (ch === '[') {
      const dest = readMarkdownDest(body, i, end)
      if (dest) {
        flush()
        const label = dest.label.trim() || dest.dest
        if (label) out.push({type: 'text', text: label})
        i = dest.next
        continue
      }
    }
    if (ch === '<') {
      const auto = readAuto(body, i, end)
      if (auto) {
        flush()
        out.push({type: 'text', text: auto})
        i = body.indexOf('>', i + 1) + 1
        continue
      }
    }
    text += ch
    i++
  }
  flush()
  return out
}

export function resolveWikiTarget(index: NoteIndex, target: string, from?: Note): WikiResolution {
  const key = cleanTarget(target)
  if (!key) return {status: 'missing', matches: []}
  if (key.includes('/')) {
    const direct = index.byPath.get(key) ?? []
    if (direct.length === 1) return {status: 'resolved', note: direct[0]!, matches: direct}
    if (direct.length > 1) return {status: 'ambiguous', matches: direct}
    if (!from) return {status: 'missing', matches: []}
    return classify(index.byPath.get(joinPath(folderOf(from.path), key)))
  }
  if (from) {
    const local = index.byLocal.get(`${folderOf(from.path)}\0${key}`) ?? []
    if (local.length === 1) return {status: 'resolved', note: local[0]!, matches: local}
    if (local.length > 1) return {status: 'ambiguous', matches: local}
  }
  return classify(index.byBase.get(key))
}

export function wikiStatusLabel(status: WikiResolution['status']): string {
  if (status === 'missing') return 'missing'
  if (status === 'ambiguous') return 'ambiguous'
  return ''
}

function classify(matches: Note[] | undefined): WikiResolution {
  if (!matches || matches.length === 0) return {status: 'missing', matches: []}
  if (matches.length === 1) return {status: 'resolved', note: matches[0]!, matches}
  return {status: 'ambiguous', matches}
}

function pathKey(path: string): string {
  return normalizePath(path).toLowerCase()
}

function folderOf(path: string): string {
  const key = pathKey(path)
  const i = key.lastIndexOf('/')
  return i === -1 ? '' : key.slice(0, i)
}

function cleanTarget(target: string): string {
  const pipe = target.indexOf('|')
  const raw = pipe === -1 ? target : target.slice(0, pipe)
  const hash = raw.indexOf('#')
  return pathKey(hash === -1 ? raw : raw.slice(0, hash))
}

function joinPath(folder: string, rel: string): string {
  const out: string[] = []
  for (const part of `${folder}/${rel}`.split('/')) {
    if (!part || part === '.') continue
    if (part === '..') out.pop()
    else out.push(part)
  }
  return out.join('/')
}

function splitLines(text: string): Line[] {
  const lines: Line[] = []
  let start = 0
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) !== 10) continue
    let end = i
    if (end > start && text.charCodeAt(end - 1) === 13) end--
    lines.push({text: text.slice(start, end), start, end})
    start = i + 1
  }
  lines.push({text: text.slice(start), start, end: text.length})
  return lines
}

function isBlank(line: string): boolean {
  for (let i = 0; i < line.length; i++) {
    const c = line[i]!
    if (c !== ' ' && c !== '\t') return false
  }
  return true
}

function indentOf(line: string): number {
  let n = 0
  while (n < line.length && (line[n] === ' ' || line[n] === '\t')) n++
  return n
}

function readFence(line: string): Fence | null {
  const indent = indentOf(line)
  if (indent > 3) return null
  const markChar = line[indent]
  if (markChar !== '`' && markChar !== '~') return null
  const n = runLength(line, indent, markChar, line.length)
  if (n < 3) return null
  if (markChar === '`' && line.includes('`', indent + n)) return null
  const info = line.slice(indent + n).trim()
  let language = info
  for (let i = 0; i < info.length; i++) {
    const c = info[i]!
    if (c === ' ' || c === '\t') {
      language = info.slice(0, i)
      break
    }
  }
  return {mark: markChar.repeat(n), language: language.slice(0, 40)}
}

function closesFence(line: string, mark: string): boolean {
  const indent = indentOf(line)
  if (indent > 3) return false
  const rest = line.slice(indent)
  if (!rest.startsWith(mark)) return false
  const extra = runLength(rest, 0, mark[0]!, rest.length)
  if (extra < mark.length) return false
  return isBlank(rest.slice(extra))
}

function isRule(line: string): boolean {
  const indent = indentOf(line)
  if (indent > 3) return false
  let ch = ''
  let n = 0
  for (let i = indent; i < line.length; i++) {
    const c = line[i]!
    if (c === ' ' || c === '\t') continue
    if (!ch) {
      if (c !== '-' && c !== '*' && c !== '_') return false
      ch = c
    } else if (c !== ch) return false
    n++
  }
  return n >= 3
}

function readHeading(line: Line): Extract<Block, {type: 'heading'}> | null {
  const indent = indentOf(line.text)
  if (indent > 3) return null
  const n = runLength(line.text, indent, '#', line.text.length)
  if (n < 1 || n > 6) return null
  const next = line.text[indent + n]
  if (next !== undefined && next !== ' ' && next !== '\t') return null
  let start = line.start + indent + n
  while (start < line.end && (line.text[start - line.start] === ' ' || line.text[start - line.start] === '\t')) start++
  let end = line.end
  while (end > start && (line.text[end - 1 - line.start] === ' ' || line.text[end - 1 - line.start] === '\t')) end--
  let hashEnd = end
  while (hashEnd > start && line.text[hashEnd - 1 - line.start] === '#') hashEnd--
  if (hashEnd < end && hashEnd > start && (line.text[hashEnd - 1 - line.start] === ' ' || line.text[hashEnd - 1 - line.start] === '\t')) {
    end = hashEnd
    while (end > start && (line.text[end - 1 - line.start] === ' ' || line.text[end - 1 - line.start] === '\t')) end--
  }
  return {type: 'heading', level: n as 1 | 2 | 3 | 4 | 5 | 6, start, end}
}

function isQuote(line: string): boolean {
  const indent = indentOf(line)
  return indent <= 3 && line[indent] === '>'
}

function quoteContentStart(line: Line): number {
  const indent = indentOf(line.text)
  let i = indent + 1
  if (line.text[i] === ' ') i++
  return line.start + i
}

function readListItem(line: Line): ListItem | null {
  const indent = indentOf(line.text)
  const ch = line.text[indent]
  let content = -1
  if (ch === '-' || ch === '*' || ch === '+') {
    const next = line.text[indent + 1]
    if (next !== ' ' && next !== '\t') return null
    content = indent + 2
  } else {
    let i = indent
    if (i >= line.text.length || line.text[i]! < '0' || line.text[i]! > '9') return null
    while (i < line.text.length && line.text[i]! >= '0' && line.text[i]! <= '9') {
      i++
      if (i - indent > 9) return null
    }
    const sep = line.text[i]
    if (sep !== '.' && sep !== ')') return null
    const next = line.text[i + 1]
    if (next !== ' ' && next !== '\t') return null
    content = i + 2
  }
  while (content < line.text.length && (line.text[content] === ' ' || line.text[content] === '\t')) content++
  const task = readTask(line.text, content)
  return {
    task: task !== null,
    checked: task === true,
    start: line.start + (task === null ? content : taskContentStart(line.text, content)),
    end: line.end,
  }
}

function readTask(line: string, content: number): boolean | null {
  if (line[content] !== '[' || line[content + 2] !== ']') return null
  const mark = line[content + 1]
  if (mark !== ' ' && mark !== 'x' && mark !== 'X') return null
  const next = line[content + 3]
  if (next !== undefined && next !== ' ' && next !== '\t') return null
  return mark === 'x' || mark === 'X'
}

function taskContentStart(line: string, content: number): number {
  let i = content + 3
  while (i < line.length && (line[i] === ' ' || line[i] === '\t')) i++
  return i
}

function itemOrdered(line: string): boolean {
  const indent = indentOf(line)
  const ch = line[indent]
  return ch !== '-' && ch !== '*' && ch !== '+'
}

function listStart(line: string): number {
  const indent = indentOf(line)
  let i = indent
  let start = 0
  while (i < line.length && line[i]! >= '0' && line[i]! <= '9') {
    start = start * 10 + (line.charCodeAt(i) - 48)
    i++
  }
  return start || 1
}

function startsBlock(line: string): boolean {
  return Boolean(readFence(line) || isRule(line) || readHeading({text: line, start: 0, end: line.length}) || isQuote(line) || readListItem({text: line, start: 0, end: line.length}))
}

function runLength(src: string, i: number, ch: string, end: number): number {
  let n = 0
  while (i + n < end && src[i + n] === ch) n++
  return n
}

function findRun(src: string, from: number, end: number, ch: string, n: number): number {
  let i = from
  while (i < end) {
    if (src[i] !== ch) {
      i++
      continue
    }
    const run = runLength(src, i, ch, end)
    if (run === n) return i
    i += run
  }
  return -1
}

function readMarkdownDest(src: string, i: number, end: number): {label: string; dest: string; next: number} | null {
  if (src[i] !== '[') return null
  let j = i + 1
  while (j < end && src[j] !== ']') {
    if (src[j] === '\\') j++
    j++
  }
  if (j >= end || src[j] !== ']' || src[j + 1] !== '(') return null
  let k = j + 2
  let depth = 1
  while (k < end && depth > 0) {
    if (src[k] === '(') depth++
    else if (src[k] === ')') depth--
    if (depth > 0) k++
  }
  if (k >= end || src[k] !== ')' || depth !== 0) return null
  return {label: src.slice(i + 1, j), dest: src.slice(j + 2, k).trim(), next: k + 1}
}

function readAuto(src: string, i: number, end: number): string | null {
  const close = src.indexOf('>', i + 1)
  if (close === -1 || close >= end) return null
  const inner = src.slice(i + 1, close)
  if (!inner || inner.includes(' ') || inner.includes('\n')) return null
  if (inner.includes('://') || inner.startsWith('mailto:')) return inner
  return null
}
