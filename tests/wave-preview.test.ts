import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { WavePreview } from '../apps/web/src/WavePreview'
import type { RoadmapPlan, RoadmapStep } from '../packages/shared/src/roadmap'

function step(overrides: Partial<RoadmapStep> = {}): RoadmapStep {
  return { after: [], tests: false, checkpoint: false, text: 'Private task', ...overrides }
}

function preview(steps: RoadmapStep[], capacity = 6, mode: RoadmapPlan['mode'] = 'assisted') {
  return renderToStaticMarkup(createElement(WavePreview, { plan: { steps, capacity, mode } }))
}

describe('WavePreview', () => {
  it('does not advertise a wave for incomplete or blocked plans', () => {
    expect(preview([])).toBe('')
    expect(preview([step(), step({ text: '  ' })])).toBe('')
    expect(preview([step({ after: [1] })])).toBe('')
  })

  it('shows one-based numbers, peak capacity and no private text or interactive elements', () => {
    const markup = preview([step({ tests: true }), step()])
    expect(markup).toContain('class="wave-preview"')
    expect(markup).toContain('Steps 1, 2 · 5 of 6 slots')
    expect(markup).not.toMatch(/Private task|deferred|<(button|a|input|select|textarea|form)\b/)
  })

  it('skips overlapping and dependent steps without renumbering later work', () => {
    const same = step({ focus: ['shared.ts'] })
    expect(preview([same, same, step({ after: [1] }), step()])).toContain(
      'Steps 1, 4 · 4 of 6 slots · 2 deferred',
    )
  })

  it('accounts for supervision and capacity separately', () => {
    const steps = [step({ tests: true }), step(), step()]
    expect(preview(steps, 6, 'supervised')).toContain('Step 1 · 3 of 6 slots · 2 deferred')
    expect(preview(steps, 5)).toContain('Steps 1, 2 · 5 of 5 slots · 1 deferred')
  })
})
