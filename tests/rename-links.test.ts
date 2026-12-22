import { describe, expect, it } from 'vitest'
import { indexNotes, lookupNote, resolveNote } from '../apps/web/src/network'
import { parseLinks } from '../packages/shared/src/links'
import type { Note } from '../packages/shared/src/model'
import { indexNotes as sharedIndex, lookupNote as sharedLookup, resolveNote as sharedResolve } from '../packages/shared/src/noteIndex'
import { planRename } from '../packages/shared/src/rename'

function note(id: string, path: string, body = '', extra: Partial<Note> = {}): Note {
  return { id, projectId: 'p1', title: id, path, kind: 'note', body, revision: `rev-${id}`, updated: 1, ...extra }
}

function applyPlan(notes: Note[], id: string, newPath: string): Note[] {
  const edits = new Map(planRename(notes, id, newPath).map((edit) => [edit.id, edit]))
  return notes.map((item) => {
    const edit = edits.get(item.id)
    const path = item.id === id ? newPath : item.path
    if (!edit) return { ...item, path }
    return { ...item, path, body: edit.body, revision: edit.revision }
  })
}

function uniqueTargets(notes: Note[], renamedId: string): Array<{ from: string; target: string }> {
  const index = indexNotes(notes)
  const hits: Array<{ from: string; target: string }> = []
  for (const item of notes) {
    for (const link of parseLinks(item.body)) {
      if (lookupNote(index, link.target, item)?.id === renamedId) hits.push({ from: item.id, target: link.target })
    }
  }
  return hits
}

describe('shared note index re-exports', () => {
  it('keeps network lookup identical to the shared module', () => {
    const notes = [note('from', 'docs/From.md'), note('d1', 'docs/Alpha.md'), note('d2', 'other/Alpha.md')]
    const from = notes[0]
    expect(resolveNote('Alpha', notes, from)?.id).toBe(sharedResolve('Alpha', notes, from)?.id)
    expect(lookupNote(indexNotes(notes), '../other/Alpha', from)?.id).toBe('d2')
    expect(sharedLookup(sharedIndex(notes), 'docs/Alpha.md')?.id).toBe('d1')
  })
})

describe('planRename', () => {
  it('rewrites unique inbound links and self-links after a basename change', () => {
    const notes = [
      note('a', 'Alpha.md', 'self [[Alpha]] and [[Alpha.md#Top|alias]]'),
      note('b', 'Beta.md', 'see [[Alpha]] [[Alpha.md]] [[Alpha#Head]] [[Alpha|go]]'),
      note('c', 'Gamma.md', 'other [[Beta]]'),
    ]
    const edits = planRename(notes, 'a', 'Renamed.md')
    expect(edits.map((edit) => edit.id).sort()).toEqual(['a', 'b'])
    expect(edits.find((edit) => edit.id === 'a')).toEqual({
      id: 'a',
      path: 'Renamed.md',
      revision: 'rev-a',
      body: 'self [[Renamed]] and [[Renamed.md#Top|alias]]',
    })
    expect(edits.find((edit) => edit.id === 'b')?.body).toBe('see [[Renamed]] [[Renamed.md]] [[Renamed#Head]] [[Renamed|go]]')
    expect(edits.find((edit) => edit.id === 'b')?.revision).toBe('rev-b')
  })

  it('preserves spacing, alias, anchors, and .md casing', () => {
    const notes = [
      note('a', 'docs/Alpha.md'),
      note('b', 'From.md', '[[ docs/Alpha.MD#Section | Keep me ]]'),
    ]
    const edits = planRename(notes, 'a', 'docs/Beta.md')
    expect(edits).toHaveLength(1)
    expect(edits[0]?.body).toBe('[[ docs/Beta.MD#Section | Keep me ]]')
  })

  it('ignores code blocks, inline code, ambiguous links, and unrelated links', () => {
    const notes = [
      note('a', 'docs/Alpha.md'),
      note('dup', 'other/Alpha.md'),
      note('src', 'Src.md', '```\n[[docs/Alpha]]\n```\nuse `[[docs/Alpha]]` then [[Alpha]] and [[docs/Alpha]] and [[other/Alpha]]'),
    ]
    const edits = planRename(notes, 'a', 'docs/Renamed.md')
    expect(edits).toHaveLength(1)
    expect(edits[0]?.id).toBe('src')
    expect(edits[0]?.body).toBe('```\n[[docs/Alpha]]\n```\nuse `[[docs/Alpha]]` then [[Alpha]] and [[docs/Renamed]] and [[other/Alpha]]')
  })

  it('keeps a unique basename after a folder move and rewrites path links', () => {
    const notes = [
      note('a', 'docs/Alpha.md', '[[Alpha]] [[docs/Alpha]]'),
      note('b', 'From.md', '[[Alpha]] [[docs/Alpha.md]]'),
    ]
    const edits = planRename(notes, 'a', 'notes/Alpha.md')
    const byId = new Map(edits.map((edit) => [edit.id, edit.body]))
    expect(byId.get('a')).toBe('[[Alpha]] [[notes/Alpha]]')
    expect(byId.get('b')).toBe('[[Alpha]] [[notes/Alpha.md]]')
  })

  it('rewrites local and relative links when duplicate basenames make the old target unsafe', () => {
    const notes = [
      note('a', 'docs/Alpha.md'),
      note('dup', 'other/Alpha.md'),
      note('from', 'docs/From.md', '[[Alpha]] [[../other/Alpha]]'),
      note('root', 'Root.md', '[[Alpha]]'),
      note('rel', 'notes/Rel.md', '[[../docs/Alpha|doc]]'),
    ]
    const edits = planRename(notes, 'a', 'archive/Alpha.md')
    const byId = new Map(edits.map((edit) => [edit.id, edit.body]))
    expect(byId.get('from')).toBe('[[archive/Alpha]] [[../other/Alpha]]')
    expect(byId.get('rel')).toBe('[[../archive/Alpha|doc]]')
    expect(byId.has('root')).toBe(false)
    expect(byId.has('dup')).toBe(false)
  })

  it('does not let a moved local link retarget a remaining duplicate basename', () => {
    const notes = [
      note('a', 'docs/Alpha.md'),
      note('dup', 'other/Alpha.md'),
      note('from', 'docs/From.md', '[[Alpha]]'),
    ]
    const next = applyPlan(notes, 'a', 'notes/Renamed.md')
    const from = next.find((item) => item.id === 'from')
    expect(from?.body).toBe('[[Renamed]]')
    expect(resolveNote('Renamed', next, from)?.id).toBe('a')
    expect(resolveNote('Alpha', next, from)?.id).toBe('dup')
  })

  it('updates links after a folder move that also changes the basename', () => {
    const notes = [
      note('a', 'docs/Alpha.md', '[[docs/Alpha]]'),
      note('from', 'docs/From.md', '[[Alpha]] [[docs/Alpha]]'),
      note('dup', 'other/Alpha.md'),
    ]
    const edits = planRename(notes, 'a', 'notes/Beta.md')
    const byId = new Map(edits.map((edit) => [edit.id, edit.body]))
    expect(byId.get('a')).toBe('[[notes/Beta]]')
    expect(byId.get('from')).toBe('[[Beta]] [[notes/Beta]]')
  })

  it('rewrites case-insensitive matches to the new path casing', () => {
    const notes = [note('a', 'Alpha.md'), note('b', 'B.md', '[[alpha]] [[ALPHA.md]]')]
    expect(planRename(notes, 'a', 'Renamed.md')[0]?.body).toBe('[[Renamed]] [[Renamed.md]]')
  })

  it('returns no edits when the id is missing or the path key is unchanged', () => {
    const notes = [note('a', 'Alpha.md', '[[Alpha]]'), note('b', 'B.md', '[[Alpha]]')]
    expect(planRename(notes, 'missing', 'Z.md')).toEqual([])
    expect(planRename(notes, 'a', 'Alpha.md')).toEqual([])
    expect(planRename(notes, 'a', './Alpha.md')).toEqual([])
  })

  it('ignores notes from other projects', () => {
    const notes = [
      note('a', 'Alpha.md'),
      note('b', 'B.md', '[[Alpha]]'),
      note('x', 'X.md', '[[Alpha]]', { projectId: 'p2' }),
    ]
    const edits = planRename(notes, 'a', 'Z.md')
    expect(edits.map((edit) => edit.id)).toEqual(['b'])
  })

  it('leaves markdown links and already missing wiki links unchanged', () => {
    const notes = [
      note('a', 'Alpha.md'),
      note('b', 'B.md', '[Alpha](Alpha.md) [[Missing]] [[Alpha]]'),
    ]
    expect(planRename(notes, 'a', 'Z.md')[0]?.body).toBe('[Alpha](Alpha.md) [[Missing]] [[Z]]')
  })

  it('rewrites wiki embeds and unicode note names', () => {
    const notes = [
      note('a', '旧名.md', 'embed ![[旧名]]'),
      note('b', 'B.md', 'see ![[旧名.md|別名]]'),
    ]
    const edits = planRename(notes, 'a', '新名.md')
    const byId = new Map(edits.map((edit) => [edit.id, edit.body]))
    expect(byId.get('a')).toBe('embed ![[新名]]')
    expect(byId.get('b')).toBe('see ![[新名.md|別名]]')
  })

  it('still rewrites unique path links when the destination basename stays unique', () => {
    const notes = [
      note('a', 'Alpha.md'),
      note('b', 'B.md', '[[Alpha]]'),
      note('c', 'C.md', '[[Alpha.md]]'),
    ]
    const next = applyPlan(notes, 'a', 'folder/Z.md')
    expect(next.find((item) => item.id === 'b')?.body).toBe('[[Z]]')
    expect(next.find((item) => item.id === 'c')?.body).toBe('[[Z.md]]')
    expect(resolveNote('Z', next)?.id).toBe('a')
  })

  it('leaves outbound links alone when they still resolve from the new folder', () => {
    const notes = [
      note('a', 'docs/Alpha.md', 'see [[Beta]]'),
      note('b', 'docs/Beta.md'),
    ]
    expect(planRename(notes, 'a', 'notes/Alpha.md')).toEqual([])
  })

  it('preserves a relative link when the source moves into a deeper folder', () => {
    const notes = [
      note('a', 'docs/Alpha.md'),
      note('source', 'notes/Source.md', 'see [[../docs/Alpha.MD#Top|doc]]'),
    ]
    const changed = planRename(notes, 'source', 'notes/sub/Source.md')
    expect(changed).toEqual([{id:'source', path:'notes/sub/Source.md', revision:'rev-source',
      body:'see [[../../docs/Alpha.MD#Top|doc]]'}])
  })

  it('keeps an existing link from switching to a newly introduced local duplicate', () => {
    const notes = [
      note('a', 'docs/Alpha.md'),
      note('source', 'notes/Source.md', 'see [[Alpha|original]]'),
      note('other', 'notes/Beta.md'),
    ]
    const changed = planRename(notes, 'other', 'notes/Alpha.md')
    expect(changed[0]?.body).toBe('see [[docs/Alpha|original]]')
  })

  it('refuses to break a unique link if the new name cannot be a wiki target', () => {
    const notes = [note('a', 'Alpha.md'), note('b', 'From.md', '[[Alpha]]')]
    expect(() => planRename(notes, 'a', 'Topic#Part.md')).toThrow('Cannot preserve')
    expect(() => planRename(notes, 'a', 'Topic]]rest.md')).toThrow('Cannot preserve')
  })

  it('keeps previously unique links resolving to the same note after the plan is applied', () => {
    const notes = [
      note('a', 'docs/Alpha.md', 'self [[Alpha]] [[docs/Alpha.md#Top|me]]'),
      note('dup', 'other/Alpha.md', '[[other/Alpha]]'),
      note('from', 'docs/From.md', '[[Alpha]] [[../other/Alpha]] [[docs/Alpha]]'),
      note('rel', 'notes/Rel.md', '[[../docs/Alpha]]'),
      note('root', 'Root.md', '[[docs/Alpha]] `[[docs/Alpha]]`'),
    ]
    const before = uniqueTargets(notes, 'a')
    expect(before.length).toBeGreaterThan(0)
    const next = applyPlan(notes, 'a', 'archive/Topic.md')
    const afterIndex = indexNotes(next)
    for (const item of next) {
      const prior = notes.find((entry) => entry.id === item.id)
      if (!prior) continue
      const oldLinks = parseLinks(prior.body)
      const newLinks = parseLinks(item.body)
      expect(newLinks).toHaveLength(oldLinks.length)
      for (let i = 0; i < oldLinks.length; i += 1) {
        const old = oldLinks[i]
        const link = newLinks[i]
        if (!old || !link) continue
        if (resolveNote(old.target, notes, prior)?.id !== 'a') continue
        expect(lookupNote(afterIndex, link.target, item)?.id).toBe('a')
      }
    }
    expect(resolveNote('other/Alpha', next)?.id).toBe('dup')
  })
})
