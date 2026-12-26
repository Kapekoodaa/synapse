import { StepMemories, type MemoryIndex } from './StepMemories'
import { useId, useLayoutEffect, useRef } from 'react'
import { Flag, FlaskConical, Plus, X } from 'lucide-react'
import type { RoadmapStep } from '../../../packages/shared/src/roadmap'
import './roadmapEditor.css'

const MAX_STEPS = 24
const MAX_TEXT = 4000

function copyStep(step: RoadmapStep): RoadmapStep {
  return {
    ...(step.memories?.length ? { memories: step.memories } : {}),
    text: step.text,
    after: [...step.after],
    tests: step.tests,
    checkpoint: step.checkpoint,
  }
}

function earlierAfter(after: number[], stepNumber: number) {
  return [...new Set(after.filter((n) => Number.isInteger(n) && n >= 1 && n < stepNumber))].sort(
    (a, b) => a - b,
  )
}

function remapAfterRemoval(after: number[], removed: number, nextStepNumber: number) {
  return earlierAfter(
    after.flatMap((n) => (n === removed ? [] : [n > removed ? n - 1 : n])),
    nextStepNumber,
  )
}

function blankStep(): RoadmapStep {
  return { text: '', after: [], tests: false, checkpoint: false }
}

export function RoadmapEditor({
  steps,
  memories,
  goal,
  onChange,
  disabled = false,
}: {
  steps: RoadmapStep[]
  memories?: MemoryIndex
  goal?: string
  onChange: (steps: RoadmapStep[]) => void
  disabled?: boolean
}) {
  const uid = useId()
  const addRef = useRef<HTMLButtonElement>(null)
  const pendingFocus = useRef<{ kind: 'text' | 'add'; index: number } | null>(null)
  const canAdd = !disabled && steps.length < MAX_STEPS

  useLayoutEffect(() => {
    const pending = pendingFocus.current
    if (!pending) return
    pendingFocus.current = null
    if (pending.kind === 'add') {
      addRef.current?.focus()
      return
    }
    document.getElementById(uid + 'text-' + pending.index)?.focus()
  }, [uid, steps])

  function emit(next: RoadmapStep[]) {
    if (disabled) return
    onChange(next.map(copyStep))
  }

  function patch(index: number, next: Partial<RoadmapStep>) {
    emit(steps.map((step, i) => (i === index ? { ...step, ...next } : step)))
  }

  function addStep() {
    if (!canAdd) return
    pendingFocus.current = { kind: 'text', index: steps.length }
    emit([...steps, blankStep()])
  }

  function removeStep(index: number) {
    if (disabled) return
    const removed = index + 1
    const next = steps
      .filter((_, i) => i !== index)
      .map((step, i) => ({
        ...step,
        after: remapAfterRemoval(step.after, removed, i + 1),
      }))
    pendingFocus.current = next.length
      ? { kind: 'text', index: Math.min(index, next.length - 1) }
      : { kind: 'add', index: 0 }
    emit(next)
  }

  function toggleAfter(index: number, dep: number) {
    const stepNumber = index + 1
    if (dep < 1 || dep >= stepNumber) return
    const current = earlierAfter(steps[index]?.after ?? [], stepNumber)
    const after = current.includes(dep)
      ? current.filter((n) => n !== dep)
      : [...current, dep].sort((a, b) => a - b)
    patch(index, { after })
  }

  return (
    <section className="roadmap-editor" aria-labelledby={uid + 'title'} aria-disabled={disabled || undefined}>
      <div className="roadmap-editor-head">
        <div>
          <h2 id={uid + 'title'}>Milestones</h2>
          <p id={uid + 'help'}>
            Ordered steps. Dependencies may only name earlier steps. A checkpoint pauses after that wave.
          </p>
        </div>
        <button
          ref={addRef}
          type="button"
          className="btn ghost sm"
          disabled={!canAdd}
          aria-label="Add step"
          onClick={addStep}
        >
          <Plus size={15} aria-hidden />
          Add step
        </button>
      </div>
      {steps.length === 0 ? (
        <p className="roadmap-empty">No milestones yet. Add a step to start the roadmap.</p>
      ) : (
        <ol className="roadmap-steps" aria-describedby={uid + 'help'}>
          {steps.map((step, index) => {
            const n = index + 1
            const textId = uid + 'text-' + index
            const afterId = uid + 'after-' + index
            return (
              <li key={index} className="roadmap-step">
                <div className="roadmap-step-head">
                  <label htmlFor={textId}>Step {n}</label>
                  <button
                    type="button"
                    className="icon"
                    disabled={disabled}
                    aria-label={'Remove step ' + n}
                    onClick={() => removeStep(index)}
                  >
                    <X size={15} aria-hidden />
                  </button>
                </div>
                <textarea
                  id={textId}
                  className="scroll"
                  value={step.text}
                  maxLength={MAX_TEXT}
                  rows={3}
                  disabled={disabled}
                  placeholder="Describe this milestone and how to accept it"
                  onChange={(event) => patch(index, { text: event.target.value.slice(0, MAX_TEXT) })}
                />
                {index > 0 && (
                  <div className="roadmap-after" role="group" aria-labelledby={afterId}>
                    <span id={afterId}>After</span>
                    {steps.slice(0, index).map((_, depIndex) => {
                      const dep = depIndex + 1
                      const checked = step.after.includes(dep)
                      return (
                        <label key={dep} className={'roadmap-chip' + (checked ? ' on' : '')}>
                          <input
                            type="checkbox"
                            checked={checked}
                            disabled={disabled}
                            aria-label={'Step ' + n + ' after step ' + dep}
                            onChange={() => toggleAfter(index, dep)}
                          />
                          <span>{dep}</span>
                        </label>
                      )
                    })}
                  </div>
                )}
                <div className="roadmap-flags">
                  <label>
                    <input
                      type="checkbox"
                      checked={step.tests}
                      disabled={disabled}
                      aria-label={'Separate test writer for step ' + n}
                      onChange={(event) => patch(index, { tests: event.target.checked })}
                    />
                    <FlaskConical size={14} aria-hidden />
                    Separate test writer
                  </label>
                  <label>
                    <input
                      type="checkbox"
                      checked={step.checkpoint}
                      disabled={disabled}
                      aria-label={'Human checkpoint after step ' + n}
                      onChange={(event) => patch(index, { checkpoint: event.target.checked })}
                    />
                    <Flag size={14} aria-hidden />
                    Checkpoint after this wave
                  </label>
                </div>
                {memories && (
                  <StepMemories
                    index={memories}
                    step={n}
                    query={step.text + ' ' + (goal ?? '')}
                    selected={step.memories}
                    onChange={(value) => patch(index, { memories: value })}
                  />
                )}
              </li>
            )
          })}
        </ol>
      )}
    </section>
  )
}
