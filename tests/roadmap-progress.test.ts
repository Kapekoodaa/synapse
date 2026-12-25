import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { Session } from '../packages/shared/src/model'
import type { Roadmap } from '../packages/shared/src/roadmap'
import { RoadmapProgress, RoadmapProgressView } from '../apps/web/src/RoadmapProgress'

const MARKER = 'NEUTRAL_MARKER_ROADMAP_PROGRESS'
const PROJECT = 'project-progress'
const root = join(dirname(fileURLToPath(import.meta.url)), '..')

type Step = Roadmap['steps'][number]
type StepState = Step['state']

function step(state: StepState, extra: Partial<Step> = {}): Step {
  return {
    text: MARKER + ' ' + state,
    after: [],
    tests: false,
    checkpoint: false,
    state,
    ...extra,
  }
}

function session(partial: Partial<Session> = {}): Session {
  return {
    id: 'lead-1',
    projectId: PROJECT,
    title: 'Lead',
    provider: 'codex',
    model: 'model',
    externalId: 'ext',
    status: 'running',
    context: [],
    updated: 1000,
    writable: false,
    location: '/',
    team: { leadId: 'lead-1', index: 0, role: 'Lead', brief: 'Coordinate' },
    ...partial,
  }
}

function worker(id: string, leadId: string, partial: Partial<Session> = {}): Session {
  return session({
    id,
    title: 'Worker',
    writable: true,
    team: { leadId, index: 1, role: 'Builder', brief: 'Build' },
    ...partial,
  })
}

function roadmap(steps: Step[]): Roadmap {
  return {
    id: 'map-progress',
    projectId: PROJECT,
    base: 'base',
    created: 1,
    updated: 1,
    status: 'running',
    message: MARKER,
    goal: MARKER,
    steps,
    tokens: 0,
    elapsed: 0,
    revision: 1,
    provider: 'codex',
    model: 'model',
    capacity: 2,
    runChecks: false,
    autoApply: false,
    repairLimit: 0,
    tokenBudget: 0,
    runtimeMinutes: 3,
  }
}

function markup(
  map: Roadmap,
  sessions: readonly Session[],
  needsAttention?: boolean,
) {
  const streams = new Map<string, string>()
  if (needsAttention === undefined) {
    return renderToStaticMarkup(
      createElement(RoadmapProgress, {
        map,
        sessions,
        streams,
        onOpen() {},
      }),
    )
  }
  return renderToStaticMarkup(
    createElement(RoadmapProgressView, {
      map,
      sessions,
      streams,
      onOpen() {},
      needsAttention,
      onNeedsAttention() {},
      onAllSteps() {},
    }),
  )
}

function indexes(html: string) {
  return [...html.matchAll(/class="roadmap-progress-index">(\d+)</g)].map((match) => Number(match[1]))
}

function texts(html: string) {
  return [...html.matchAll(/class="roadmap-progress-text">([^<]*)</g)].map((match) => match[1])
}

function header(html: string) {
  const live = html.match(/class="roadmap-progress-live"[^>]*>[\s\S]*?<\/p>/)?.[0] ?? ''
  const meter = html.match(/<meter\b[^>]*>/)?.[0] ?? ''
  return { live, meter }
}

const mixedSteps = [
  step('pending', { leadId: 'lead-1', text: MARKER + ' pending' }),
  step('blocked', {
    leadId: 'lead-2',
    text: MARKER + ' blocked',
    report: MARKER + ' handoff',
    files: ['blocked.ts'],
  }),
  step('running', { leadId: 'lead-3', text: MARKER + ' waiting-lead' }),
  step('integrated', { leadId: 'lead-4', text: MARKER + ' integrated' }),
  step('running', { leadId: 'lead-5', text: MARKER + ' waiting-worker' }),
  step('approved', { leadId: 'lead-6', text: MARKER + ' approved' }),
]

const mixedSessions = [
  session({ id: 'lead-1', status: 'complete' }),
  session({
    id: 'lead-2',
    status: 'stopped',
    team: { leadId: 'lead-2', index: 0, role: 'Lead', brief: 'Coordinate' },
  }),
  session({
    id: 'lead-3',
    status: 'waiting',
    team: { leadId: 'lead-3', index: 0, role: 'Lead', brief: 'Coordinate' },
  }),
  session({
    id: 'lead-4',
    status: 'complete',
    team: { leadId: 'lead-4', index: 0, role: 'Lead', brief: 'Coordinate' },
  }),
  session({
    id: 'lead-5',
    status: 'running',
    team: { leadId: 'lead-5', index: 0, role: 'Lead', brief: 'Coordinate' },
  }),
  worker('worker-5', 'lead-5', { status: 'waiting' }),
  session({
    id: 'lead-6',
    status: 'complete',
    team: { leadId: 'lead-6', index: 0, role: 'Lead', brief: 'Coordinate' },
  }),
]

const quietSteps = [
  step('pending', { leadId: 'lead-1', text: MARKER + ' quiet-pending' }),
  step('running', { leadId: 'lead-2', text: MARKER + ' quiet-running' }),
  step('integrated', { leadId: 'lead-3', text: MARKER + ' quiet-integrated' }),
]

const quietSessions = [
  session({ id: 'lead-1', status: 'complete' }),
  session({
    id: 'lead-2',
    status: 'running',
    team: { leadId: 'lead-2', index: 0, role: 'Lead', brief: 'Coordinate' },
  }),
  session({
    id: 'lead-3',
    status: 'complete',
    team: { leadId: 'lead-3', index: 0, role: 'Lead', brief: 'Coordinate' },
  }),
]

describe('RoadmapProgress attention filter', () => {
  it('lists every step by default and keeps full-roadmap totals', () => {
    const html = markup(roadmap(mixedSteps), mixedSessions)
    expect(indexes(html)).toEqual([1, 2, 3, 4, 5, 6])
    expect(texts(html)).toEqual(mixedSteps.map((item) => item.text))
    expect(html).toContain('1 of 6 integrated')
    expect(html).toContain('3 active')
    expect(html).toContain('aria-label="1 of 6 steps integrated"')
    expect(html).toContain('max="6"')
    expect(html).toContain('value="1"')
    expect(html).toContain('aria-pressed="false"')
    expect(html).toContain('Needs attention')
    expect(html).toContain('All steps')
    expect(html).not.toContain('No steps need attention.')
    expect(html).toContain(MARKER)
  })

  it('filters to blocked and waiting steps while keeping original numbers and details', () => {
    const html = markup(roadmap(mixedSteps), mixedSessions, true)
    expect(indexes(html)).toEqual([2, 3, 5])
    expect(texts(html)).toEqual([
      MARKER + ' blocked',
      MARKER + ' waiting-lead',
      MARKER + ' waiting-worker',
    ])
    expect(html).not.toContain(MARKER + ' pending')
    expect(html).not.toContain(MARKER + ' integrated')
    expect(html).not.toContain(MARKER + ' approved')
    expect(html).toContain('aria-label="Open step 2"')
    expect(html).toContain('aria-label="Open step 3"')
    expect(html).toContain('aria-label="Open step 5"')
    expect(html).not.toContain('aria-label="Open step 1"')
    expect(html).toContain('aria-label="Step 2 team"')
    expect(html).toContain('aria-label="Step 3 team"')
    expect(html).toContain('aria-label="Step 5 team"')
    expect(html).toContain('Handoff for step 2')
    expect(html).toContain(MARKER + ' handoff')
    expect(html).toContain('blocked.ts')
    expect(html).toContain('aria-pressed="true"')
    expect(html).not.toContain('No steps need attention.')
  })

  it('keeps header totals unchanged while the list is filtered', () => {
    const map = roadmap(mixedSteps)
    const full = header(markup(map, mixedSessions, false))
    const filtered = header(markup(map, mixedSessions, true))
    expect(filtered.live).toBe(full.live)
    expect(filtered.meter).toBe(full.meter)
    expect(full.live).toContain('1 of 6 integrated')
    expect(full.live).toContain('3 active')
    expect(full.meter).toContain('max="6"')
    expect(full.meter).toContain('value="1"')
  })

  it('shows the empty state when no steps need attention', () => {
    const html = markup(roadmap(quietSteps), quietSessions, true)
    expect(html).toContain('No steps need attention.')
    expect(html).toContain('class="roadmap-progress-empty"')
    expect(html).not.toContain('class="roadmap-progress-steps"')
    expect(indexes(html)).toEqual([])
    expect(html).toContain('1 of 3 integrated')
    expect(html).toContain('1 active')
    expect(html).toContain('aria-pressed="true"')
  })

  it('restores the full list when the filter is off', () => {
    const map = roadmap(mixedSteps)
    const filtered = markup(map, mixedSessions, true)
    const restored = markup(map, mixedSessions, false)
    expect(indexes(filtered)).toEqual([2, 3, 5])
    expect(indexes(restored)).toEqual([1, 2, 3, 4, 5, 6])
    expect(texts(restored)).toEqual(mixedSteps.map((item) => item.text))
    expect(restored).toContain('aria-pressed="false"')
    expect(restored).not.toContain('No steps need attention.')
    expect(header(restored).live).toBe(header(filtered).live)
  })

  it('wires the attention helpers and toolbar without changing Mission Control props', () => {
    const src = readFileSync(join(root, 'apps/web/src/RoadmapProgress.tsx'), 'utf8')
    expect(src).toContain("from './roadmapAttention'")
    expect(src).toContain('filterNeedsAttention')
    expect(src).toContain("from './RoadmapAttentionToolbar'")
    expect(src).toContain('RoadmapAttentionToolbar')
    expect(src).toContain('useState(false)')
    expect(src).toContain('setNeedsAttention(false)')
    expect(src).toContain('No steps need attention.')
    const mission = readFileSync(join(root, 'apps/web/src/MissionControl.tsx'), 'utf8')
    expect(mission).toContain('<RoadmapProgress streams={streams} map={map} sessions={related} onOpen={onOpen} />')
  })
})

describe('roadmap progress empty-state styles', () => {
  it('keeps the empty state inside the progress card without overflow', () => {
    const css = readFileSync(join(root, 'apps/web/src/roadmapProgress.css'), 'utf8')
    expect(css).toContain('.roadmap-progress-empty')
    expect(css).toContain('min-width: 0')
    expect(css).toContain('max-width: 100%')
    expect(css).toContain('overflow-wrap: anywhere')
    expect(css).toContain('--panel')
    expect(css).toContain('--muted')
    expect(css).toContain('--line')
    expect(css).toContain('--type-caption')
    expect(css).toContain('.roadmap-progress-step {')
    expect(css).toContain('.roadmap-progress-meter')
  })
})
