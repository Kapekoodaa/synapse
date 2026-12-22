import { describe, expect, it } from 'vitest'
import {
  SOURCE_LINKS_CAP,
  SOURCE_LINKS_FILE_CAP,
  SOURCE_LINKS_TEXT_CAP,
  sourceLinks,
} from '../apps/web/src/sourceLinks'

const gitFiles = [
  'apps/server/src/git.ts',
  'apps/server/src/codex.ts',
  'tests/git.test.ts',
  'tests/codex.test.ts',
]

describe('sourceLinks imports', () => {
  it('collects conventional relative static imports and re-exports', () => {
    const text = [
      "import { run } from './codex'",
      "import helper from './codex.ts'",
      "import * as ns from './codex'",
      "import './codex'",
      "export { run } from './codex'",
      "export * from './codex'",
      "export * as codex from './codex'",
    ].join('\n')
    expect(sourceLinks('apps/server/src/git.ts', text, gitFiles)).toEqual([
      { path: 'apps/server/src/codex.ts', kind: 'import' },
      { path: 'tests/git.test.ts', kind: 'test' },
    ])
  })

  it('accepts simple literal dynamic import and require calls', () => {
    const text = [
      "const a = await import('./codex')",
      "const b = require('./codex.ts')",
      'const c = import(`./codex`)',
    ].join('\n')
    expect(sourceLinks('apps/server/src/git.ts', text, gitFiles).filter((link) => link.kind === 'import')).toEqual([
      { path: 'apps/server/src/codex.ts', kind: 'import' },
    ])
  })

  it('resolves parent-relative specifiers that stay inside the repository', () => {
    const files = ['apps/web/src/App.tsx', 'packages/shared/src/model.ts']
    expect(sourceLinks('apps/web/src/App.tsx', "import { active } from '../../../packages/shared/src/model'", files)).toEqual([
      { path: 'packages/shared/src/model.ts', kind: 'import' },
    ])
  })

  it('substitutes conventional JS extensions and index files', () => {
    const files = [
      'src/app.ts',
      'src/view.tsx',
      'src/lib/index.ts',
      'src/node.mts',
      'src/legacy.cts',
    ]
    const text = [
      "import './app.js'",
      "import './view.jsx'",
      "import './lib'",
      "import './node.mjs'",
      "import './legacy.cjs'",
    ].join('\n')
    expect(sourceLinks('src/main.ts', text, files)).toEqual([
      { path: 'src/app.ts', kind: 'import' },
      { path: 'src/view.tsx', kind: 'import' },
      { path: 'src/lib/index.ts', kind: 'import' },
      { path: 'src/node.mts', kind: 'import' },
      { path: 'src/legacy.cts', kind: 'import' },
    ])
  })

  it('prefers an exact path, then TypeScript files, over later JS matches', () => {
    const files = ['src/main.ts', 'src/util.js', 'src/util.ts']
    expect(sourceLinks('src/main.ts', "import './util'", files)).toEqual([
      { path: 'src/util.ts', kind: 'import' },
    ])
    expect(sourceLinks('src/main.ts', "import './util.js'", files)).toEqual([
      { path: 'src/util.js', kind: 'import' },
    ])
  })

  it('keeps import links ahead of filename test links and drops duplicates', () => {
    const text = "import './codex'\nimport './codex.ts'\n"
    expect(sourceLinks('apps/server/src/git.ts', text, gitFiles)).toEqual([
      { path: 'apps/server/src/codex.ts', kind: 'import' },
      { path: 'tests/git.test.ts', kind: 'test' },
    ])
  })

  it('includes relative type-only imports of local files', () => {
    const files = ['src/app.ts', 'src/types.ts']
    expect(sourceLinks('src/app.ts', "import type { Item } from './types'", files)).toEqual([
      { path: 'src/types.ts', kind: 'import' },
    ])
  })
})

describe('sourceLinks ignored specifiers', () => {
  it('ignores external, type-package, commented, interpolated, and escaped paths', () => {
    const files = ['src/app.ts', 'src/local.ts', 'node_modules/react/index.js']
    const text = [
      "import React from 'react'",
      "import type { FC } from 'react'",
      "import fs from 'node:fs'",
      "import type { Stats } from '@types/node'",
      "// import { local } from './local'",
      "/* import { local } from './local' */",
      "const hidden = \"import { local } from './local'\"",
      'const dyn = import(`./${name}`)',
      "const cat = import('./lo' + 'cal')",
      "import { local } from './local\\x2e'",
      "const req = require(mod)",
    ].join('\n')
    expect(sourceLinks('src/app.ts', text, files)).toEqual([])
  })

  it('rejects traversal outside the repository and missing staged files', () => {
    const files = ['src/app.ts', 'app.ts', 'secret.ts']
    expect(sourceLinks('src/app.ts', "import '../secret'", files)).toEqual([
      { path: 'secret.ts', kind: 'import' },
    ])
    expect(sourceLinks('src/app.ts', "import '../../outside'\nimport './missing'", files)).toEqual([])
    expect(sourceLinks('app.ts', "import '../secret'", files)).toEqual([])
  })

  it('matches eligible paths with exact case only', () => {
    const files = ['src/app.ts', 'src/Util.ts']
    expect(sourceLinks('src/app.ts', "import './util'", files)).toEqual([])
    expect(sourceLinks('src/app.ts', "import './Util'", files)).toEqual([
      { path: 'src/Util.ts', kind: 'import' },
    ])
  })

  it('does not emit a self link', () => {
    expect(sourceLinks('src/app.ts', "import './app'\nimport './app.ts'", ['src/app.ts'])).toEqual([])
  })

  it('does not scan imports in non-script files', () => {
    const files = ['README.md', 'src/app.ts']
    expect(sourceLinks('README.md', "import './src/app'", files)).toEqual([])
  })
})

describe('sourceLinks test and source names', () => {
  it('pairs a source file with a clearly named test in tests/', () => {
    expect(sourceLinks('apps/server/src/git.ts', '', gitFiles)).toEqual([
      { path: 'tests/git.test.ts', kind: 'test' },
    ])
  })

  it('pairs spec files and reverses from a test to its implementation', () => {
    const files = ['src/git.ts', 'src/git.spec.ts', 'tests/git.test.ts']
    expect(sourceLinks('src/git.ts', '', files)).toEqual([
      { path: 'src/git.spec.ts', kind: 'test' },
      { path: 'tests/git.test.ts', kind: 'test' },
    ])
    expect(sourceLinks('tests/git.test.ts', '', ['src/git.ts', 'tests/git.test.ts'])).toEqual([
      { path: 'src/git.ts', kind: 'source' },
    ])
  })

  it('does not guess when several implementation files share a stem', () => {
    const files = ['apps/server/src/git.ts', 'packages/shared/src/git.ts', 'tests/git.test.ts']
    expect(sourceLinks('tests/git.test.ts', '', files)).toEqual([])
    expect(sourceLinks('apps/server/src/git.ts', '', files)).toEqual([
      { path: 'tests/git.test.ts', kind: 'test' },
    ])
  })

  it('keeps weak stems such as index in the same directory', () => {
    const files = ['src/index.ts', 'src/index.test.ts', 'tests/index.test.ts', 'lib/index.ts']
    expect(sourceLinks('src/index.ts', '', files)).toEqual([
      { path: 'src/index.test.ts', kind: 'test' },
    ])
    expect(sourceLinks('tests/index.test.ts', '', files)).toEqual([])
  })

  it('does not treat substring filenames as test pairs', () => {
    const files = ['src/git.ts', 'src/digit.test.ts', 'src/git-utils.test.ts']
    expect(sourceLinks('src/git.ts', '', files)).toEqual([])
  })

  it('prefers a same-directory implementation when reversing a test', () => {
    const files = ['src/git.ts', 'src/git.test.ts', 'lib/git.ts']
    expect(sourceLinks('src/git.test.ts', '', files)).toEqual([
      { path: 'src/git.ts', kind: 'source' },
    ])
  })
})

describe('sourceLinks bounds and paths', () => {
  it('normalizes selected and eligible backslash paths', () => {
    expect(sourceLinks('apps\\server\\src\\git.ts', "import './codex'", [
      'apps\\server\\src\\git.ts',
      'apps\\server\\src\\codex.ts',
    ])).toEqual([{ path: 'apps/server/src/codex.ts', kind: 'import' }])
  })

  it('returns no links for invalid selected paths', () => {
    expect(sourceLinks('../git.ts', "import './codex'", gitFiles)).toEqual([])
    expect(sourceLinks('', "import './codex'", gitFiles)).toEqual([])
  })

  it('caps results, file lists, and scanned text', () => {
    const files = ['src/app.ts']
    const imports: string[] = []
    for (let i = 0; i < SOURCE_LINKS_CAP + 8; i++) {
      files.push(`src/f${i}.ts`)
      imports.push(`import './f${i}'`)
    }
    expect(sourceLinks('src/app.ts', imports.join('\n'), files)).toHaveLength(SOURCE_LINKS_CAP)

    const overflow = ['src/app.ts']
    while (overflow.length < SOURCE_LINKS_FILE_CAP) overflow.push(`src/pad${overflow.length}.ts`)
    overflow.push('src/late.ts')
    expect(sourceLinks('src/app.ts', "import './late'", overflow)).toEqual([])

    const prefix = `${' '.repeat(SOURCE_LINKS_TEXT_CAP)}\nimport './late'\n`
    expect(sourceLinks('src/app.ts', prefix, ['src/app.ts', 'src/late.ts'])).toEqual([])
  })

  it('stays linear on a large non-import line', () => {
    const text = `${'import '.repeat(20_000)} from './missing'\nimport './codex'\n`
    const started = Date.now()
    expect(sourceLinks('apps/server/src/git.ts', text, gitFiles)).toEqual([
      { path: 'apps/server/src/codex.ts', kind: 'import' },
      { path: 'tests/git.test.ts', kind: 'test' },
    ])
    expect(Date.now() - started).toBeLessThan(1_000)
  })
})
