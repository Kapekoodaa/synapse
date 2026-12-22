import {readFileSync} from 'node:fs'
import {dirname, join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {createElement} from 'react'
import {renderToStaticMarkup} from 'react-dom/server'
import {describe, expect, it} from 'vitest'
import {CodeText} from '../apps/web/src/CodeText'
import {
  MAX_CODE_CHARS,
  MAX_CODE_LINE,
  MAX_CODE_TOKENS,
  resolveCodeLanguage,
  tokenizeCode,
  type CodeToken,
} from '../apps/web/src/codeTokens'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')

function joined(tokens: CodeToken[]): string {
  return tokens.map((token) => token.text).join('')
}

function kinds(tokens: CodeToken[], kind: CodeToken['kind']): string[] {
  return tokens.filter((token) => token.kind === kind).map((token) => token.text)
}

function markup(text: string, language?: string): string {
  return renderToStaticMarkup(createElement(CodeText, {text, language}))
}

function markupText(html: string): string {
  return html
    .replace(/<\/?span\b[^>]*>/g, '')
    .replace(/&quot;/g, '"')
    .replace(/&#x27;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
}

function lin(channel: number): number {
  const value = channel / 255
  return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
}

function luminance(hex: string): number {
  const n = Number.parseInt(hex.slice(1), 16)
  return 0.2126 * lin(n >> 16) + 0.7152 * lin((n >> 8) & 255) + 0.0722 * lin(n & 255)
}

function contrast(a: string, b: string): number {
  const left = luminance(a)
  const right = luminance(b)
  const [hi, lo] = left > right ? [left, right] : [right, left]
  return (hi + 0.05) / (lo + 0.05)
}

function mix(bg: string, fg: string, amount: number): string {
  const base = Number.parseInt(bg.slice(1), 16)
  const over = Number.parseInt(fg.slice(1), 16)
  const channel = (shift: number) => {
    const from = (base >> shift) & 255
    const to = (over >> shift) & 255
    return Math.round(from * (1 - amount) + to * amount)
  }
  return '#' + [channel(16), channel(8), channel(0)].map((value) => value.toString(16).padStart(2, '0')).join('')
}

describe('resolveCodeLanguage', () => {
  it('maps fence labels and file paths onto supported families', () => {
    expect(resolveCodeLanguage('ts')).toBe('js')
    expect(resolveCodeLanguage('JavaScript')).toBe('js')
    expect(resolveCodeLanguage('apps/web/src/App.tsx')).toBe('js')
    expect(resolveCodeLanguage('src\\lib.rs')).toBe('rust')
    expect(resolveCodeLanguage('notes.json')).toBe('json')
    expect(resolveCodeLanguage('script.py')).toBe('python')
    expect(resolveCodeLanguage('setup.sh')).toBe('shell')
    expect(resolveCodeLanguage('main.c')).toBe('c')
    expect(resolveCodeLanguage('readme.md')).toBe('plain')
    expect(resolveCodeLanguage('')).toBe('plain')
    expect(resolveCodeLanguage(undefined)).toBe('plain')
  })
})

describe('tokenizeCode fidelity', () => {
  const samples: Array<[string, string]> = [
    ['js', 'const x = 1\n\n  return x\n'],
    ['ts', 'type Id = string\nexport function hi(name: string) {\n  return `hi ${name}`\n}\n'],
    ['json', '{\n  "ok": true,\n  "n": 2\n}\n'],
    ['python', 'def greet(name):\n    return f"hi {name}"  # note\n'],
    ['shell', 'if [ -n "$1" ]; then\n  echo "$1" # ok\nfi\n'],
    ['rust', 'fn main() {\n    let s = r#"a "b" c"#;\n    println!("{s}");\n}\n'],
    ['c', '#include <stdio.h>\nint main(void) {\n  return 0; // done\n}\n'],
    ['plain', 'keep\tspaces  and\nnewlines\n'],
  ]

  it('reconstructs the original text for supported and plain languages', () => {
    for (const [language, text] of samples) {
      expect(joined(tokenizeCode(text, language))).toBe(text)
      expect(markupText(markup(text, language))).toBe(text)
    }
  })

  it('preserves tabs, blank lines and trailing spaces in markup', () => {
    const text = 'const\tx = 1  \n\nreturn x\n'
    const html = markup(text, 'js')
    expect(html).not.toMatch(/<\/?(pre|code)\b/)
    expect(html).toContain('code-tok-keyword')
    expect(html).toContain('code-tok-number')
    expect(markupText(html)).toBe(text)
  })
})

describe('plain and unsupported fallback', () => {
  it('returns a single plain token for unknown or missing languages', () => {
    const text = 'const x = 1 // still plain'
    expect(tokenizeCode(text)).toEqual([{kind: 'plain', text}])
    expect(tokenizeCode(text, 'markdown')).toEqual([{kind: 'plain', text}])
    expect(tokenizeCode(text, 'notes/todo.md')).toEqual([{kind: 'plain', text}])
    expect(markup(text, 'txt')).toBe(text)
    expect(markup(text)).toBe(text)
  })
})

describe('strings comments and keywords', () => {
  it('does not treat comment markers inside strings as comments', () => {
    const js = tokenizeCode('const s = "not // a comment /* still */"', 'js')
    expect(kinds(js, 'string')).toEqual(['"not // a comment /* still */"'])
    expect(kinds(js, 'comment')).toEqual([])

    const py = tokenizeCode('msg = \'# not a comment\'\n# real', 'python')
    expect(kinds(py, 'string')).toEqual(["'# not a comment'"])
    expect(kinds(py, 'comment')).toEqual(['# real'])

    const sh = tokenizeCode('echo \'# keep\' # drop', 'shell')
    expect(kinds(sh, 'string')).toEqual(["'# keep'"])
    expect(kinds(sh, 'comment')).toEqual(['# drop'])
  })

  it('keeps quotes and comment markers inside comments', () => {
    const tokens = tokenizeCode('/* "quoted" // still comment */\nlet n = 1', 'js')
    expect(kinds(tokens, 'comment')).toEqual(['/* "quoted" // still comment */'])
    expect(kinds(tokens, 'keyword')).toEqual(['let'])
    expect(kinds(tokens, 'number')).toEqual(['1'])
  })

  it('handles escaped quotes, templates, python triples and rust raw strings', () => {
    expect(kinds(tokenizeCode('const s = \'it\\\'s\'', 'js'), 'string')).toEqual(["'it\\'s'"])
    expect(joined(tokenizeCode('const s = `hi ${name}`', 'js'))).toBe('const s = `hi ${name}`')
    expect(kinds(tokenizeCode('const s = `hi ${name}`', 'js'), 'string')).toEqual(['`hi ', '`'])
    expect(kinds(tokenizeCode('doc = """keep # hash"""\n', 'python'), 'string')).toEqual(['"""keep # hash"""'])
    expect(kinds(tokenizeCode('let s = r#"a "b" // c"#;', 'rust'), 'string')).toEqual(['r#"a "b" // c"#'])
  })

  it('colors JSON literals and leaves unsupported punctuation as text', () => {
    const tokens = tokenizeCode('{"ok": true, "n": 3, "z": null}', 'json')
    expect(kinds(tokens, 'keyword')).toEqual(['true', 'null'])
    expect(kinds(tokens, 'number')).toEqual(['3'])
    expect(kinds(tokens, 'string')).toEqual(['"ok"', '"n"', '"z"'])
  })

  it('escapes HTML and never emits pre or code wrappers', () => {
    const text = 'const s = "<script>alert(1)</script>"'
    const html = markup(text, 'js')
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;')
    expect(html).not.toContain('<script')
    expect(html).not.toMatch(/<\/?(pre|code)\b/)
    expect(markupText(html)).toBe(text)
  })
})

describe('large input safety', () => {
  it('falls back to plain text above the character, line and token caps', () => {
    const huge = 'const x = 1\n'.repeat(Math.ceil((MAX_CODE_CHARS + 20) / 12))
    expect(huge.length).toBeGreaterThan(MAX_CODE_CHARS)
    expect(tokenizeCode(huge, 'js')).toEqual([{kind: 'plain', text: huge}])

    const longLine = 'const x = "' + 'a'.repeat(MAX_CODE_LINE + 8) + '"'
    expect(tokenizeCode(longLine, 'js')).toEqual([{kind: 'plain', text: longLine}])

    const dense = 'if '.repeat(MAX_CODE_TOKENS)
    expect(tokenizeCode(dense, 'js')).toEqual([{kind: 'plain', text: dense}])
  })

  it('stays linear on unclosed comments, quotes and repeated markers', () => {
    const src = '/*' + '"'.repeat(8_000) + '`' + '${'.repeat(2_000) + 'x'.repeat(2_000)
    const start = Date.now()
    const tokens = tokenizeCode(src, 'js')
    expect(Date.now() - start).toBeLessThan(1000)
    expect(joined(tokens)).toBe(src)
    expect(markupText(markup(src, 'js'))).toBe(src)
  })
})

describe('token colors', () => {
  it('keeps comment, string, keyword and number colors readable on graphite and selected lines', () => {
    const css = readFileSync(join(root, 'apps/web/src/codeText.css'), 'utf8')
    const colors = [...css.matchAll(/#([0-9a-fA-F]{6})/g)].map((match) => '#' + match[1]!.toLowerCase())
    expect(colors.length).toBeGreaterThanOrEqual(4)
    const selected = mix('#141517', '#c2ef85', 0.12)
    const backgrounds = ['#18191b', '#1d1f21', '#141517', selected]
    for (const color of colors) {
      for (const background of backgrounds) {
        expect(contrast(color, background)).toBeGreaterThanOrEqual(4.5)
      }
    }
    expect(css).toContain('forced-colors: active')
    expect(css).toContain('CanvasText')
  })
})
