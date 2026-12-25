import { describe, expect, it } from 'vitest'
import type { Session, Status } from '../packages/shared/src/model'
import type { Roadmap } from '../packages/shared/src/roadmap'
import {
  filterNeedsAttention,
  stepNeedsAttention,
  type AttentionFilter,
  type AttentionStep,
} from '../apps/web/src/roadmapAttention'

const MARKER = 'NEUTRAL_MARKER_ROADMAP_ATTENTION'
const PROJECT = 'project-attention'
const OTHER_PROJECT = 'project-other'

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

function freezeStep(value: Step): Step {
  Object.freeze(value.after)
  if (value.previous) Object.freeze(value.previous)
  if (value.files) Object.freeze(value.files)
  Object.freeze(value)
  return value
}

function freezeSession(value: Session): Session {
  Object.freeze(value.context)
  if (value.team) Object.freeze(value.team)
  Object.freeze(value)
  return value
}

function snapshot<T>(value: T): T {
  return structuredClone(value)
}

function numbers(result: AttentionFilter): number[] {
  return result.steps.map((entry: AttentionStep) => entry.number)
}

describe('stepNeedsAttention', () => {
  it('matches a blocked step with an empty session list', () => {
    expect(stepNeedsAttention(step('blocked'), [], PROJECT)).toBe(true)
    expect(stepNeedsAttention(step('blocked', { leadId: 'lead-1' }), [], PROJECT)).toBe(true)
  })

  it('matches a running step when its lead is waiting', () => {
    const running = step('running', { leadId: 'lead-1' })
    const waitingLead = session({ id: 'lead-1', status: 'waiting' })
    expect(stepNeedsAttention(running, [waitingLead], PROJECT)).toBe(true)
  })

  it('matches a running step when a worker on its team is waiting', () => {
    const running = step('running', { leadId: 'lead-1' })
    const lead = session({ id: 'lead-1', status: 'running' })
    const waitingWorker = worker('worker-1', 'lead-1', { status: 'waiting' })
    expect(stepNeedsAttention(running, [lead, waitingWorker], PROJECT)).toBe(true)
  })

  it('matches when a previous-lead session is waiting', () => {
    const running = step('running', { leadId: 'lead-2', previous: ['lead-1'] })
    const currentLead = session({
      id: 'lead-2',
      status: 'running',
      team: { leadId: 'lead-2', index: 0, role: 'Lead', brief: 'Coordinate' },
    })
    const previousLead = session({ id: 'lead-1', status: 'waiting' })
    const previousWorker = worker('worker-old', 'lead-1', { status: 'waiting' })
    expect(stepNeedsAttention(running, [currentLead, previousLead], PROJECT)).toBe(true)
    expect(stepNeedsAttention(running, [currentLead, previousWorker], PROJECT)).toBe(true)
  })

  it('keeps pending, running, approved, and integrated steps out when no agent is waiting', () => {
    const idle: Status[] = ['running', 'complete', 'error', 'stopped', 'disconnected', 'linked']
    for (const state of ['pending', 'running', 'approved', 'integrated'] as const) {
      const current = step(state, { leadId: 'lead-1', previous: ['lead-0'] })
      expect(stepNeedsAttention(current, [], PROJECT)).toBe(false)
      for (const status of idle) {
        const sessions = [
          session({ id: 'lead-1', status }),
          worker('worker-1', 'lead-1', { status }),
          session({
            id: 'lead-0',
            status,
            team: { leadId: 'lead-0', index: 0, role: 'Lead', brief: 'Coordinate' },
          }),
        ]
        expect(stepNeedsAttention(current, sessions, PROJECT)).toBe(false)
      }
    }
  })

  it('ignores a waiting session from another project', () => {
    const running = step('running', { leadId: 'lead-1' })
    const foreignLead = session({ id: 'lead-1', projectId: OTHER_PROJECT, status: 'waiting' })
    const foreignWorker = worker('worker-1', 'lead-1', { projectId: OTHER_PROJECT, status: 'waiting' })
    expect(stepNeedsAttention(running, [foreignLead, foreignWorker], PROJECT)).toBe(false)
  })

  it('ignores a waiting session that belongs to another step', () => {
    const running = step('running', { leadId: 'lead-1' })
    const otherLead = session({
      id: 'lead-2',
      status: 'waiting',
      team: { leadId: 'lead-2', index: 0, role: 'Lead', brief: 'Coordinate' },
    })
    const otherWorker = worker('worker-2', 'lead-2', { status: 'waiting' })
    expect(stepNeedsAttention(running, [otherLead, otherWorker], PROJECT)).toBe(false)
  })

  it('matches a waiting lead by session id even when the session has no team', () => {
    const running = step('running', { leadId: 'lead-1' })
    const waitingLead = session({ id: 'lead-1', status: 'waiting', team: undefined })
    expect(stepNeedsAttention(running, [waitingLead], PROJECT)).toBe(true)
  })

  it('matches pending, approved, and integrated steps when a matching agent is waiting', () => {
    const waitingLead = session({ id: 'lead-1', status: 'waiting' })
    for (const state of ['pending', 'approved', 'integrated'] as const) {
      expect(stepNeedsAttention(step(state, { leadId: 'lead-1' }), [waitingLead], PROJECT)).toBe(true)
    }
  })
})

describe('filterNeedsAttention', () => {
  it('returns an empty list and a zero count for empty input', () => {
    expect(filterNeedsAttention([], [], PROJECT)).toEqual({ steps: [], count: 0 })
    expect(filterNeedsAttention([], [session({ status: 'waiting' })], PROJECT)).toEqual({
      steps: [],
      count: 0,
    })
  })

  it('keeps original one-based numbers after filtering', () => {
    const steps = [
      step('pending', { leadId: 'lead-1' }),
      step('blocked', { leadId: 'lead-2' }),
      step('running', { leadId: 'lead-3' }),
      step('approved', { leadId: 'lead-4' }),
      step('running', { leadId: 'lead-5' }),
      step('integrated', { leadId: 'lead-6' }),
    ]
    const sessions = [
      session({
        id: 'lead-5',
        status: 'waiting',
        team: { leadId: 'lead-5', index: 0, role: 'Lead', brief: 'Coordinate' },
      }),
      session({
        id: 'lead-3',
        status: 'running',
        team: { leadId: 'lead-3', index: 0, role: 'Lead', brief: 'Coordinate' },
      }),
    ]
    const result = filterNeedsAttention(steps, sessions, PROJECT)
    expect(numbers(result)).toEqual([2, 5])
    expect(result.count).toBe(2)
    expect(result.count).toBe(result.steps.length)
    expect(result.steps[0]).toEqual({ number: 2, step: steps[1] })
    expect(result.steps[1]).toEqual({ number: 5, step: steps[4] })
  })

  it('includes a blocked step with an empty session list', () => {
    const steps = [step('running'), step('blocked'), step('approved')]
    const result = filterNeedsAttention(steps, [], PROJECT)
    expect(result).toEqual({
      steps: [{ number: 2, step: steps[1] }],
      count: 1,
    })
  })

  it('includes a running step when its lead or a worker is waiting', () => {
    const leadStep = step('running', { leadId: 'lead-1' })
    const workerStep = step('running', { leadId: 'lead-2' })
    const quiet = step('running', { leadId: 'lead-3' })
    const sessions = [
      session({ id: 'lead-1', status: 'waiting' }),
      session({
        id: 'lead-2',
        status: 'running',
        team: { leadId: 'lead-2', index: 0, role: 'Lead', brief: 'Coordinate' },
      }),
      worker('worker-2', 'lead-2', { status: 'waiting' }),
      session({
        id: 'lead-3',
        status: 'running',
        team: { leadId: 'lead-3', index: 0, role: 'Lead', brief: 'Coordinate' },
      }),
    ]
    const result = filterNeedsAttention([leadStep, workerStep, quiet], sessions, PROJECT)
    expect(numbers(result)).toEqual([1, 2])
    expect(result.count).toBe(2)
  })

  it('includes a step when a previous-lead agent is waiting', () => {
    const current = step('running', { leadId: 'lead-2', previous: ['lead-1'] })
    const other = step('running', { leadId: 'lead-3' })
    const sessions = [
      session({
        id: 'lead-2',
        status: 'complete',
        team: { leadId: 'lead-2', index: 0, role: 'Lead', brief: 'Coordinate' },
      }),
      worker('worker-old', 'lead-1', { status: 'waiting' }),
      session({
        id: 'lead-3',
        status: 'running',
        team: { leadId: 'lead-3', index: 0, role: 'Lead', brief: 'Coordinate' },
      }),
    ]
    const result = filterNeedsAttention([current, other], sessions, PROJECT)
    expect(result.steps).toEqual([{ number: 1, step: current }])
    expect(result.count).toBe(1)
  })

  it('leaves pending, running, approved, and integrated steps out when no agent is waiting', () => {
    const steps = [
      step('pending', { leadId: 'lead-1' }),
      step('running', { leadId: 'lead-2' }),
      step('approved', { leadId: 'lead-3' }),
      step('integrated', { leadId: 'lead-4' }),
    ]
    const sessions = [
      session({ id: 'lead-1', status: 'complete' }),
      session({
        id: 'lead-2',
        status: 'running',
        team: { leadId: 'lead-2', index: 0, role: 'Lead', brief: 'Coordinate' },
      }),
      worker('worker-2', 'lead-2', { status: 'running' }),
      session({
        id: 'lead-3',
        status: 'complete',
        team: { leadId: 'lead-3', index: 0, role: 'Lead', brief: 'Coordinate' },
      }),
      session({
        id: 'lead-4',
        status: 'complete',
        team: { leadId: 'lead-4', index: 0, role: 'Lead', brief: 'Coordinate' },
      }),
    ]
    expect(filterNeedsAttention(steps, sessions, PROJECT)).toEqual({ steps: [], count: 0 })
  })

  it('does not pull in a step because of a waiting session from another project', () => {
    const steps = [step('running', { leadId: 'lead-1' }), step('blocked')]
    const sessions = [
      session({ id: 'lead-1', projectId: OTHER_PROJECT, status: 'waiting' }),
      worker('worker-1', 'lead-1', { projectId: OTHER_PROJECT, status: 'waiting' }),
    ]
    const result = filterNeedsAttention(steps, sessions, PROJECT)
    expect(numbers(result)).toEqual([2])
    expect(result.count).toBe(1)
  })

  it('does not pull in an unrelated step because another step has a waiting agent', () => {
    const quiet = step('running', { leadId: 'lead-1' })
    const waiting = step('running', { leadId: 'lead-2' })
    const sessions = [
      session({ id: 'lead-1', status: 'running' }),
      session({
        id: 'lead-2',
        status: 'waiting',
        team: { leadId: 'lead-2', index: 0, role: 'Lead', brief: 'Coordinate' },
      }),
    ]
    const result = filterNeedsAttention([quiet, waiting], sessions, PROJECT)
    expect(result.steps).toEqual([{ number: 2, step: waiting }])
    expect(result.count).toBe(1)
  })

  it('leaves the input steps and sessions unchanged', () => {
    const steps = Object.freeze([
      freezeStep(step('pending', { leadId: 'lead-1', after: [1], previous: ['lead-0'], files: ['a.ts'] })),
      freezeStep(step('blocked', { leadId: 'lead-2' })),
      freezeStep(step('running', { leadId: 'lead-3' })),
    ])
    const sessions = Object.freeze([
      freezeSession(session({ id: 'lead-1', status: 'complete' })),
      freezeSession(
        session({
          id: 'lead-3',
          status: 'waiting',
          team: { leadId: 'lead-3', index: 0, role: 'Lead', brief: 'Coordinate' },
        }),
      ),
      freezeSession(worker('worker-3', 'lead-3', { status: 'running' })),
    ])
    const beforeSteps = snapshot(steps)
    const beforeSessions = snapshot(sessions)

    expect(stepNeedsAttention(steps[1], sessions, PROJECT)).toBe(true)
    expect(stepNeedsAttention(steps[2], sessions, PROJECT)).toBe(true)
    const result = filterNeedsAttention(steps, sessions, PROJECT)

    expect(numbers(result)).toEqual([2, 3])
    expect(result.count).toBe(2)
    expect(steps).toEqual(beforeSteps)
    expect(sessions).toEqual(beforeSessions)
    expect(steps[0].text).toContain(MARKER)
  })
})
