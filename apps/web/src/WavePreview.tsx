import { firstWave, stepCost, type RoadmapPlan } from '../../../packages/shared/src/roadmap'

export function WavePreview({ plan }: { plan: Pick<RoadmapPlan, 'steps' | 'capacity' | 'mode'> }) {
  if (!Array.isArray(plan?.steps) || plan.steps.length === 0) return null
  if (plan.steps.some((step) => typeof step?.text !== 'string' || !step.text.trim())) return null

  const wave = firstWave(plan)
  if (!wave.length) return null

  const numbers = wave.map((index) => index + 1).join(', ')
  const peak = wave.reduce((sum, index) => {
    const step = plan.steps[index]
    return step ? sum + stepCost(step) : sum
  }, 0)
  const deferred = plan.steps.length - wave.length

  return (
    <p className="wave-preview">
      First wave · {wave.length === 1 ? 'Step' : 'Steps'} {numbers} · {peak} of {plan.capacity} slots
      {deferred > 0 ? ` · ${deferred} deferred` : ''}
    </p>
  )
}
