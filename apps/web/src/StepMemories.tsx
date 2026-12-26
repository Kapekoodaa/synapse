import { useMemo, useState } from 'react'
import { BookOpen } from 'lucide-react'
import type { Note } from '../../../packages/shared/src/model'
import { maxMemoriesPerStep, maxMemoryCharacters, type MemoryRef } from '../../../packages/shared/src/roadmap'
import { recall, type memoryIndex } from './projectMemory'
import './stepMemories.css'

const pageSize = 20
const noSelection: MemoryRef[] = []

export type MemoryIndex = ReturnType<typeof memoryIndex>
export function matchesRef(note: Note, ref: MemoryRef) {
  return (
    note.id === ref.id && note.path === ref.path && note.revision === ref.revision && note.kind === 'memory'
  )
}

export function StepMemories({
  index,
  selected = noSelection,
  query,
  step,
  onChange,
}: {
  index: MemoryIndex
  selected?: MemoryRef[]
  query: string
  step: number
  onChange: (memories: MemoryRef[] | undefined) => void
}) {
  const [expanded, setExpanded] = useState(false)
  const [search, setSearch] = useState('')
  const [limit, setLimit] = useState(pageSize)
  const filter = search.trim().toLowerCase()
  // Vaults can contain thousands of notes. Only rank an open step and
  // mount previews on request, even when several steps share the index.
  const { choices, suggested } = useMemo(() => {
    if (!expanded) return { choices: [], suggested: 0 }
    const ids = selected.map((m) => m.id)
    const top = filter ? [] : recall(index, query, ids)
    const skip = new Set([...ids, ...top.map((m) => m.note.id)])
    const others = index.filter(
      ({ note }) =>
        !skip.has(note.id) &&
        (!filter ||
          note.title.toLowerCase().includes(filter) ||
          note.path.toLowerCase().includes(filter) ||
          note.body.toLowerCase().includes(filter)),
    )
    return { choices: [...top, ...others], suggested: top.length }
  }, [expanded, filter, index, query, selected])
  if (!index.length && !selected.length) return null
  const attached = selected.map((ref) => index.find((m) => matchesRef(m.note, ref)))
  const total = attached.reduce((sum, m) => sum + (m?.note.body.length ?? 0), 0)
  const remove = (id: string) =>
    onChange(selected.length === 1 ? undefined : selected.filter((m) => m.id !== id))
  return (
    <details className="step-memories" onToggle={(e) => setExpanded(e.currentTarget.open)}>
      <summary>
        <BookOpen size={13} aria-hidden /> Project memory ·{' '}
        {attached.some((m) => !m)
          ? 'Review changed memory'
          : selected.length
            ? selected.length + ' attached'
            : suggested
              ? suggested + ' suggested'
              : index.length.toLocaleString() + ' available'}
      </summary>
      {expanded && (
        <>
          <p>
            Only attached memories go to this step’s team. Review the saved Markdown before sharing it.
            Drafting uses the goal alone.
          </p>
          <div className="step-memory-count">
            {selected.length} / {maxMemoriesPerStep} memories · {total.toLocaleString()} /{' '}
            {maxMemoryCharacters.toLocaleString()} characters
          </div>
          {selected.map((ref, i) => (
            <div className="memory-choice attached" key={ref.id}>
              <div>
                {attached[i] ? (
                  <Preview entry={attached[i]} />
                ) : (
                  <span role="alert">
                    {ref.path} changed or was removed. Remove it and review the current version.
                  </span>
                )}
              </div>
              <button
                type="button"
                className="btn sm"
                aria-label={'Remove ' + ref.path + ' from step ' + step}
                onClick={() => remove(ref.id)}
              >
                Remove
              </button>
            </div>
          ))}
          <input
            type="search"
            aria-label={'Find memories for step ' + step}
            value={search}
            placeholder="Find a project memory"
            onChange={(e) => {
              setSearch(e.target.value)
              setLimit(pageSize)
            }}
          />
          <div className="memory-options">
            {choices.slice(0, limit).map((entry) => {
              const { id, path, revision, body } = entry.note
              const tooLong = total + body.length > maxMemoryCharacters
              return (
                <div key={id} className="memory-choice">
                  <div>
                    <Preview entry={entry} />
                    {tooLong && <small>Exceeds this step’s character limit</small>}
                  </div>
                  <button
                    type="button"
                    className="btn sm"
                    disabled={selected.length >= maxMemoriesPerStep || tooLong}
                    aria-label={'Attach ' + path + ' to step ' + step}
                    onClick={() => onChange([...selected, { id, path, revision }])}
                  >
                    Attach
                  </button>
                </div>
              )
            })}
            {!!filter && !choices.length && <p>No other saved memories match.</p>}
            {limit < choices.length && (
              <button type="button" className="btn sm" onClick={() => setLimit(limit + pageSize)}>
                Show more memories · {choices.length - limit} left
              </button>
            )}
          </div>
        </>
      )}
    </details>
  )
}
function Preview({ entry }: { entry: MemoryIndex[number] }) {
  const [open, setOpen] = useState(false)
  return (
    <details onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>
        {entry.note.title} <small>· {entry.note.body.length.toLocaleString()} characters</small>
      </summary>
      <small>{entry.note.path}</small>
      {entry.changed && <p>Newer changes in {entry.changed}. Check whether this memory still applies.</p>}
      {open && <pre>{entry.note.body}</pre>}
    </details>
  )
}
