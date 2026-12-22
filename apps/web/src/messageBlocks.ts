export type Inline =
  | {type: 'text'; text: string}
  | {type: 'code'; text: string}
  | {type: 'strong'; children: Inline[]}

export type Block =
  | {type: 'paragraph'; children: Inline[]}
  | {type: 'heading'; level: 1 | 2 | 3 | 4 | 5 | 6; children: Inline[]}
  | {type: 'list'; ordered: boolean; start: number; items: Inline[][]}
  | {type: 'code'; language: string; text: string}
  | {type: 'quote'; children: Inline[]}
  | {type: 'rule'}

const MAX_PARSE = 400_000
const MAX_INLINE_DEPTH = 8

type Fence = {mark: string; language: string}

export function parseMessage(text: string): Block[] {
  if (!text) return []
  if (text.length > MAX_PARSE) return [{type: 'paragraph', children: [{type: 'text', text}]}]
  const lines = splitLines(text)
  const blocks: Block[] = []
  let i = 0
  while (i < lines.length) {
    const line = lines[i]!
    if (isBlank(line)) {
      i++
      continue
    }
    const fence = readFence(line)
    if (fence) {
      const body: string[] = []
      i++
      while (i < lines.length && !closesFence(lines[i]!, fence.mark)) {
        body.push(lines[i]!)
        i++
      }
      if (i < lines.length) i++
      blocks.push({type: 'code', language: fence.language, text: body.join('\n')})
      continue
    }
    if (isRule(line)) {
      blocks.push({type: 'rule'})
      i++
      continue
    }
    const heading = readHeading(line)
    if (heading) {
      blocks.push({type: 'heading', level: heading.level, children: parseInline(heading.text)})
      i++
      continue
    }
    if (isQuote(line)) {
      const quoted: string[] = []
      while (i < lines.length && (isQuote(lines[i]!) || (!isBlank(lines[i]!) && quoted.length > 0 && !startsBlock(lines[i]!)))) {
        quoted.push(stripQuote(lines[i]!))
        i++
      }
      blocks.push({type: 'quote', children: parseInline(quoted.join('\n'))})
      continue
    }
    const item = readListItem(line)
    if (item) {
      const items: Inline[][] = [parseInline(item.text)]
      const ordered = item.ordered
      const start = item.start
      i++
      while (i < lines.length) {
        const next = lines[i]!
        if (isBlank(next)) {
          const peek = lines[i + 1]
          if (peek !== undefined && readListItem(peek)?.ordered === ordered) {
            i++
            continue
          }
          break
        }
        const more = readListItem(next)
        if (more && more.ordered === ordered) {
          items.push(parseInline(more.text))
          i++
          continue
        }
        if (!startsBlock(next) && !isBlank(next)) {
          const last = items[items.length - 1]!
          last.push({type: 'text', text: '\n' + next.trimStart()})
          i++
          continue
        }
        break
      }
      blocks.push({type: 'list', ordered, start, items})
      continue
    }
    const para: string[] = [line]
    i++
    while (i < lines.length && !isBlank(lines[i]!) && !startsBlock(lines[i]!)) {
      para.push(lines[i]!)
      i++
    }
    blocks.push({type: 'paragraph', children: parseInline(para.join('\n'))})
  }
  return blocks
}

export function parseInline(src: string, depth = 0): Inline[] {
  const out: Inline[] = []
  let i = 0
  let text = ''
  let openStar = true
  let openUnder = true
  let openDest = true
  let openAuto = true
  const flush = () => {
    if (!text) return
    out.push({type: 'text', text})
    text = ''
  }
  while (i < src.length) {
    const ch = src[i]!
    if (ch === '\\' && i + 1 < src.length) {
      text += src[i + 1]
      i += 2
      continue
    }
    if (ch === '`') {
      const n = runLength(src, i, '`')
      const close = findRun(src, i + n, '`', n)
      if (close !== -1) {
        flush()
        out.push({type: 'code', text: src.slice(i + n, close)})
        i = close + n
        continue
      }
      text += src.slice(i, i + n)
      i += n
      continue
    }
    if (depth < MAX_INLINE_DEPTH && openStar && src.startsWith('**', i)) {
      const close = src.indexOf('**', i + 2)
      if (close !== -1 && close > i + 2) {
        flush()
        out.push({type: 'strong', children: parseInline(src.slice(i + 2, close), depth + 1)})
        i = close + 2
        continue
      }
      if (close === -1) openStar = false
    }
    if (depth < MAX_INLINE_DEPTH && openUnder && src.startsWith('__', i)) {
      const close = src.indexOf('__', i + 2)
      if (close !== -1 && close > i + 2) {
        flush()
        out.push({type: 'strong', children: parseInline(src.slice(i + 2, close), depth + 1)})
        i = close + 2
        continue
      }
      if (close === -1) openUnder = false
    }
    if (ch === '!' && src[i + 1] === '[' && openDest) {
      const image = readDest(src, i + 1)
      if (image) {
        flush()
        const alt = image.label.trim()
        out.push({type: 'text', text: alt || image.dest})
        i = image.next
        continue
      }
      if (src.indexOf(']', i + 2) === -1) openDest = false
    }
    if (ch === '[' && openDest) {
      const link = readDest(src, i)
      if (link) {
        flush()
        const label = link.label.trim() ? parseInline(link.label, depth + 1) : [{type: 'text' as const, text: link.dest}]
        out.push(...label)
        i = link.next
        continue
      }
      if (src.indexOf(']', i + 1) === -1) openDest = false
    }
    if (ch === '<' && openAuto) {
      const auto = readAuto(src, i)
      if (auto) {
        flush()
        out.push({type: 'text', text: auto.text})
        i = auto.next
        continue
      }
      if (src.indexOf('>', i + 1) === -1) openAuto = false
    }
    text += ch
    i++
  }
  flush()
  return out
}

function splitLines(text: string): string[] {
  const lines: string[] = []
  let start = 0
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) !== 10) continue
    let end = i
    if (end > start && text.charCodeAt(end - 1) === 13) end--
    lines.push(text.slice(start, end))
    start = i + 1
  }
  lines.push(text.slice(start))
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
  const n = runLength(line, indent, markChar)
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
  const extra = runLength(rest, 0, mark[0]!)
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

function readHeading(line: string): {level: 1 | 2 | 3 | 4 | 5 | 6; text: string} | null {
  const indent = indentOf(line)
  if (indent > 3) return null
  const n = runLength(line, indent, '#')
  if (n < 1 || n > 6) return null
  const next = line[indent + n]
  if (next !== undefined && next !== ' ' && next !== '\t') return null
  let text = line.slice(indent + n).trim()
  while (text.endsWith('#')) text = text.slice(0, -1).trimEnd()
  return {level: n as 1 | 2 | 3 | 4 | 5 | 6, text}
}

function isQuote(line: string): boolean {
  const indent = indentOf(line)
  return indent <= 3 && line[indent] === '>'
}

function stripQuote(line: string): string {
  if (!isQuote(line)) return line
  const indent = indentOf(line)
  let i = indent + 1
  if (line[i] === ' ') i++
  return line.slice(i)
}

function readListItem(line: string): {ordered: boolean; start: number; text: string} | null {
  const indent = indentOf(line)
  const ch = line[indent]
  if (ch === '-' || ch === '*' || ch === '+') {
    const next = line[indent + 1]
    if (next !== ' ' && next !== '\t') return null
    return {ordered: false, start: 1, text: line.slice(indent + 2)}
  }
  let i = indent
  if (i >= line.length || line[i]! < '0' || line[i]! > '9') return null
  let start = 0
  while (i < line.length && line[i]! >= '0' && line[i]! <= '9') {
    start = start * 10 + (line.charCodeAt(i) - 48)
    i++
    if (i - indent > 9) return null
  }
  const sep = line[i]
  if (sep !== '.' && sep !== ')') return null
  const next = line[i + 1]
  if (next !== ' ' && next !== '\t') return null
  return {ordered: true, start: start || 1, text: line.slice(i + 2)}
}

function startsBlock(line: string): boolean {
  return Boolean(readFence(line) || isRule(line) || readHeading(line) || isQuote(line) || readListItem(line))
}

function runLength(src: string, i: number, ch: string): number {
  let n = 0
  while (src[i + n] === ch) n++
  return n
}

function findRun(src: string, from: number, ch: string, n: number): number {
  let i = from
  while (i < src.length) {
    if (src[i] !== ch) {
      i++
      continue
    }
    const run = runLength(src, i, ch)
    if (run === n) return i
    i += run
  }
  return -1
}

function readDest(src: string, i: number): {label: string; dest: string; next: number} | null {
  if (src[i] !== '[') return null
  let j = i + 1
  while (j < src.length && src[j] !== ']') {
    if (src[j] === '\\') j++
    j++
  }
  if (src[j] !== ']' || src[j + 1] !== '(') return null
  let k = j + 2
  let depth = 1
  while (k < src.length && depth > 0) {
    if (src[k] === '(') depth++
    else if (src[k] === ')') depth--
    if (depth > 0) k++
  }
  if (depth !== 0) return null
  return {label: src.slice(i + 1, j), dest: src.slice(j + 2, k).trim(), next: k + 1}
}

function readAuto(src: string, i: number): {text: string; next: number} | null {
  const end = src.indexOf('>', i + 1)
  if (end === -1) return null
  const inner = src.slice(i + 1, end)
  if (!inner || inner.includes(' ') || inner.includes('\n')) return null
  if (inner.includes('://') || inner.startsWith('mailto:')) return {text: inner, next: end + 1}
  return null
}
