import { useEffect, useState } from 'react'
import { Flag, Pin } from 'lucide-react'
import type {Note} from '../../../packages/shared/src/model'
import { api } from './api'
import { preservePlanSteps } from './planSteps'
import './workspaceTools.css'

type Plan = { revision: number; goal: string; steps: { text: string; done: boolean }[]; pins: string[] }
export function ProjectPlan({
  project,
  notes,
  insert,
  onMilestone,
  attach,
  selected,
  disabled,
}: {
  project: string
  notes: Note[]
  insert: (text: string) => void
  onMilestone?: (text: string) => void
  attach: (id: string) => void
  selected: string[]
  disabled: boolean
}) {
  const [saved, setSaved] = useState<Plan>()
  const [edit, setEdit] = useState<Plan>()
  const [steps, setSteps] = useState('')
  const [search, setSearch] = useState('')
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const path = 'plan/' + encodeURIComponent(project)
  useEffect(() => {
    let active = true
    api<Plan>(path)
      .then((value) => {
        if (active) setSaved(value)
      })
      .catch(() => {
        if (active) setError('Could not load this project plan.')
      })
    return () => {
      active = false
    }
  }, [path])
  if (!saved) return error ? <p className="error">{error}</p> : null
  const plan = edit ?? saved
  const remaining = saved.steps.filter((s) => !s.done)
  const memories = notes.filter((n) => n.kind === 'memory' && n.projectId === project)
  const pinned = memories.filter((n) => plan.pins.includes(n.id))
  const visible = memories
    .filter((n) => !plan.pins.includes(n.id) && n.title.toLowerCase().includes(search.toLowerCase()))
    .slice(0, 6)
  async function save(next: Plan) {
    setSaving(true)
    if (!edit) setSaved(next)
    setError('')
    try {
      setSaved(await api<Plan>(path, next))
      setEdit(undefined)
    } catch (e) {
      setSaved(saved)
      setError((e as Error).message)
    } finally {
      setSaving(false)
    }
  }
  const summary = saved.steps.length
    ? `${saved.steps.length - remaining.length}/${saved.steps.length} complete`
    : ''
  return (
    <details
      className="project-plan"
      onKeyDown={(event) => {
        if (event.key !== 'Enter') return
        event.stopPropagation()
        if (event.target instanceof HTMLInputElement && event.target.type === 'search') event.preventDefault()
      }}
    >
      <summary>
        <Flag size={14} />
        <strong>{saved.goal || 'Project goal'}</strong>
        {summary && <span>{summary}</span>}
        {pinned.length > 0 && (
          <span>
            <Pin size={12} /> {pinned.length}
          </span>
        )}
      </summary>
      <fieldset disabled={disabled || saving}>
        {edit ? (
          <>
            <label>
              Goal
              <textarea
                value={edit.goal}
                maxLength={4000}
                rows={2}
                onChange={(e) => setEdit({ ...edit, goal: e.target.value })}
              />
            </label>
            <label>
              Milestones · one per line
              <textarea rows={4} value={steps} onChange={(e) => setSteps(e.target.value)} />
            </label>
            {memories.length > 0 && (
              <>
                <input
                  type="search"
                  aria-label="Find memory to pin"
                  placeholder="Find memory to pin"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                />
                {[...pinned, ...visible].map((n) => (
                  <label key={n.id}>
                    <input
                      type="checkbox"
                      checked={edit.pins.includes(n.id)}
                      onChange={(e) =>
                        setEdit({
                          ...edit,
                          pins: e.target.checked
                            ? [...edit.pins, n.id]
                            : edit.pins.filter((id) => id !== n.id),
                        })
                      }
                    />{' '}
                    {n.title}
                  </label>
                ))}
              </>
            )}
            <div className="row">
              <button
                type="button"
                className="btn sm primary"
                onClick={() => {
                  const lines = steps
                    .split('\n')
                    .map((s) => s.trim())
                    .filter(Boolean)
                  if (
                    lines.length > 30 ||
                    lines.some((s) => s.length > 400) ||
                    new Set(lines).size !== lines.length ||
                    pinned.length > 12
                  ) {
                    setError('Use up to 30 unique milestones of 400 characters and 12 pins.')
                    return
                  }
                  void save({
                    ...edit,
                    goal: edit.goal.trim(),
                    pins: pinned.map((n) => n.id),
                    steps: preservePlanSteps(saved.steps, lines),
                  })
                }}
              >
                Save plan
              </button>
              <button
                type="button"
                className="btn ghost sm"
                onClick={() => {
                  setEdit(undefined)
                  setError('')
                }}
              >
                Cancel
              </button>
            </div>
          </>
        ) : (
          <>
            {saved.steps.map((s, i) => (
              <label key={i}>
                <input
                  type="checkbox"
                  checked={s.done}
                  onChange={() =>
                    void save({
                      ...saved,
                      steps: saved.steps.map((step, j) => (j === i ? { ...step, done: !step.done } : step)),
                    })
                  }
                />{' '}
                {s.text}
              </label>
            ))}
            {pinned.map((n) => (
              <details key={n.id}>
                <summary>{n.title}</summary>
                <pre>{n.body}</pre>
                <button type="button" className="btn sm" onClick={() => attach(n.id)}>
                  {selected.includes(n.id) ? 'Detach memory' : 'Attach memory'}
                </button>
              </details>
            ))}
            <div className="row">
              <button
                type="button"
                className="btn sm"
                onClick={() => {
                  setEdit(saved)
                  setSteps(saved.steps.map((s) => s.text).join('\n'))
                }}
              >
                Edit plan
              </button>
              {remaining.length > 0 && onMilestone && (
                <button type="button" className="btn sm" title={remaining[0].text}
                  onClick={() => onMilestone([remaining[0].text, saved.goal && 'Project goal: ' + saved.goal].filter(Boolean).join('\n\n'))}>
                  <Flag size={14} />Use next milestone
                </button>
              )}
              {saved.goal && (
                <button
                  type="button"
                  className="btn sm"
                  onClick={() =>
                    insert(
                      [
                        'Goal: ' + saved.goal,
                        ...saved.steps.map((s) => (s.done ? '[x] ' : '[ ] ') + s.text),
                      ].join('\n'),
                    )
                  }
                >
                  Insert in prompt
                </button>
              )}
            </div>
          </>
        )}
        {error && (
          <p role="alert" className="error">
            {error}
          </p>
        )}
      </fieldset>
    </details>
  )
}
