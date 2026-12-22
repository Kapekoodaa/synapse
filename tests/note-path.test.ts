import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { writeNote } from '../apps/server/src/files'
import type { Project } from '../packages/shared/src/model'
import {
  canonicalNotePath,
  isLocalAbsolute,
  isWindowsHost,
  localDirectoryHelp,
  localDirectoryPlaceholder,
} from '../packages/shared/src/paths'

const temps: string[] = []
afterEach(() => { for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true }) })

function setup() {
  const root = mkdtempSync(join(tmpdir(), 'np-'))
  temps.push(root)
  const vault = join(root, 'vault')
  mkdirSync(vault)
  const project: Project = { id: 'p', name: 'p', root, vault, description: '', remote: '', remotePath: '' }
  return { root, vault, project }
}

describe('canonicalNotePath', () => {
  it('keeps slash paths and adds .md when needed', () => {
    expect(canonicalNotePath('Inbox/Hello.md')).toBe('Inbox/Hello.md')
    expect(canonicalNotePath('Inbox/Hello')).toBe('Inbox/Hello.md')
    expect(canonicalNotePath('  Tasks/Todo.MD  ')).toBe('Tasks/Todo.MD')
  })

  it('turns pasted Windows subfolder paths into slash paths', () => {
    expect(canonicalNotePath('Inbox\\Hello.md')).toBe('Inbox/Hello.md')
    expect(canonicalNotePath('Notes\\Inbox\\Hello')).toBe('Notes/Inbox/Hello.md')
    expect(canonicalNotePath('Notes\\Inbox/Hello.md')).toBe('Notes/Inbox/Hello.md')
  })

  it('does not strip absolute or traversal segments', () => {
    expect(canonicalNotePath('C:\\vault\\secret.md')).toBe('C:/vault/secret.md')
    expect(canonicalNotePath('\\etc\\passwd.md')).toBe('/etc/passwd.md')
    expect(canonicalNotePath('..\\secret.md')).toBe('../secret.md')
    expect(canonicalNotePath('/tmp/abs.md')).toBe('/tmp/abs.md')
  })
})

describe('local directory guidance', () => {
  it('accepts POSIX and Windows drive roots', () => {
    expect(isLocalAbsolute('/home/me/project')).toBe(true)
    expect(isLocalAbsolute('C:\\Users\\me\\project')).toBe(true)
    expect(isLocalAbsolute('D:/vault')).toBe(true)
    expect(isLocalAbsolute('relative/path')).toBe(false)
    expect(isLocalAbsolute('C:notes')).toBe(false)
    expect(isLocalAbsolute('\\\\server\\share')).toBe(false)
  })

  it('detects Windows hosts without treating Linux or Node as Windows', () => {
    expect(isWindowsHost('Win32', 'Mozilla/5.0')).toBe(true)
    expect(isWindowsHost('', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)')).toBe(true)
    expect(isWindowsHost('Linux x86_64', 'Mozilla/5.0 (X11; Linux x86_64)')).toBe(false)
    expect(isWindowsHost('MacIntel', 'Mozilla/5.0 (Macintosh)')).toBe(false)
    expect(isWindowsHost('', 'Node.js/24')).toBe(false)
  })

  it('keeps Linux examples and remote-style POSIX paths, and shows drive examples on Windows', () => {
    expect(localDirectoryPlaceholder('root', false)).toBe('/absolute/path')
    expect(localDirectoryPlaceholder('vault', false)).toBe('/absolute/vault')
    expect(localDirectoryHelp('root', false)).toBe('Optional absolute path. Blank creates a private folder.')
    expect(localDirectoryHelp('vault', false)).toBe('Optional existing vault. Blank creates a private vault.')
    expect(localDirectoryPlaceholder('root', true)).toBe('C:\\absolute\\path')
    expect(localDirectoryPlaceholder('vault', true)).toBe('C:\\absolute\\vault')
    expect(localDirectoryHelp('root', true)).toContain('C:\\projects\\demo')
    expect(localDirectoryHelp('vault', true)).toContain('C:\\notes')
  })
})

describe('server note path validation', () => {
  it('stores canonical slash paths and still rejects backslash, absolute, and traversal input', () => {
    const { root, vault, project } = setup()
    writeNote(project, canonicalNotePath('Inbox\\Hello.md'), 'ok', null)
    expect(existsSync(join(vault, 'Inbox', 'Hello.md'))).toBe(true)
    expect(() => writeNote(project, 'Inbox\\Other.md', 'x', null)).toThrow()
    expect(() => writeNote(project, canonicalNotePath('C:\\vault\\secret.md'), 'x', null)).toThrow()
    expect(() => writeNote(project, canonicalNotePath('..\\secret.md'), 'x', null)).toThrow()
    expect(() => writeNote(project, join(root, 'abs.md'), 'x', null)).toThrow()
  })
})
