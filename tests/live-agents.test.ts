import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import type { Session } from '../packages/shared/src/model'
import type { Roadmap } from '../packages/shared/src/roadmap'
import { LiveAgents } from '../apps/web/src/LiveAgents'

const map: Roadmap = {
  id: 'map',
  projectId: 'repo',
  base: 'base',
  provider: 'codex',
  model: '',
  status: 'running',
  created: 0,
  updated: 0,
  tokens: 0,
  elapsed: 0,
  revision: 1,
  message: '',
  goal: 'Improve search',
  capacity: 6,
  runChecks: true,
  autoApply: false,
  repairLimit: 1,
  runtimeMinutes: 15,
  tokenBudget: 0,
  steps: [
    {
      text: 'Update search',
      after: [],
      tests: true,
      checkpoint: false,
      state: 'running',
      leadId: 'lead',
      previous: ['old'],
    },
  ],
}
function member(id: string, status: Session['status'], leadId = 'lead'): Session {
  return {
    id,
    status,
    projectId: 'repo',
    title: id,
    externalId: '',
    provider: 'grok',
    model: '',
    location: '',
    writable: false,
    updated: 0,
    context: [],
    team: { index: id === leadId ? 0 : 1, leadId, role: id, brief: '' },
  }
}
function render(sessions: Session[], status: Roadmap['status'] = 'running') {
  return renderToStaticMarkup(
    createElement(LiveAgents, {
      map: { ...map, status },
      sessions,
      streams: new Map(sessions.map((s) => [s.id, 'output-' + s.id])),
      openTeam() {},
    }),
  )
}

it('shows live output only for running members of current teams and keeps the last edited file', () => {
  const worker = member('Builder', 'running')
  worker.changedFiles = ['first.ts', 'search.ts']
  const html = render([
    worker,
    member('Reviewer', 'waiting'),
    member('Verifier', 'stopped'),
    member('old', 'complete', 'old'),
    { ...member('other', 'running'), projectId: 'another' },
  ])
  expect(html).toContain('output-Builder')
  expect(html).toContain('search.ts')
  expect(html).toContain('Step 1 · Try 2')
  expect(html).toContain('Approval needed')
  expect(html).toContain('Stopped')
  expect(html).toContain('All attempts')
  expect(html).not.toMatch(/output-Reviewer|output-Verifier|other|Open old|first\.ts/)
})

it('counts prior passes once, includes zero reports and distinguishes missing cache data', () => {
  const builder = member('Builder', 'running')
  builder.team!.priorTokens = 25
  builder.usage = { scope: 'turn', inputTokens: 40, outputTokens: 10, cachedInputTokens: 20 }
  const lead = member('lead', 'running')
  lead.provider = 'codex'
  lead.team!.priorTokens = 35
  lead.usage = { scope: 'thread', inputTokens: 90, outputTokens: 10 }
  const zero = member('Verifier', 'complete')
  zero.usage = { scope: 'turn', inputTokens: 0, outputTokens: 0 }
  const html = render([builder, lead, zero, member('Tester', 'stopped')])
  expect(html).toContain('175 reported tokens')
  expect(html).toContain('75 tokens · 20 cached')
  expect(html).toContain('20 cached input tokens in latest reports')
  expect(html).toContain('Grok Build · 0 tokens')
  expect(html).toContain('No report')
})

it('hides empty grids and collapses inactive roadmaps without replaying stale output', () => {
  expect(render([])).toBe('')
  for (const status of ['paused', 'ready', 'cancelled', 'applied'] as const) {
    const html = render([member('Builder', 'running')], status)
    expect(html).toContain('aria-expanded="false"')
    expect(html).not.toContain('output-Builder')
  }
})
