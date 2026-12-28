import { firstWave, stepCost, type RoadmapPlan, type RoadmapStep } from '../../../packages/shared/src/roadmap'

function deferralReason(step: RoadmapStep, supervised: boolean, busy: Set<string>, remaining: number) {
  if (step.after.length)
    return 'Starts after ' + (step.after.length === 1 ? 'step ' : 'steps ') + step.after.join(', ') + '.'
  const reasons = []
  if (supervised) reasons.push('Supervised mode runs one step at a time.')
  if (step.focus?.some((path) => busy.has(path.toLowerCase())))
    reasons.push('A shared file hint overlaps with the first wave.')
  const cost = stepCost(step)
  if (cost > remaining) reasons.push(`Needs ${cost} slots. Remaining capacity is ${remaining}.`)
  return reasons.join(' ')
}

export function WavePreview({ plan }: { plan: Pick<RoadmapPlan, 'steps' | 'capacity' | 'mode'> }) {
  if (!Array.isArray(plan?.steps) || plan.steps.length === 0) return null
  if (plan.steps.some((step) => typeof step?.text !== 'string' || !step.text.trim())) return null

  const wave = firstWave(plan)
  if (!wave.length) return null

  const numbers = wave.map((index) => index + 1).join(', ')
  const selected = wave.map((index) => plan.steps[index])
  const peak = selected.reduce((sum, step) => sum + stepCost(step), 0)
  const busy = new Set(selected.flatMap((step) => step.focus?.map((path) => path.toLowerCase()) ?? []))
  const deferred = plan.steps.length - wave.length
  const remaining = plan.capacity - peak
  const waiting = plan.steps.flatMap((step, index) => (wave.includes(index) ? [] : [{ step, index }]))

  const summary = (
    <p className="wave-preview">
      First wave · {wave.length === 1 ? 'Step' : 'Steps'} {numbers} · {peak} of {plan.capacity} slots
      {deferred > 0 ? ` · ${deferred} deferred` : ''}
    </p>
  )
  if (!waiting.length) return summary

  return (
    <div className="wave-preview-block">
      {summary}
      <details className="wave-deferred">
        <summary>Why steps are deferred</summary>
        <ul>
          {waiting.map(({ step, index }) => (
            <li key={index}>
              <strong>Step {index + 1}</strong> ·{' '}
              {deferralReason(step, plan.mode === 'supervised', busy, remaining)}
            </li>
          ))}
        </ul>
      </details>
    </div>
  )
}
