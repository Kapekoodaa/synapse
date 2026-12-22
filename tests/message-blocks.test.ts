import {readFileSync} from 'node:fs'
import {dirname, join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {createElement} from 'react'
import {renderToStaticMarkup} from 'react-dom/server'
import {describe, expect, it} from 'vitest'
import {copyPlainText, MessageBody} from '../apps/web/src/MessageBody'
import {parseInline, parseMessage, type Block, type Inline} from '../apps/web/src/messageBlocks'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')

function markup(text: string): string {
  return renderToStaticMarkup(createElement(MessageBody, {text}))
}

function texts(nodes: Inline[]): string {
  return nodes
    .map((node) => (node.type === 'strong' ? texts(node.children) : node.text))
    .join('')
}

function blockText(block: Block): string {
  if (block.type === 'code') return block.text
  if (block.type === 'rule') return ''
  if (block.type === 'list') return block.items.map((item) => texts(item)).join('\n')
  return texts(block.children)
}

describe('parseMessage', () => {
  it('parses headings, paragraphs, lists, bold and inline code', () => {
    const blocks = parseMessage('# Title\n\nHello **world** and `code`.\n\n- one\n- two\n\n1. first\n2. second')
    expect(blocks.map((b) => b.type)).toEqual(['heading', 'paragraph', 'list', 'list'])
    expect(blocks[0]).toMatchObject({type: 'heading', level: 1})
    expect(blockText(blocks[1]!)).toBe('Hello world and code.')
    expect(blocks[2]).toMatchObject({type: 'list', ordered: false})
    expect(blocks[3]).toMatchObject({type: 'list', ordered: true, start: 1})
  })

  it('keeps fenced code whitespace and language labels', () => {
    const blocks = parseMessage('```ts\n  const x = 1\n\n  return x\n```')
    expect(blocks).toEqual([{type: 'code', language: 'ts', text: '  const x = 1\n\n  return x'}])
  })

  it('treats an unclosed fence as code through the end', () => {
    const blocks = parseMessage('intro\n\n```js\nconst n = 1\nstill going')
    expect(blocks[1]).toEqual({type: 'code', language: 'js', text: 'const n = 1\nstill going'})
  })

  it('leaves unmatched bold and ticks as literal text', () => {
    expect(parseInline('keep **open and `tick')).toEqual([{type: 'text', text: 'keep **open and `tick'}])
    expect(parseInline('****')).toEqual([{type: 'text', text: '****'}])
  })

  it('preserves paragraph line breaks', () => {
    const blocks = parseMessage('line one\nline two')
    expect(blocks).toHaveLength(1)
    expect(blockText(blocks[0]!)).toBe('line one\nline two')
  })

  it('renders malformed markdown without dropping content', () => {
    const src = '###\n\n[]()\n\n***\n\n> quoted\n\nnot a [link'
    const blocks = parseMessage(src)
    const joined = blocks.map((block) => (block.type === 'rule' ? '---' : blockText(block))).join('\n')
    expect(joined).toContain('quoted')
    expect(joined).toContain('not a [link')
  })

  it('stays linear on long pathological input', () => {
    const src = 'x' + '['.repeat(20_000) + '`'.repeat(20_000) + '*'.repeat(20_000)
    const start = Date.now()
    const blocks = parseMessage(src)
    expect(Date.now() - start).toBeLessThan(1000)
    expect(blockText(blocks[0]!).length).toBe(src.length)
  })

  it('falls back to a single paragraph above the parse cap', () => {
    const src = '# hi\n' + 'a'.repeat(400_001)
    const blocks = parseMessage(src)
    expect(blocks).toHaveLength(1)
    expect(blocks[0]?.type).toBe('paragraph')
  })
})

describe('MessageBody', () => {
  it('renders safe React text and never emits HTML, images or navigable links', () => {
    const html = markup(
      '<script>alert(1)</script>\n\n<img src="https://evil.example/x.png">\n\n[click](javascript:alert(1))\n\n![pic](https://evil.example/a.png)\n\n<https://evil.example>',
    )
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;')
    expect(html).toContain('&lt;img src=&quot;https://evil.example/x.png&quot;&gt;')
    expect(html).toContain('click')
    expect(html).not.toContain('click)')
    expect(html).toContain('pic')
    expect(html).toContain('https://evil.example')
    expect(html).not.toContain('<script')
    expect(html).not.toContain('<img')
    expect(html).not.toContain('<a ')
    expect(html).not.toContain('href=')
    expect(html).not.toContain('javascript:alert(1)')
    expect(markup('[x](javascript:alert(1))')).toContain('>x</span>')
  })

  it('shows a language label and Copy code control for fenced blocks', () => {
    const html = markup('```python\nprint(1)\n```')
    expect(html).toContain('python')
    expect(html).toContain('Copy code')
    const code = html.match(/<code>([\s\S]*?)<\/code>/)?.[1]
    expect(code).toContain('class="code-tok ')
    expect(code?.replace(/<\/?span\b[^>]*>/g, '')).toBe('print(1)')
    expect(html).toContain('<button type="button"')
    expect(html).toContain('tabindex="0"')
    expect(html).toContain('aria-label="python code"')
  })

  it('keeps visible reply text used by session tests', () => {
    const html = markup('Finished complete work')
    expect(html).toContain('Finished complete work')
    expect(markup('STUB-FIXTURE-FINAL')).toContain('STUB-FIXTURE-FINAL')
  })

  it('escapes markup inside code instead of interpreting it', () => {
    const html = markup('```\n<div onclick="alert(1)">x</div>\n```')
    expect(html).toContain('&lt;div onclick=&quot;alert(1)&quot;&gt;x&lt;/div&gt;')
    expect(html).not.toContain('<div onclick')
  })

  it('does not use raw HTML injection APIs', () => {
    const src = readFileSync(join(root, 'apps/web/src/MessageBody.tsx'), 'utf8')
    expect(src).not.toMatch(/dangerouslySetInnerHTML|innerHTML|insertAdjacentHTML|document\.write/)
  })
})

describe('copyPlainText', () => {
  it('returns false when clipboard access is unavailable', async () => {
    await expect(copyPlainText('secret-code')).resolves.toBe(false)
  })

  it('writes through the clipboard API when it is available', async () => {
    const writes: string[] = []
    const original = Object.getOwnPropertyDescriptor(globalThis, 'navigator')
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: {
        clipboard: {
          writeText: async (value: string) => {
            writes.push(value)
          },
        },
      },
    })
    try {
      await expect(copyPlainText('print(1)')).resolves.toBe(true)
      expect(writes).toEqual(['print(1)'])
    } finally {
      if (original) Object.defineProperty(globalThis, 'navigator', original)
    }
  })

  it('falls back when clipboard writing fails', async () => {
    const original = Object.getOwnPropertyDescriptor(globalThis, 'navigator')
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: {
        clipboard: {
          writeText: async () => {
            throw new Error('denied')
          },
        },
      },
    })
    try {
      await expect(copyPlainText('print(1)')).resolves.toBe(false)
    } finally {
      if (original) Object.defineProperty(globalThis, 'navigator', original)
    }
  })
})
