import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { Conflict, moveNote, readVault, trashNote, writeNote } from '../apps/server/src/files'
import type { Project } from '../packages/shared/src/model'
import { createDirectoryLink, createFileSymlink, fileSymlinksSupported } from './fixture-links'

const temps: string[] = []
afterEach(() => { for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true }) })

function setup() {
  const root = mkdtempSync(join(tmpdir(), 'tv-'))
  temps.push(root)
  const vault = join(root, 'vault')
  mkdirSync(vault)
  const project: Project = { id: 'p', name: 'p', root, vault, description: '', remote: '', remotePath: '' }
  return { root, vault, project }
}

function revisionOf(project: Project, path: string): string {
  const file = readVault(project).files.find((entry) => entry.path === path)
  if (!file) throw new Error(`missing ${path}`)
  return file.revision
}

it('reads nested markdown, ignores private and non-markdown, preserves utf8 bodies', () => {
  const { vault, project } = setup()
  mkdirSync(join(vault, 'notes', 'deep'), { recursive: true })
  mkdirSync(join(vault, '.private'))
  writeFileSync(join(vault, 'notes', 'deep', 'hello.md'), 'café 日本語\nkeep\n')
  writeFileSync(join(vault, '.private', 'hidden.md'), 'secret')
  writeFileSync(join(vault, 'skip.txt'), 'no')
  const listed = readVault(project)
  const note = listed.files.find((entry) => entry.path === 'notes/deep/hello.md')
  expect(listed.files.map((entry) => entry.path)).toEqual(['notes/deep/hello.md'])
  expect(note?.body).toBe('café 日本語\nkeep\n')
  expect(note?.revision.length).toBeGreaterThan(0)
  expect(note?.updated).toBeGreaterThan(0)
})

it('creates and updates notes, and rejects overwrite, missing, and stale writes', () => {
  const { project } = setup()
  writeNote(project, 'a.md', 'one', null)
  const first = revisionOf(project, 'a.md')
  writeNote(project, 'a.md', 'two', first)
  expect(readVault(project).files.find((entry) => entry.path === 'a.md')?.body).toBe('two')
  expect(() => writeNote(project, 'a.md', 'three', null)).toThrow()
  expect(() => writeNote(project, 'a.md', 'three', first)).toThrow(Conflict)
  expect(() => writeNote(project, 'missing.md', 'x', first)).toThrow()
})

it('renames and trashes notes, and rejects conflicts and existing targets', () => {
  const { vault, project } = setup()
  writeNote(project, 'a.md', 'body', null)
  moveNote(project, 'a.md', 'b.md', revisionOf(project, 'a.md'))
  expect(existsSync(join(vault, 'a.md'))).toBe(false)
  expect(readVault(project).files.find((entry) => entry.path === 'b.md')?.body).toBe('body')
  writeNote(project, 'c.md', 'other', null)
  const current = revisionOf(project, 'b.md')
  expect(() => moveNote(project, 'b.md', 'c.md', current)).toThrow()
  writeNote(project, 'b.md', 'changed', current)
  expect(() => moveNote(project, 'b.md', 'd.md', current)).toThrow(Conflict)
  const latest = revisionOf(project, 'b.md')
  trashNote(project, 'b.md', latest)
  expect(existsSync(join(vault, 'b.md'))).toBe(false)
  expect(readVault(project).files.map((entry) => entry.path)).toEqual(['c.md'])
  expect(() => trashNote(project, 'c.md', 'stale')).toThrow(Conflict)
  expect(() => trashNote(project, 'gone.md', latest)).toThrow()
})

it('rejects traversal and symlink access and warns on a missing vault', () => {
  const { root, vault, project } = setup()
  writeNote(project, 'ok.md', 'ok', null)
  const rev = revisionOf(project, 'ok.md')
  expect(() => writeNote(project, '../escape.md', 'x', null)).toThrow()
  expect(() => writeNote(project, join(root, 'abs.md'), 'x', null)).toThrow()
  expect(() => moveNote(project, 'ok.md', '../out.md', rev)).toThrow()
  expect(() => trashNote(project, '../ok.md', rev)).toThrow()
  expect(existsSync(join(root, 'escape.md'))).toBe(false)
  writeFileSync(join(root, 'outside.md'), 'out')
  mkdirSync(join(root, 'extdir'))
  writeFileSync(join(root, 'extdir', 'x.md'), 'x')
  if (fileSymlinksSupported()) {
    createFileSymlink(join(root, 'outside.md'), join(vault, 'link.md'))
  } else {
    mkdirSync(join(root, 'outside-dir'))
    writeFileSync(join(root, 'outside-dir', 'secret.md'), 'out')
    createDirectoryLink(join(root, 'outside-dir'), join(vault, 'link.md'))
  }
  createDirectoryLink(join(root, 'extdir'), join(vault, 'linked'))
  expect(readVault(project).files.map((entry) => entry.path)).toEqual(['ok.md'])
  expect(() => writeNote(project, 'link.md', 'hack', null)).toThrow()
  expect(readFileSync(join(root, 'outside.md'), 'utf8')).toBe('out')
  expect(readFileSync(join(root, 'extdir', 'x.md'), 'utf8')).toBe('x')
  if (!fileSymlinksSupported()) expect(readFileSync(join(root, 'outside-dir', 'secret.md'), 'utf8')).toBe('out')
  rmSync(vault, { recursive: true, force: true })
  const missing = readVault(project)
  expect(missing.files).toEqual([])
  expect(missing.warnings.length).toBeGreaterThan(0)
})
