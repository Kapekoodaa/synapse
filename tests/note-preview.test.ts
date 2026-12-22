import {readFileSync} from 'node:fs'
import {dirname, join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {createElement} from 'react'
import {renderToStaticMarkup} from 'react-dom/server'
import {describe, expect, it} from 'vitest'
import {NotePreview} from '../apps/web/src/NotePreview'
import {parsePreview, parsePreviewInlines, resolveWikiTarget} from '../apps/web/src/notePreviewBlocks'
import {parseLinks} from '../packages/shared/src/links'
import {indexNotes, lookupNote} from '../packages/shared/src/noteIndex'
import type {Note} from '../packages/shared/src/model'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')

function note(id: string, path: string, body = '', extra: Partial<Note> = {}): Note {
  return {id, projectId: 'p1', title: id, path, kind: 'note', body, revision: 'r-' + id, updated: 1, ...extra}
}

function markup(body: string, notes: Note[], current = notes[0]!): string {
  return renderToStaticMarkup(createElement(NotePreview, {
    body,
    note: current,
    notes,
    onOpen: () => undefined,
  }))
}

function inlineText(body: string, start = 0, end = body.length): string {
  return parsePreviewInlines(body, start, end).map(node => node.type === 'wiki' ? node.label : node.text).join('')
}

describe('parsePreview', () => {
  it('parses headings, paragraphs, tasks, lists and fenced code', () => {
    const src = '# Title\n\nHello `code`.\n\n- [ ] open [[Alpha]]\n- [x] done\n\n1. first\n2. second\n\n```ts\n  const x = 1\n```'
    const blocks = parsePreview(src)
    expect(blocks.map(block => block.type)).toEqual(['heading', 'paragraph', 'list', 'list', 'code'])
    expect(blocks[0]).toMatchObject({type: 'heading', level: 1})
    expect(inlineText(src, (blocks[0] as {start: number; end: number}).start, (blocks[0] as {start: number; end: number}).end)).toBe('Title')
    const sharp = parsePreview('# C#')[0] as {start: number; end: number}
    expect(inlineText('# C#', sharp.start, sharp.end)).toBe('C#')
    const closed = parsePreview('## Title ##')[0] as {start: number; end: number}
    expect(inlineText('## Title ##', closed.start, closed.end)).toBe('Title')
    expect(blocks[2]).toMatchObject({type: 'list', ordered: false})
    expect((blocks[2] as {items: {task: boolean; checked: boolean}[]}).items).toEqual([
      expect.objectContaining({task: true, checked: false}),
      expect.objectContaining({task: true, checked: true}),
    ])
    expect(blocks[3]).toMatchObject({type: 'list', ordered: true, start: 1})
    expect(blocks[4]).toEqual({type: 'code', language: 'ts', text: '  const x = 1'})
  })

  it('keeps unclosed fences as code and ignores wiki links inside them', () => {
    const src = 'intro\n\n```js\n[[Alpha]]\nstill going'
    const blocks = parsePreview(src)
    expect(blocks[1]).toEqual({type: 'code', language: 'js', text: '[[Alpha]]\nstill going'})
    expect(parseLinks(src)).toEqual([])
  })

  it('treats wiki links in headings, tasks and paragraphs as inlines', () => {
    const src = '# See [[Alpha|the alpha]]\n\nBody [[Beta]] and `[[Hidden]]`.\n\n- [ ] do [[Alpha]]'
    const blocks = parsePreview(src)
    const heading = blocks[0] as {start: number; end: number}
    const paragraph = blocks[1] as {start: number; end: number}
    const list = blocks[2] as {items: {start: number; end: number}[]}
    expect(parsePreviewInlines(src, heading.start, heading.end)).toEqual([
      {type: 'text', text: 'See '},
      {type: 'wiki', target: 'Alpha', label: 'the alpha'},
    ])
    expect(parsePreviewInlines(src, paragraph.start, paragraph.end)).toEqual([
      {type: 'text', text: 'Body '},
      {type: 'wiki', target: 'Beta', label: 'Beta'},
      {type: 'text', text: ' and '},
      {type: 'code', text: '[[Hidden]]'},
      {type: 'text', text: '.'},
    ])
    expect(parsePreviewInlines(src, list.items[0]!.start, list.items[0]!.end)).toEqual([
      {type: 'text', text: 'do '},
      {type: 'wiki', target: 'Alpha', label: 'Alpha'},
    ])
  })

  it('leaves raw HTML, images and markdown destinations as text', () => {
    const src = '<script>alert(1)</script> ![pic](https://evil.example/a.png) [click](javascript:alert(1)) <https://evil.example>'
    expect(inlineText(src)).toBe('<script>alert(1)</script> pic click https://evil.example')
    expect(parsePreviewInlines(src, 0, src.length).every(node => node.type === 'text')).toBe(true)
  })

  it('falls back to a single paragraph above the parse cap', () => {
    const src = '# hi\n' + 'a'.repeat(400_001)
    expect(parsePreview(src)).toEqual([{type: 'paragraph', start: 0, end: src.length}])
  })
})

describe('resolveWikiTarget', () => {
  it('matches lookupNote for unique, local and path targets', () => {
    const notes = [
      note('from', 'docs/From.md'),
      note('local', 'docs/Alpha.md'),
      note('other', 'other/Alpha.md'),
      note('beta', 'Beta.md'),
    ]
    const index = indexNotes(notes)
    const from = notes[0]!
    for (const target of ['Alpha', 'docs/Alpha', 'other/Alpha', '../other/Alpha', 'Beta', 'Beta.md']) {
      const hit = resolveWikiTarget(index, target, from)
      expect(hit.status === 'resolved' ? hit.note.id : undefined).toBe(lookupNote(index, target, from)?.id)
    }
    expect(resolveWikiTarget(index, 'Alpha', from)).toMatchObject({status: 'resolved', note: {id: 'local'}})
  })

  it('distinguishes missing and ambiguous targets', () => {
    const notes = [
      note('src', 'Src.md'),
      note('a', 'one/Alpha.md'),
      note('b', 'two/Alpha.md'),
      note('c', 'docs/Dup.md'),
      note('d', 'docs/Dup.md'),
    ]
    const index = indexNotes(notes)
    expect(resolveWikiTarget(index, 'Missing', notes[0])).toEqual({status: 'missing', matches: []})
    expect(resolveWikiTarget(index, 'Alpha', notes[0])).toMatchObject({status: 'ambiguous'})
    expect(resolveWikiTarget(index, 'Alpha', notes[0]).matches.map(item => item.id).sort()).toEqual(['a', 'b'])
    expect(lookupNote(index, 'Alpha', notes[0])).toBeUndefined()
    expect(resolveWikiTarget(index, 'docs/Dup', notes[0]).status).toBe('ambiguous')
  })
})

describe('NotePreview', () => {
  const notes = [
    note('src', 'Src.md', ''),
    note('alpha', 'Alpha.md'),
    note('one', 'one/Dup.md'),
    note('two', 'two/Dup.md'),
  ]

  it('renders live draft markdown with clickable unique wiki links', () => {
    const html = markup('# Plan\n\nSee [[Alpha]] and `code`.\n\n- [ ] ship [[Alpha|it]]\n\n```\nkeep  spaces\n```', notes, notes[0])
    expect(html).toContain('Plan')
    expect(html).toContain('See ')
    expect(html).toContain('>Alpha</button>')
    expect(html).toContain('>it</button>')
    expect(html).toContain('note-preview-inline')
    expect(html).toContain('keep  spaces')
    expect(html).toContain('Open task')
    expect(html).toContain('<h3')
    expect(html).not.toContain('[[Alpha]]')
  })

  it('labels missing and ambiguous wiki targets', () => {
    const html = markup('Go [[Missing]] and [[Dup]].', notes, notes[0])
    expect(html).toContain('Missing')
    expect(html).toContain('missing')
    expect(html).toContain('Dup')
    expect(html).toContain('ambiguous')
    expect(html).toContain('aria-label="Missing, missing"')
    expect(html).toContain('aria-label="Dup, ambiguous"')
    expect(html).toContain('is-missing')
    expect(html).toContain('is-ambiguous')
  })

  it('escapes markup and never emits raw HTML, images or navigable URLs', () => {
    const html = markup('<script>alert(1)</script>\n\n<img src="https://evil.example/x.png">\n\n[click](javascript:alert(1))\n\n![pic](https://evil.example/a.png)', notes, notes[0])
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;')
    expect(html).toContain('&lt;img src=&quot;https://evil.example/x.png&quot;&gt;')
    expect(html).toContain('click')
    expect(html).toContain('pic')
    expect(html).not.toContain('<script')
    expect(html).not.toContain('<img')
    expect(html).not.toContain('<a ')
    expect(html).not.toContain('href=')
    expect(html).not.toContain('javascript:alert(1)')
  })

  it('shows an empty state for blank drafts', () => {
    expect(markup('   \n', notes, notes[0])).toContain('This note is empty.')
  })

  it('does not use raw HTML injection APIs', () => {
    for (const file of ['apps/web/src/NotePreview.tsx', 'apps/web/src/NotePane.tsx', 'apps/web/src/notePreviewBlocks.ts']) {
      const src = readFileSync(join(root, file), 'utf8')
      expect(src).not.toMatch(/dangerouslySetInnerHTML|innerHTML|insertAdjacentHTML|document\.write/)
    }
  })
})

describe('NotePane preview wiring', () => {
  it('keeps the editor mounted, previews the live draft, and saves from preview', () => {
    const src = readFileSync(join(root, 'apps/web/src/NotePane.tsx'), 'utf8')
    expect(src).toContain('note-edit-surface')
    expect(src).toContain('is-parked')
    expect(src).toContain('<Editor ')
    expect(src).toContain('body={body}')
    expect(src).toContain("e.key.toLowerCase() === 's'")
    expect(src).toContain('querySelector<HTMLElement>(\'.cm-content\')')
    expect(src).toContain("inert={mode === 'preview'}")
    expect(src).toContain('<Suspense fallback=')
    expect(src.indexOf('<Editor ')).toBeGreaterThan(src.indexOf('note-edit-surface'))
    expect(src.indexOf('<Editor ')).toBeLessThan(src.indexOf("mode === 'preview' &&"))
    expect(src).toContain('openDraft')
    expect(src).toContain('commitDraft')
    expect(src).toContain('DraftConflictError')
  })
})
