import { describe, expect, it } from 'vitest'
import {
  MAX_EXCERPT_CHARS,
  MAX_EXCERPT_LINES,
  SEARCH_CAP,
  clampRange,
  excerptBody,
  excerptLimitMessage,
  fenceFor,
  fileDir,
  fileName,
  formatExcerpt,
  looksBinary,
  normalizeRepoPath,
  parseLineInput,
  previewWindow,
  rangeFromClick,
  searchPaths,
  splitLines,
  uniquePaths,
} from '../apps/web/src/sourceExcerpt'

describe('normalizeRepoPath', () => {
  it('trims, converts backslashes, and drops a leading ./', () => {
    expect(normalizeRepoPath('  .\\src\\app.ts  ')).toBe('src/app.ts')
    expect(normalizeRepoPath('./README.md')).toBe('README.md')
  })
})

describe('uniquePaths', () => {
  it('keeps first-seen Git index order and drops blanks', () => {
    expect(uniquePaths(['src/b.ts', 'src/a.ts', 'src/b.ts', '', 'src\\a.ts'])).toEqual([
      'src/b.ts',
      'src/a.ts',
    ])
  })
})

describe('searchPaths', () => {
  const files = [
    'apps/web/src/App.tsx',
    'apps/web/src/api.ts',
    'apps/server/src/git.ts',
    'README.md',
    'docs/app-notes.md',
    'src/App.tsx',
  ]

  it('returns the index prefix for an empty query and reports the cap', () => {
    const many = Array.from({ length: SEARCH_CAP + 5 }, (_, i) => `f${i}.ts`)
    const result = searchPaths(many, '   ')
    expect(result.paths).toEqual(many.slice(0, SEARCH_CAP))
    expect(result.matched).toBe(many.length)
    expect(result.more).toBe(true)
  })

  it('ranks exact filename, filename prefix, filename substring, then path matches', () => {
    expect(searchPaths(files, 'app.tsx').paths).toEqual([
      'apps/web/src/App.tsx',
      'src/App.tsx',
    ])
    expect(searchPaths(files, 'app').paths).toEqual([
      'apps/web/src/App.tsx',
      'docs/app-notes.md',
      'src/App.tsx',
      'apps/web/src/api.ts',
      'apps/server/src/git.ts',
    ])
  })

  it('matches paths case-insensitively and keeps ties in index order', () => {
    expect(searchPaths(files, 'GIT').paths).toEqual(['apps/server/src/git.ts'])
    expect(searchPaths(['b/hit.ts', 'a/hit.ts'], 'hit').paths).toEqual(['b/hit.ts', 'a/hit.ts'])
  })

  it('returns no paths when nothing matches', () => {
    expect(searchPaths(files, 'missing-file')).toEqual({ paths: [], matched: 0, more: false })
  })
})

describe('splitLines', () => {
  it('treats an empty file as having no lines', () => {
    expect(splitLines('')).toEqual([])
  })

  it('counts a trailing newline without adding an extra blank line', () => {
    expect(splitLines('one\n')).toEqual(['one'])
    expect(splitLines('one\ntwo\n')).toEqual(['one', 'two'])
  })

  it('keeps a final line that has no trailing newline', () => {
    expect(splitLines('one\ntwo')).toEqual(['one', 'two'])
  })

  it('normalizes CRLF and lone CR', () => {
    expect(splitLines('a\r\nb\rc\n')).toEqual(['a', 'b', 'c'])
  })
})

describe('line ranges', () => {
  it('clamps and orders start/end against the file', () => {
    expect(clampRange(0, 99, 4)).toEqual({ start: 1, end: 4 })
    expect(clampRange(4, 2, 4)).toEqual({ start: 2, end: 4 })
    expect(clampRange(1, 1, 0)).toBeNull()
  })

  it('selects one line on click and extends from the anchor with shift', () => {
    expect(rangeFromClick(1, 3, false, 10)).toEqual({ start: 3, end: 3 })
    expect(rangeFromClick(3, 7, true, 10)).toEqual({ start: 3, end: 7 })
    expect(rangeFromClick(7, 2, true, 10)).toEqual({ start: 2, end: 7 })
  })

  it('parses start/end inputs and falls back when the value is blank or invalid', () => {
    expect(parseLineInput('12', 1, 20)).toBe(12)
    expect(parseLineInput('', 4, 20)).toBe(4)
    expect(parseLineInput('nope', 4, 20)).toBe(4)
    expect(parseLineInput('99', 1, 8)).toBe(8)
  })
})

describe('excerptBody and limits', () => {
  const lines = ['alpha', 'beta', 'gamma']

  it('joins the inclusive 1-based range', () => {
    expect(excerptBody(lines, 2, 3)).toBe('beta\ngamma')
  })

  it('rejects excerpts that exceed the prompt line or character caps', () => {
    expect(excerptLimitMessage('ok', 1, 2)).toBeNull()
    expect(excerptLimitMessage('ok', 1, MAX_EXCERPT_LINES + 1)).toBe(
      `Select at most ${MAX_EXCERPT_LINES} lines for an excerpt.`,
    )
    expect(excerptLimitMessage('x'.repeat(MAX_EXCERPT_CHARS + 1), 1, 1)).toBe(
      `Select at most ${MAX_EXCERPT_CHARS} characters for an excerpt.`,
    )
  })
})

describe('formatExcerpt', () => {
  it('emits a fenced block with the relative path and line range', () => {
    expect(formatExcerpt('src/app.ts', 4, 6, 'const a = 1\nconst b = 2')).toBe(
      '```src/app.ts:4-6\nconst a = 1\nconst b = 2\n```\n',
    )
    expect(formatExcerpt('src/app.ts', 4, 4, 'const a = 1')).toBe(
      '```src/app.ts:4\nconst a = 1\n```\n',
    )
  })

  it('grows the fence when the excerpt contains backticks', () => {
    expect(fenceFor('no ticks')).toBe('```')
    expect(fenceFor('use ``` here')).toBe('````')
    expect(fenceFor('`````')).toBe('``````')
    const snippet = formatExcerpt('notes.md', 1, 2, '```ts\nconst n = 1\n```')
    expect(snippet.startsWith('````notes.md:1-2\n')).toBe(true)
    expect(snippet.endsWith('\n````\n')).toBe(true)
    expect(snippet).toContain('```ts\nconst n = 1\n```')
  })

  it('normalizes the path placed in the fence info string', () => {
    expect(formatExcerpt('.\\src\\app.ts', 1, 1, 'x')).toBe('```src/app.ts:1\nx\n```\n')
  })
})

describe('preview helpers', () => {
  it('splits directory and file name for compact rows', () => {
    expect(fileName('apps/web/src/App.tsx')).toBe('App.tsx')
    expect(fileDir('apps/web/src/App.tsx')).toBe('apps/web/src')
    expect(fileName('README.md')).toBe('README.md')
    expect(fileDir('README.md')).toBe('')
  })

  it('detects NUL bytes as unreadable text', () => {
    expect(looksBinary('plain')).toBe(false)
    expect(looksBinary('a\0b')).toBe(true)
  })

  it('windows a long preview around the current selection', () => {
    expect(previewWindow(10, { start: 2, end: 3 }, 4)).toEqual({ start: 1, end: 4 })
    expect(previewWindow(20, { start: 18, end: 19 }, 6)).toEqual({ start: 15, end: 20 })
    expect(previewWindow(0, null)).toBeNull()
  })
})
