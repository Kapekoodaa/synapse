import {describe, expect, it} from 'vitest'
import type {Note} from '../packages/shared/src/model'
import {
  LIBRARY_ROW,
  allScopeLabel,
  clampIndex,
  collectFolders,
  compareNotes,
  emptyLibraryLabel,
  filterLibrary,
  flattenFolders,
  folderAncestors,
  inFolderScope,
  indexLibrary,
  kindLabel,
  libraryPreview,
  localizedExcerpt,
  matchesIndexed,
  newLabel,
  noteFolder,
  plainBody,
  shouldVirtualize,
  visibleWindow,
} from '../apps/web/src/libraryIndex'

function note(id: string, title: string, extra: Partial<Note> = {}): Note {
  return {
    id,
    projectId: 'p1',
    title,
    path: extra.path ?? `${title}.md`,
    kind: extra.kind ?? 'note',
    body: extra.body ?? '',
    revision: 'r1',
    updated: extra.updated ?? 1,
    done: extra.done,
    ...extra,
  }
}

describe('row previews', () => {
  it('omits a repeated heading and an opening checkbox, keeping the useful text', () => {
    expect(libraryPreview(note('one', 'Parser', {body: ' # Parser\r\n\r\n- [ ] Verify **renames** in [[Git parser]]'})))
      .toBe('Verify renames in Git parser')
    expect(libraryPreview(note('two', 'Other', {body: '## Tradeoffs\nKeep both paths'}))).toBe('Tradeoffs Keep both paths')
    expect(libraryPreview(note('three', 'Empty', {body: '# Empty'}))).toBe('')
  })

  it('keeps inline code readable and limits the rendered excerpt', () => {
    expect(libraryPreview(note('one', 'One', {body: 'Try `pnpm test`'}))).toBe('Try pnpm test')
    expect(libraryPreview(note('two', 'Two', {body: 'a'.repeat(4000)}))).toBe('a'.repeat(148) + '…')
  })
})

describe('library labels', () => {
  it('keeps the existing view and create labels', () => {
    expect(kindLabel('note')).toBe('Notes')
    expect(kindLabel('task')).toBe('Tasks')
    expect(kindLabel('memory')).toBe('Memory')
    expect(newLabel('note')).toBe('New note')
    expect(newLabel('task')).toBe('New task')
    expect(newLabel('memory')).toBe('New memory')
    expect(emptyLibraryLabel('note')).toBe('No notes yet')
    expect(emptyLibraryLabel('task')).toBe('No tasks yet')
    expect(emptyLibraryLabel('memory')).toBe('No memory yet')
    expect(allScopeLabel('note')).toBe('All notes')
  })
})

describe('folder paths', () => {
  it('reads nested folders from slash and Windows paths', () => {
    expect(noteFolder('Git parser.md')).toBe('')
    expect(noteFolder('Inbox/Hello.md')).toBe('Inbox')
    expect(noteFolder('Inbox\\Projects\\Plan.md')).toBe('Inbox/Projects')
  })

  it('collects only folders that contain notes of the current set', () => {
    const folders = collectFolders([
      note('a', 'Root'),
      note('b', 'Hello', {path: 'Inbox/Hello.md'}),
      note('c', 'Plan', {path: 'Inbox/Projects/Plan.md'}),
    ])
    expect(folders).toEqual(['Inbox', 'Inbox/Projects'])
  })

  it('does not invent folders when every note sits at the vault root', () => {
    expect(collectFolders([note('a', 'Git parser'), note('b', 'Diff pane')])).toEqual([])
  })

  it('scopes a folder to itself and its descendants', () => {
    expect(inFolderScope('Inbox/Hello.md', '')).toBe(true)
    expect(inFolderScope('Inbox/Hello.md', 'Inbox')).toBe(true)
    expect(inFolderScope('Inbox/Projects/Plan.md', 'Inbox')).toBe(true)
    expect(inFolderScope('Inbox/Hello.md', 'Inbox/Projects')).toBe(false)
    expect(inFolderScope('Other/Hello.md', 'Inbox')).toBe(false)
  })

  it('lists ancestor folders from the root toward the leaf', () => {
    expect(folderAncestors('')).toEqual([])
    expect(folderAncestors('Inbox/Projects')).toEqual(['Inbox', 'Inbox/Projects'])
  })

  it('flattens only expanded branches', () => {
    const folders = ['Inbox', 'Inbox/Projects', 'Memory']
    expect(flattenFolders(folders, new Set()).map(node => node.path)).toEqual(['Inbox', 'Memory'])
    expect(flattenFolders(folders, new Set(['Inbox'])).map(node => node.path)).toEqual([
      'Inbox',
      'Inbox/Projects',
      'Memory',
    ])
    expect(flattenFolders(folders, new Set(['Inbox']))[1]).toMatchObject({
      name: 'Projects',
      depth: 1,
      hasChildren: false,
    })
  })
})

describe('search and excerpts', () => {
  const indexed = indexLibrary([
    note('n1', 'Git parser', {body: 'Read git status porcelain and keep the destination path.', updated: 3}),
    note('n2', 'Rename rule', {kind: 'memory', path: 'Memory/Rename rule.md', body: 'Show from then path.', updated: 2}),
    note('n3', 'Test renames', {kind: 'task', path: 'Tasks/Test renames.md', body: 'Rename pane to view.', done: false, updated: 4}),
    note('n4', 'Parser notes', {path: 'Inbox/Parser notes.md', body: 'Unrelated body about tokens.', updated: 1}),
  ], 'note')

  it('indexes only the requested kind', () => {
    expect(indexed.map(entry => entry.note.id)).toEqual(['n1', 'n4'])
  })

  it('matches title, path, and body without caring about case', () => {
    expect(matchesIndexed(indexed[0]!, 'GIT')).toBe(true)
    expect(matchesIndexed(indexed[1]!, 'inbox/parser')).toBe(true)
    expect(matchesIndexed(indexed[0]!, 'porcelain')).toBe(true)
    expect(matchesIndexed(indexed[0]!, 'missing')).toBe(false)
    expect(matchesIndexed(indexed[0]!, '   ')).toBe(true)
  })

  it('returns a localized excerpt around the body match', () => {
    const excerpt = localizedExcerpt(
      'Lead paragraph with enough earlier context to sit outside the window. '.repeat(4)
        + 'The porcelain parser keeps the destination path after rename. '
        + 'Closing sentence with enough later context to sit outside the window. '.repeat(4),
      'destination',
    )
    expect(excerpt.toLowerCase()).toContain('destination')
    expect(excerpt.startsWith('Intro sentence.')).toBe(false)
    expect(excerpt.includes('…')).toBe(true)
  })

  it('uses a short lead excerpt when the query hits the title or path only', () => {
    const excerpt = localizedExcerpt('Read git status porcelain and keep the destination path.', 'Git parser')
    expect(excerpt.startsWith('Read git status')).toBe(true)
  })

  it('returns no excerpt for an empty body', () => {
    expect(localizedExcerpt('', 'git')).toBe('')
    expect(plainBody('# Title\n\nSee [[Git parser]].')).toBe('Title See Git parser.')
  })
})

describe('filterLibrary', () => {
  const notes = [
    note('n1', 'Git parser', {body: 'porcelain destination', updated: 10}),
    note('n2', 'Diff pane', {body: 'one file at a time', updated: 30}),
    note('n3', 'Parser notes', {path: 'Inbox/Parser notes.md', body: 'token stream', updated: 20}),
    note('t1', 'Open task', {kind: 'task', path: 'Tasks/Open task.md', body: 'still open', done: false, updated: 40}),
    note('t2', 'Done task', {kind: 'task', path: 'Tasks/Done task.md', body: 'already done', done: true, updated: 50}),
    note('m1', 'Rename rule', {kind: 'memory', path: 'Memory/Rename rule.md', body: 'from then path', updated: 60}),
  ]

  it('defaults to the current kind sorted by recent updates', () => {
    const hits = filterLibrary(indexLibrary(notes, 'note'), {
      folder: '',
      query: '',
      taskFilter: 'all',
      sort: 'recent',
    })
    expect(hits.map(hit => hit.note.id)).toEqual(['n2', 'n3', 'n1'])
    expect(hits.every(hit => hit.excerpt === '')).toBe(true)
  })

  it('sorts by name when asked', () => {
    const hits = filterLibrary(indexLibrary(notes, 'note'), {
      folder: '',
      query: '',
      taskFilter: 'all',
      sort: 'name',
    })
    expect(hits.map(hit => hit.note.title)).toEqual(['Diff pane', 'Git parser', 'Parser notes'])
  })

  it('narrows to a folder and still includes nested notes', () => {
    const hits = filterLibrary(indexLibrary(notes, 'note'), {
      folder: 'Inbox',
      query: '',
      taskFilter: 'all',
      sort: 'recent',
    })
    expect(hits.map(hit => hit.note.id)).toEqual(['n3'])
  })

  it('searches title, path, and body and attaches excerpts', () => {
    const hits = filterLibrary(indexLibrary(notes, 'note'), {
      folder: '',
      query: 'porcelain',
      taskFilter: 'all',
      sort: 'recent',
    })
    expect(hits.map(hit => hit.note.id)).toEqual(['n1'])
    expect(hits[0]?.excerpt.toLowerCase()).toContain('porcelain')
  })

  it('filters tasks by open or done without dropping the default all view', () => {
    const indexed = indexLibrary(notes, 'task')
    expect(filterLibrary(indexed, {folder: '', query: '', taskFilter: 'all', sort: 'recent'}).map(hit => hit.note.id))
      .toEqual(['t2', 't1'])
    expect(filterLibrary(indexed, {folder: '', query: '', taskFilter: 'open', sort: 'recent'}).map(hit => hit.note.id))
      .toEqual(['t1'])
    expect(filterLibrary(indexed, {folder: '', query: '', taskFilter: 'done', sort: 'name'}).map(hit => hit.note.id))
      .toEqual(['t2'])
  })

  it('returns no hits instead of placeholder rows', () => {
    expect(filterLibrary(indexLibrary(notes, 'memory'), {
      folder: '',
      query: 'no-such-memory',
      taskFilter: 'all',
      sort: 'recent',
    })).toEqual([])
  })
})

describe('sort and windowing', () => {
  it('breaks recent ties by title and name ties by path', () => {
    const a = note('a', 'Same', {path: 'B/Same.md', updated: 5})
    const b = note('b', 'Same', {path: 'A/Same.md', updated: 5})
    expect(compareNotes(a, b, 'recent')).toBeGreaterThan(0)
    expect(compareNotes(a, b, 'name')).toBeGreaterThan(0)
  })

  it('windows a long list so the DOM stays bounded', () => {
    expect(shouldVirtualize(64)).toBe(false)
    expect(shouldVirtualize(65)).toBe(true)
    const windowed = visibleWindow(1000, LIBRARY_ROW * 40, LIBRARY_ROW * 10, LIBRARY_ROW, 4)
    expect(windowed.start).toBe(36)
    expect(windowed.end).toBe(54)
    expect(windowed.padTop).toBe(36 * LIBRARY_ROW)
    expect(windowed.padBottom).toBe((1000 - 54) * LIBRARY_ROW)
    expect(windowed.end - windowed.start).toBeLessThan(30)
  })

  it('keeps an empty window empty and clamps the active index', () => {
    expect(visibleWindow(0, 0, 400)).toEqual({start: 0, end: 0, padTop: 0, padBottom: 0})
    expect(clampIndex(-2, 5)).toBe(0)
    expect(clampIndex(9, 5)).toBe(4)
    expect(clampIndex(1, 0)).toBe(0)
  })
})
