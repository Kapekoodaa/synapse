import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { WavePreview } from '../apps/web/src/WavePreview'
import { firstWave, stepCost, type RoadmapPlan, type RoadmapStep } from '../packages/shared/src/roadmap'

function step(overrides: Partial<RoadmapStep> = {}): RoadmapStep {
  return { after: [], tests: false, checkpoint: false, text: 'Private task', ...overrides }
}

function planOf(
  steps: RoadmapStep[],
  capacity = 6,
  mode: RoadmapPlan['mode'] = 'assisted',
): Pick<RoadmapPlan, 'steps' | 'capacity' | 'mode'> {
  return { steps, capacity, mode }
}

function preview(steps: RoadmapStep[], capacity = 6, mode: RoadmapPlan['mode'] = 'assisted') {
  return renderToStaticMarkup(createElement(WavePreview, { plan: planOf(steps, capacity, mode) }))
}

function peakSlots(plan: Pick<RoadmapPlan, 'steps' | 'capacity' | 'mode'>) {
  return firstWave(plan).reduce((sum, index) => sum + stepCost(plan.steps[index]), 0)
}

function expectedSummary(plan: Pick<RoadmapPlan, 'steps' | 'capacity' | 'mode'>) {
  const wave = firstWave(plan)
  const numbers = wave.map((index) => index + 1).join(', ')
  const peak = peakSlots(plan)
  const deferred = plan.steps.length - wave.length
  return (
    `First wave · ${wave.length === 1 ? 'Step' : 'Steps'} ${numbers} · ${peak} of ${plan.capacity} slots` +
    (deferred > 0 ? ` · ${deferred} deferred` : '')
  )
}

function deferredLine(html: string, stepNumber: number) {
  const items = html.match(/<li>[\s\S]*?<\/li>/g) ?? []
  return items.find((item) => new RegExp(`Step ${stepNumber}\\b`).test(item)) ?? ''
}

describe('WavePreview', () => {
  it('does not advertise a wave for incomplete or blocked plans', () => {
    expect(preview([])).toBe('')
    expect(preview([step(), step({ text: '  ' })])).toBe('')
    const blocked = planOf([step({ after: [1] })])
    expect(firstWave(blocked)).toEqual([])
    expect(preview(blocked.steps)).toBe('')
  })

  it('shows one-based numbers, peak capacity and no private text or interactive elements', () => {
    const current = planOf([step({ tests: true }), step()])
    const markup = preview(current.steps, current.capacity, current.mode)
    const wave = firstWave(current)
    expect(wave).toEqual([0, 1])
    expect(peakSlots(current)).toBe(stepCost(current.steps[0]) + stepCost(current.steps[1]))
    expect(markup).toContain('class="wave-preview"')
    expect(markup).toContain('Steps 1, 2 · 5 of 6 slots')
    expect(markup).not.toMatch(/Private task|deferred|<(button|a|input|select|textarea|form)\b/)
    expect(markup).not.toContain('<details')
  })

  it('skips overlapping and dependent steps without renumbering later work', () => {
    const same = step({ focus: ['shared.ts'] })
    const current = planOf([same, same, step({ after: [1] }), step()])
    const html = preview(current.steps, current.capacity, current.mode)
    expect(firstWave(current)).toEqual([0, 3])
    expect(html).toContain('Steps 1, 4 · 4 of 6 slots · 2 deferred')
    expect(html).toContain('<details')
    expect(deferredLine(html, 2)).toMatch(/shared/i)
    expect(deferredLine(html, 3)).toMatch(/after/i)
    expect(deferredLine(html, 3)).toMatch(/\b1\b/)
    expect(html).not.toMatch(/shared\.ts|Private task/)
  })

  it('accounts for supervision and capacity separately', () => {
    const steps = [step({ tests: true }), step(), step()]
    const supervised = planOf(steps, 6, 'supervised')
    const supervisedHtml = preview(steps, 6, 'supervised')
    expect(firstWave(supervised)).toEqual([0])
    expect(peakSlots(supervised)).toBe(stepCost(steps[0]))
    expect(supervisedHtml).toContain(expectedSummary(supervised))
    expect(deferredLine(supervisedHtml, 2)).toMatch(/supervised/i)
    expect(deferredLine(supervisedHtml, 3)).toMatch(/supervised/i)

    const limited = planOf(steps, 5)
    const limitedHtml = preview(steps, 5)
    const wave = firstWave(limited)
    expect(wave).toEqual([0, 1])
    expect(peakSlots(limited)).toBe(wave.reduce((sum, index) => sum + stepCost(steps[index]), 0))
    expect(limitedHtml).toContain(expectedSummary(limited))
    expect(limitedHtml).toContain(`${peakSlots(limited)} of ${limited.capacity} slots`)
    expect(deferredLine(limitedHtml, 3)).toMatch(/capacity/i)
  })

  it('only offers a disclosure for waiting steps and explains dependencies in plan order', () => {
    expect(preview([step(), step()])).not.toContain('<details')
    const steps = [step(), step({ after: [1] }), step({ after: [1, 2] })]
    const assisted = planOf(steps)
    const html = preview(steps)
    expect(firstWave(assisted)).toEqual([0])
    expect(html).toContain(expectedSummary(assisted))
    expect(html).toContain('<details')
    expect(html).toContain('<summary>')
    expect(html.match(/<li>/g)).toHaveLength(2)
    expect(html).toMatch(/Step 2.*after step 1\./i)
    expect(html).toMatch(/Step 3.*after steps 1, 2\./i)
    expect(deferredLine(html, 2)).toMatch(/after/i)
    expect(deferredLine(html, 2)).toMatch(/\b1\b/)
    expect(deferredLine(html, 3)).toMatch(/after/i)
    expect(deferredLine(html, 3)).toMatch(/\b1\b/)
    expect(deferredLine(html, 3)).toMatch(/\b2\b/)

    const supervised = planOf(steps, 6, 'supervised')
    const supervisedHtml = preview(steps, 6, 'supervised')
    expect(firstWave(supervised)).toEqual([0])
    expect(supervisedHtml).toContain(expectedSummary(supervised))
    expect(supervisedHtml).toContain('<details')
    expect(deferredLine(supervisedHtml, 2)).toMatch(/after/i)
    expect(deferredLine(supervisedHtml, 2)).toMatch(/\b1\b/)
    expect(deferredLine(supervisedHtml, 3)).toMatch(/after/i)
    expect(deferredLine(supervisedHtml, 3)).toMatch(/\b1\b/)
    expect(deferredLine(supervisedHtml, 3)).toMatch(/\b2\b/)
  })

  it('explains shared paths without exposing paths or instructions, including in supervised mode', () => {
    const steps = [step({ focus: ['Hidden/App.ts'] }), step({ focus: ['hidden/app.ts'] }), step()]
    const assisted = planOf(steps)
    const assistedHtml = preview(steps)
    expect(firstWave(assisted)).toEqual([0, 2])
    expect(assistedHtml).toContain(expectedSummary(assisted))
    expect(assistedHtml).toContain('Steps 1, 3')
    expect(deferredLine(assistedHtml, 2)).toMatch(/shared/i)
    expect(assistedHtml).toMatch(/Step 2.*shared file/i)
    expect(assistedHtml).not.toMatch(/hidden|app\.ts|private task/i)

    const supervised = planOf(steps, 6, 'supervised')
    const supervisedHtml = preview(steps, 6, 'supervised')
    expect(firstWave(supervised)).toEqual([0])
    expect(supervisedHtml).toContain(expectedSummary(supervised))
    expect(deferredLine(supervisedHtml, 2)).toMatch(/supervised/i)
    expect(deferredLine(supervisedHtml, 2)).toMatch(/shared/i)
    expect(supervisedHtml).toMatch(/supervised.*shared file/i)
    expect(supervisedHtml).not.toMatch(/hidden|app\.ts|private task/i)
  })

  it('explains capacity for a skipped three-slot team when two smaller teams fit', () => {
    const heavy = step({ tests: true })
    const steps = [step(), heavy, step(), step()]
    const current = planOf(steps, 6)
    const html = preview(steps, 6)
    const wave = firstWave(current)
    expect(wave).toEqual([0, 2, 3])
    expect(peakSlots(current)).toBe(6)
    expect(html).toContain(expectedSummary(current))
    expect(html).toContain('Steps 1, 3, 4')
    expect(deferredLine(html, 2)).toMatch(/capacity/i)
    expect(deferredLine(html, 2)).toContain(String(stepCost(heavy)))
    expect(html).toMatch(/step 2[\s\S]*capacity/i)

    const tight = planOf([step(), heavy], 2)
    const tightHtml = preview(tight.steps, tight.capacity)
    expect(firstWave(tight)).toEqual([0])
    expect(stepCost(heavy)).toBeGreaterThan(tight.capacity)
    expect(deferredLine(tightHtml, 2)).toMatch(/capacity/i)
    expect(tightHtml).toMatch(/capacity/i)

    const supervisedWave = planOf(steps, 6, 'supervised')
    const supervisedWaveHtml = preview(steps, 6, 'supervised')
    expect(firstWave(supervisedWave)).toEqual([0])
    expect(supervisedWaveHtml).toContain(expectedSummary(supervisedWave))
    expect(deferredLine(supervisedWaveHtml, 2)).toMatch(/supervised/i)
    expect(deferredLine(supervisedWaveHtml, 3)).toMatch(/supervised/i)
    expect(deferredLine(supervisedWaveHtml, 4)).toMatch(/supervised/i)

    const supervisedCapacity = planOf([step({ tests: true }), heavy], 4, 'supervised')
    const supervisedCapacityHtml = preview(supervisedCapacity.steps, 4, 'supervised')
    expect(firstWave(supervisedCapacity)).toEqual([0])
    expect(peakSlots(supervisedCapacity)).toBe(stepCost(supervisedCapacity.steps[0]))
    expect(stepCost(heavy)).toBeGreaterThan(supervisedCapacity.capacity - peakSlots(supervisedCapacity))
    expect(deferredLine(supervisedCapacityHtml, 2)).toMatch(/supervised/i)
    expect(deferredLine(supervisedCapacityHtml, 2)).toMatch(/capacity/i)
  })
})
