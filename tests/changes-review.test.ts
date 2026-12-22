import {createElement} from 'react'
import {renderToStaticMarkup} from 'react-dom/server'
import {describe, expect, it} from 'vitest'
import {DiffView} from '../apps/web/src/DiffView'
import {
  canInspectTrackedFile,
  changeStats,
  diffRows,
  fileBaseName,
  fileDirName,
  fileStatusLabel,
  isPermittedIndexPath,
} from '../apps/web/src/changeStats'

const modified = [
  'diff --git a/src/app.ts b/src/app.ts',
  'index 1111111..2222222 100644',
  '--- a/src/app.ts',
  '+++ b/src/app.ts',
  '@@ -10,3 +10,4 @@ export function run() {',
  ' keep',
  '-old',
  '+new',
  '+extra',
  ' tail',
].join('\n')

describe('selected file preview', () => {
  it('omits duplicate headers but keeps mode changes and code that resembles a header', () => {
    const diff = [
      'diff --git a/task.md b/task.md',
      'old mode 100644',
      'new mode 100755',
      'index 1111111..2222222',
      '--- a/task.md',
      '+++ b/task.md',
      '@@ -1 +1 @@',
      '--- removed example',
      '+++ added example',
    ].join('\n')
    const view = (compact:boolean) => renderToStaticMarkup(createElement(DiffView, {compact,diff,label:'Task'}))
    const preview = view(true)
    expect(preview).not.toContain('diff --git')
    expect(preview).not.toContain('a/task.md')
    expect(preview).toContain('old mode 100644')
    expect(preview).toContain('new mode 100755')
    expect(preview).toContain('-- removed example')
    expect(preview).toContain('++ added example')
    expect(view(false)).toContain('diff --git a/task.md b/task.md')
  })
})

describe('changeStats', () => {
  it('counts additions and deletions inside hunks only', () => {
    expect(changeStats(modified)).toEqual({additions: 2, deletions: 1})
  })

  it('does not treat file headers as line changes', () => {
    const diff = [
      'diff --git a/note.txt b/note.txt',
      '--- a/note.txt',
      '+++ b/note.txt',
      '@@ -1 +1 @@',
      '---- not a header',
      '++++ still content',
    ].join('\n')
    expect(changeStats(diff)).toEqual({additions: 1, deletions: 1})
  })

  it('returns zero counts for a rename with no hunks', () => {
    const diff = [
      'diff --git a/old-name.txt b/new-name.txt',
      'similarity index 100%',
      'rename from old-name.txt',
      'rename to new-name.txt',
    ].join('\n')
    expect(changeStats(diff)).toEqual({additions: 0, deletions: 0})
  })

  it('leaves binary counts unknown', () => {
    const diff = [
      'diff --git a/blob.bin b/blob.bin',
      'index 1111111..2222222 100644',
      'Binary files a/blob.bin and b/blob.bin differ',
    ].join('\n')
    expect(changeStats(diff)).toBeNull()
  })

  it('still counts text hunks when a combined diff also has a binary file', () => {
    const diff = [
      modified,
      'diff --git a/blob.bin b/blob.bin',
      'Binary files a/blob.bin and b/blob.bin differ',
    ].join('\n')
    expect(changeStats(diff)).toEqual({additions: 2, deletions: 1})
  })

  it('sums staged and unstaged hunks that share a path', () => {
    const diff = [
      'diff --git a/first.md b/first.md',
      '--- /dev/null',
      '+++ b/first.md',
      '@@ -0,0 +1 @@',
      '+staged',
      'diff --git a/first.md b/first.md',
      '--- a/first.md',
      '+++ b/first.md',
      '@@ -1 +1 @@',
      '-staged',
      '+unstaged',
    ].join('\n')
    expect(changeStats(diff)).toEqual({additions: 2, deletions: 1})
  })

  it('accepts CRLF diffs', () => {
    expect(changeStats(modified.replace(/\n/g, '\r\n'))).toEqual({additions: 2, deletions: 1})
  })
})

describe('diffRows', () => {
  it('aligns old and new line numbers through a replacement', () => {
    const rows = diffRows(modified).filter(row => row.kind === 'context' || row.kind === 'add' || row.kind === 'del')
    expect(rows).toEqual([
      {kind: 'context', text: ' keep', oldLine: 10, newLine: 10},
      {kind: 'del', text: '-old', oldLine: 11, newLine: null},
      {kind: 'add', text: '+new', oldLine: null, newLine: 11},
      {kind: 'add', text: '+extra', oldLine: null, newLine: 12},
      {kind: 'context', text: ' tail', oldLine: 12, newLine: 13},
    ])
  })

  it('starts a new file at line 1 and a deletion at the old line', () => {
    const added = diffRows([
      'diff --git a/fresh.txt b/fresh.txt',
      'new file mode 100644',
      '--- /dev/null',
      '+++ b/fresh.txt',
      '@@ -0,0 +1,2 @@',
      '+one',
      '+two',
    ].join('\n')).filter(row => row.kind === 'add')
    expect(added.map(row => row.newLine)).toEqual([1, 2])

    const removed = diffRows([
      'diff --git a/gone.txt b/gone.txt',
      'deleted file mode 100644',
      '--- a/gone.txt',
      '+++ /dev/null',
      '@@ -4,2 +0,0 @@',
      '-bye',
      '-now',
    ].join('\n')).filter(row => row.kind === 'del')
    expect(removed.map(row => row.oldLine)).toEqual([4, 5])
  })

  it('keeps the no-newline marker off the numbered lines', () => {
    const rows = diffRows([
      'diff --git a/note.txt b/note.txt',
      '--- a/note.txt',
      '+++ b/note.txt',
      '@@ -1 +1 @@',
      '-old',
      '\\ No newline at end of file',
      '+new',
      '\\ No newline at end of file',
    ].join('\n'))
    expect(rows.filter(row => row.kind === 'note')).toHaveLength(2)
    expect(rows.find(row => row.kind === 'del')?.oldLine).toBe(1)
    expect(rows.find(row => row.kind === 'add')?.newLine).toBe(1)
  })

  it('continues numbering across later hunks', () => {
    const rows = diffRows([
      'diff --git a/app.ts b/app.ts',
      '--- a/app.ts',
      '+++ b/app.ts',
      '@@ -1 +1 @@',
      '-a',
      '+b',
      '@@ -20,2 +20,2 @@ later',
      ' keep',
      '-c',
      '+d',
    ].join('\n')).filter(row => row.kind === 'context' || row.kind === 'del' || row.kind === 'add')
    expect(rows.map(row => [row.kind, row.oldLine, row.newLine])).toEqual([
      ['del', 1, null],
      ['add', null, 1],
      ['context', 20, 20],
      ['del', 21, null],
      ['add', null, 21],
    ])
  })
})

describe('file status helpers', () => {
  it('labels porcelain status and rename inspect rules', () => {
    expect(fileStatusLabel(' M')).toBe('Modified')
    expect(fileStatusLabel('R ')).toBe('Renamed')
    expect(fileStatusLabel('C ')).toBe('Copied')
    expect(fileStatusLabel('??')).toBe('Untracked')
    expect(fileStatusLabel(' D')).toBe('Deleted')
    expect(fileStatusLabel('UU')).toBe('Conflict')
    expect(fileStatusLabel('DD')).toBe('Conflict')
    expect(fileStatusLabel(' A')).toBe('Intent to add')
    expect(canInspectTrackedFile('src/app.ts', ' M')).toBe(true)
    expect(canInspectTrackedFile('src/app.ts', 'R ')).toBe(true)
    expect(canInspectTrackedFile('src/app.ts', ' D')).toBe(true)
    expect(canInspectTrackedFile('src/app.ts', 'MD')).toBe(true)
    expect(canInspectTrackedFile('src/app.ts', '??')).toBe(false)
    expect(canInspectTrackedFile('src/app.ts', 'D ')).toBe(false)
    expect(canInspectTrackedFile('src/app.ts', 'UU')).toBe(false)
    expect(canInspectTrackedFile('src/app.ts', 'DD')).toBe(false)
    expect(canInspectTrackedFile('src/app.ts', 'AA')).toBe(false)
    expect(canInspectTrackedFile('src/app.ts', ' A')).toBe(false)
    expect(canInspectTrackedFile(undefined, ' M')).toBe(false)
    expect(canInspectTrackedFile('src/app.ts', undefined)).toBe(false)
  })

  it('matches permitted index paths for preview', () => {
    expect(isPermittedIndexPath('src/app.ts')).toBe(true)
    expect(isPermittedIndexPath('notes.txt')).toBe(true)
    expect(canInspectTrackedFile('.hidden.ts', ' M')).toBe(false)
    expect(canInspectTrackedFile('src/.priv/nested.ts', 'M ')).toBe(false)
    expect(canInspectTrackedFile('credentials.json', 'A ')).toBe(false)
    expect(canInspectTrackedFile('id_rsa', ' M')).toBe(false)
    expect(canInspectTrackedFile('photo.png', ' M')).toBe(false)
    expect(canInspectTrackedFile('../app.ts', ' M')).toBe(false)
    if (process.platform === 'win32') {
      expect(canInspectTrackedFile('con.ts', ' M')).toBe(false)
      expect(canInspectTrackedFile('aux.ts', 'A ')).toBe(false)
    } else {
      expect(canInspectTrackedFile('con.ts', ' M')).toBe(true)
    }
  })

  it('splits nested paths without rewriting separators', () => {
    expect(fileBaseName('foo b/new.txt')).toBe('new.txt')
    expect(fileDirName('foo b/new.txt')).toBe('foo b')
    expect(fileBaseName('旧名.txt')).toBe('旧名.txt')
  })
})
