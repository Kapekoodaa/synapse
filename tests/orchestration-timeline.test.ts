import {describe, expect, it} from 'vitest'
import type {PhaseClock, Session, Status, TeamPhase} from '../packages/shared/src/model'
import {elapsedTime} from '../apps/web/src/timeline'
import {wallTimeline, type WallPhaseView, type WallTimelineView} from '../apps/web/src/wallTimeline'

const IDS = ['planning', 'building', 'reviewing', 'repairing', 'completed'] as const

function session(partial: Partial<Session> = {}): Session {
  return {
    id: 'lead', projectId: 'project', title: 'Lead', provider: 'codex', model: 'model',
    externalId: 'ext', status: 'running', context: [], updated: 1000, writable: false, location: '/',
    team: {leadId: 'lead', index: 0, role: 'Lead', brief: 'Coordinate', workflow: 'milestone'},
    ...partial,
  }
}

function worker(id: string, role: string, index: number, partial: Partial<Session> = {}): Session {
  return session({
    id, title: role, writable: role === 'Builder' || role === 'Test Builder',
    team: {leadId: 'lead', index, role, brief: role, workflow: 'milestone'},
    ...partial,
  })
}

function checkpoint(step: TeamPhase, extra: Partial<NonNullable<Session['team']>['checkpoint']> = {}) {
  return {step, autoRepair: false, references: [], goalHash: 'goal', ...extra}
}

function leadAt(phase: TeamPhase | undefined, partial: Partial<Session> = {}, team: Partial<NonNullable<Session['team']>> = {}): Session {
  return session({
    status: partial.status ?? 'running',
    ...partial,
    team: {
      leadId: 'lead', index: 0, role: 'Lead', brief: 'Coordinate', workflow: 'milestone',
      ...(phase ? {phase} : {}),
      checkpoint: checkpoint(phase ?? team.checkpoint?.step ?? 'planning'),
      ...team,
    },
  })
}

function finishedLead(team: Partial<NonNullable<Session['team']>> = {}): Session {
  return session({
    status: 'complete',
    updated: 95000,
    team: {
      leadId: 'lead', index: 0, role: 'Lead', brief: 'Coordinate', workflow: 'milestone',
      verdict: 'approved', reviewRevision: 'a'.repeat(64),
      ...team,
    },
  })
}

function roster(partial: {builder?: Partial<Session>; verifier?: Partial<Session>; reviewer?: Partial<Session>} = {}) {
  return [
    worker('builder', 'Builder', 1, partial.builder),
    worker('verifier', 'Verifier', 2, partial.verifier),
    worker('reviewer', 'Reviewer', 3, partial.reviewer),
  ]
}

function clocks(partial: Partial<Record<TeamPhase, PhaseClock>>): Partial<Record<TeamPhase, PhaseClock>> {
  return partial
}

function read(lead: Session, members: readonly Session[] = [], now = 5000): WallTimelineView {
  const view = wallTimeline(lead, members, now)
  expect(view).toBeDefined()
  expect(view!.phases.map(phase => phase.id)).toEqual([...IDS])
  for (const item of view!.phases) {
    expect(item.label).toEqual(expect.any(String))
    expect(['completed', 'pending', 'failed']).toContain(item.status)
    expect(typeof item.current).toBe('boolean')
    if (item.elapsed !== undefined) expect(item.elapsed).toMatch(/^\d+:\d{2}(?::\d{2})?$/)
  }
  if (view!.current) {
    expect(view!.phases.filter(item => item.current)).toHaveLength(1)
    expect(view!.phases.find(item => item.id === view!.current)?.current).toBe(true)
  } else {
    expect(view!.phases.some(item => item.current)).toBe(false)
  }
  expect(typeof view!.finished).toBe('boolean')
  expect(typeof view!.failed).toBe('boolean')
  expect(typeof view!.paused).toBe('boolean')
  expect(typeof view!.repairs).toBe('number')
  expect(typeof view!.clarifying).toBe('boolean')
  expect(typeof view!.retries).toBe('number')
  expect(Array.isArray(view!.notes)).toBe(true)
  return view!
}

function phase(view: WallTimelineView, id: WallPhaseView['id']): WallPhaseView {
  const found = view.phases.find(item => item.id === id)
  expect(found, id).toBeTruthy()
  return found!
}

function statuses(view: WallTimelineView) {
  return Object.fromEntries(view.phases.map(item => [item.id, item.status]))
}

describe('wallTimeline contract', () => {
  it('returns the contract shape for a milestone and undefined otherwise', () => {
    const view = read(leadAt('planning'), roster(), 4000)
    expect(view.phases.map(item => item.label)).toEqual(['Planning', 'Building', 'Reviewing', 'Repairing', 'Completed'])
    expect(view.current).toBe('planning')
    expect(view.finished).toBe(false)
    expect(wallTimeline(session({
      status: 'complete',
      team: {leadId: 'lead', index: 0, role: 'Lead', brief: 'Coordinate'},
    }), roster(), 8000)).toBeUndefined()
  })

  it('maps preparing, planning, workers, reviewing, repairing and synthesizing', () => {
    for (const step of ['preparing', 'planning'] as const) {
      const view = read(leadAt(step), roster(), 5000)
      expect(view.current).toBe('planning')
      expect(statuses(view)).toEqual({
        planning: 'pending', building: 'pending', reviewing: 'pending', repairing: 'pending', completed: 'pending',
      })
      expect(phase(view, 'planning').label).toBe('Planning')
    }

    expect(read(leadAt('workers'), roster({builder: {status: 'running'}, verifier: {status: 'running'}}), 16000).current).toBe('building')
    expect(statuses(read(leadAt('workers'), roster(), 16000))).toEqual({
      planning: 'completed', building: 'pending', reviewing: 'pending', repairing: 'pending', completed: 'pending',
    })

    const reviewing = read(leadAt('reviewing'), roster({
      builder: {status: 'complete'}, verifier: {status: 'complete'}, reviewer: {status: 'running'},
    }), 45000)
    expect(reviewing.current).toBe('reviewing')
    expect(statuses(reviewing)).toEqual({
      planning: 'completed', building: 'completed', reviewing: 'pending', repairing: 'pending', completed: 'pending',
    })

    const repairing = read(leadAt('repairing', {}, {repairs: 1, verdict: 'changes'}), roster({
      builder: {status: 'running'}, verifier: {status: 'complete'}, reviewer: {status: 'complete'},
    }), 76000)
    expect(repairing.current).toBe('repairing')
    expect(repairing.repairs).toBe(1)
    expect(statuses(repairing)).toEqual({
      planning: 'completed', building: 'completed', reviewing: 'completed', repairing: 'pending', completed: 'pending',
    })
  })

  it('shows Finalizing during synthesis and Completed as current only after finish', () => {
    const synthesizing = read(leadAt('synthesizing', {status: 'running'}, {
      verdict: 'approved', reviewRevision: 'b'.repeat(64),
    }), roster({
      builder: {status: 'complete'}, verifier: {status: 'complete'}, reviewer: {status: 'complete'},
    }), 92000)
    expect(synthesizing.finished).toBe(false)
    expect(synthesizing.current).toBe('completed')
    expect(phase(synthesizing, 'completed').label).toBe('Finalizing')
    expect(phase(synthesizing, 'completed').current).toBe(true)
    expect(phase(synthesizing, 'completed').status).toBe('pending')
    expect(synthesizing.phases.map(item => item.label)).not.toContain('Completed')

    const finished = read(finishedLead(), roster({
      builder: {status: 'complete'}, verifier: {status: 'complete'}, reviewer: {status: 'complete'},
    }), 200000)
    expect(finished.finished).toBe(true)
    expect(finished.current).toBe('completed')
    expect(phase(finished, 'completed').label).toBe('Completed')
    expect(phase(finished, 'completed').status).toBe('completed')
    expect(phase(finished, 'completed').current).toBe(true)
  })

  it('keeps Reviewing current again after a repair returns for re-review', () => {
    const view = read(leadAt('reviewing', {}, {repairs: 1}), roster({
      builder: {status: 'complete'}, verifier: {status: 'complete'}, reviewer: {status: 'running'},
    }), 86000)
    expect(view.current).toBe('reviewing')
    expect(view.repairs).toBe(1)
    expect(statuses(view)).toEqual({
      planning: 'completed', building: 'completed', reviewing: 'pending', repairing: 'completed', completed: 'pending',
    })
  })
})

describe('wallTimeline honesty', () => {
  it('does not mark a skipped review or an unused repair as success', () => {
    const skipped = finishedLead({verdict: 'unverified', reviewRevision: undefined})
    delete skipped.team!.reviewRevision
    const skippedView = read(skipped, roster({
      builder: {status: 'complete'}, verifier: {status: 'complete'}, reviewer: {status: 'stopped'},
    }), 30000)
    expect(skippedView.finished).toBe(true)
    expect(phase(skippedView, 'planning').status).toBe('completed')
    expect(phase(skippedView, 'building').status).toBe('completed')
    expect(phase(skippedView, 'reviewing').status).not.toBe('completed')
    expect(phase(skippedView, 'repairing').status).toBe('pending')
    expect(phase(skippedView, 'completed').status).toBe('completed')
    expect(skippedView.repairs).toBe(0)
    expect(skippedView.verdict).toBe('unverified')

    const unused = read(finishedLead({repairs: 0}), roster({
      builder: {status: 'complete'}, verifier: {status: 'complete'}, reviewer: {status: 'complete'},
    }), 200000)
    expect(phase(unused, 'reviewing').status).toBe('completed')
    expect(phase(unused, 'repairing').status).toBe('pending')
    expect(unused.repairs).toBe(0)

    const repaired = read(finishedLead({repairs: 1, verdict: 'approved'}), roster({
      builder: {status: 'complete'}, verifier: {status: 'complete'}, reviewer: {status: 'complete'},
    }), 200000)
    expect(phase(repaired, 'repairing').status).toBe('completed')
    expect(repaired.repairs).toBe(1)
  })

  it('does not treat worker success, a verdict, or a remaining checkpoint as finished', () => {
    const reviewing = read(leadAt('reviewing'), roster({
      builder: {status: 'complete'}, verifier: {status: 'complete'}, reviewer: {status: 'running'},
    }), 45000)
    expect(reviewing.finished).toBe(false)
    expect(phase(reviewing, 'completed').current).toBe(false)

    const checkpointRemains = finishedLead({checkpoint: checkpoint('reviewing'), verdict: 'approved'})
    const pausedComplete = read(checkpointRemains, roster({
      builder: {status: 'complete'}, verifier: {status: 'complete'}, reviewer: {status: 'complete'},
    }), 80000)
    expect(pausedComplete.finished).toBe(false)
    expect(phase(pausedComplete, 'completed').status).not.toBe('completed')
    expect(pausedComplete.current).toBe('reviewing')
  })

  it('surfaces retries and reviewer clarification without treating them as completion', () => {
    const view = read(leadAt('reviewing', {}, {checkpoint: checkpoint('reviewing', {retryLimit: 2})}), roster({
      builder: {status: 'complete', team: {leadId: 'lead', index: 1, role: 'Builder', brief: 'Builder', workflow: 'milestone', retries: 2}},
      verifier: {status: 'complete', team: {leadId: 'lead', index: 2, role: 'Verifier', brief: 'Verifier', workflow: 'milestone', retries: 1}},
      reviewer: {status: 'running', team: {leadId: 'lead', index: 3, role: 'Reviewer', brief: 'Reviewer', workflow: 'milestone', clarifying: true}},
    }), 43000)
    expect(view.current).toBe('reviewing')
    expect(view.finished).toBe(false)
    expect(view.clarifying).toBe(true)
    expect(view.retries).toBe(3)
    expect(view.retryLimit).toBe(2)
    expect(phase(view, 'completed').status).toBe('pending')
  })
})

describe('wallTimeline pause, failure and resume', () => {
  it('marks the active phase failed from the saved checkpoint after an error', () => {
    const planning = read(leadAt(undefined, {status: 'error', updated: 6000}, {checkpoint: checkpoint('planning')}), [], 9000)
    expect(planning.failed).toBe(true)
    expect(planning.paused).toBe(false)
    expect(phase(planning, 'planning').status).toBe('failed')
    expect(planning.current).toBe('planning')

    const building = read(leadAt(undefined, {status: 'error', updated: 15000}, {checkpoint: checkpoint('workers')}), roster({
      builder: {status: 'error'}, verifier: {status: 'complete'}, reviewer: {status: 'running'},
    }), 20000)
    expect(phase(building, 'building').status).toBe('failed')
    expect(phase(building, 'completed').status).toBe('pending')

    const reviewing = read(leadAt(undefined, {status: 'error'}, {checkpoint: checkpoint('reviewing')}), roster({
      builder: {status: 'complete'}, verifier: {status: 'complete'}, reviewer: {status: 'error'},
    }), 50000)
    expect(phase(reviewing, 'reviewing').status).toBe('failed')

    const repairing = read(leadAt(undefined, {status: 'error'}, {
      checkpoint: checkpoint('repairing', {repairLimit: 1}), repairs: 1, verdict: 'changes',
    }), roster({
      builder: {status: 'error'}, verifier: {status: 'complete'}, reviewer: {status: 'complete'},
    }), 80000)
    expect(phase(repairing, 'repairing').status).toBe('failed')
    expect(repairing.repairs).toBe(1)
    expect(repairing.repairLimit).toBe(1)
  })

  it('does not treat stopped or disconnected pauses as failures', () => {
    for (const status of ['stopped', 'disconnected'] as Status[]) {
      const view = read(leadAt(undefined, {status, updated: 16000}, {checkpoint: checkpoint('workers')}), roster({
        builder: {status}, verifier: {status: 'complete'}, reviewer: {status: 'running'},
      }), 20000)
      expect(view.paused).toBe(true)
      expect(view.failed).toBe(false)
      expect(view.current).toBe('building')
      expect(phase(view, 'building').status).toBe('pending')
      expect(view.phases.some(item => item.status === 'failed')).toBe(false)
      expect(phase(view, 'completed').current).toBe(false)
    }
  })

  it('restores the same phase map from a saved checkpoint after stop and resume', () => {
    const paused = leadAt(undefined, {status: 'stopped', updated: 46000}, {
      checkpoint: checkpoint('repairing'), repairs: 1, verdict: 'changes',
    })
    expect(paused.team?.phase).toBeUndefined()
    const before = read(paused, roster({
      builder: {status: 'stopped'}, verifier: {status: 'complete'}, reviewer: {status: 'complete'},
    }), 50000)
    expect(before.current).toBe('repairing')
    expect(before.paused).toBe(true)
    expect(before.repairs).toBe(1)

    const after = read(leadAt('repairing', {status: 'running', updated: 52000}, {
      repairs: 1, verdict: 'changes', checkpoint: checkpoint('repairing'),
    }), roster({
      builder: {status: 'running'}, verifier: {status: 'complete'}, reviewer: {status: 'complete'},
    }), 53000)
    expect(statuses(after)).toEqual(statuses(before))
    expect(after.current).toBe('repairing')
    expect(after.paused).toBe(false)
    expect(after.repairs).toBe(1)
    expect(phase(after, 'completed').current).toBe(false)
  })
})

describe('wallTimeline elapsed and immutability', () => {
  it('reads elapsed time from structured phaseTimes and prefers the checkpoint clocks', () => {
    const liveTimes = clocks({
      preparing: {elapsed: 2000},
      planning: {elapsed: 6000},
      workers: {elapsed: 1000, started: 10000},
    })
    const live = read(leadAt('workers', {}, {checkpoint: checkpoint('workers', {phaseTimes: liveTimes})}), roster({
      builder: {status: 'running'}, verifier: {status: 'running'},
    }), 16000)
    expect(phase(live, 'planning').elapsed).toBe(elapsedTime(0, 8000))
    expect(phase(live, 'building').elapsed).toBe(elapsedTime(0, 7000))
    expect(phase(live, 'reviewing').elapsed).toBeUndefined()
    expect(phase(live, 'completed').elapsed).toBeUndefined()

    const later = read(leadAt('workers', {}, {checkpoint: checkpoint('workers', {phaseTimes: liveTimes})}), roster({
      builder: {status: 'running'}, verifier: {status: 'running'},
    }), 22000)
    expect(phase(later, 'planning').elapsed).toBe(phase(live, 'planning').elapsed)
    expect(phase(later, 'building').elapsed).toBe(elapsedTime(0, 13000))

    const preferred = read(leadAt('workers', {}, {
      phaseTimes: clocks({workers: {elapsed: 99000}}),
      checkpoint: checkpoint('workers', {phaseTimes: liveTimes}),
    }), roster(), 16000)
    expect(phase(preferred, 'building').elapsed).toBe(elapsedTime(0, 7000))
  })

  it('freezes finished elapsed time from copied phaseTimes and omits missing clocks', () => {
    const finished = finishedLead({
      phaseTimes: clocks({
        preparing: {elapsed: 2000},
        planning: {elapsed: 6000},
        workers: {elapsed: 8000},
        reviewing: {elapsed: 10000},
        synthesizing: {elapsed: 5000},
      }),
    })
    const frozen = read(finished, roster({
      builder: {status: 'complete'}, verifier: {status: 'complete'}, reviewer: {status: 'complete'},
    }), 200000)
    expect(phase(frozen, 'planning').elapsed).toBe(elapsedTime(0, 8000))
    expect(phase(frozen, 'building').elapsed).toBe(elapsedTime(0, 8000))
    expect(phase(frozen, 'reviewing').elapsed).toBe(elapsedTime(0, 10000))
    expect(phase(frozen, 'repairing').elapsed).toBeUndefined()
    expect(phase(frozen, 'completed').elapsed).toBe(elapsedTime(0, 5000))
    expect(read(finished, roster(), 400000).phases.map(item => item.elapsed)).toEqual(frozen.phases.map(item => item.elapsed))

    const missing = read(leadAt('reviewing'), roster({
      builder: {status: 'complete'}, verifier: {status: 'complete'}, reviewer: {status: 'running'},
    }), 50000)
    expect(missing.phases.every(item => item.elapsed === undefined)).toBe(true)

    const dropped = read(leadAt(undefined, {status: 'stopped'}, {
      checkpoint: checkpoint('workers', {phaseTimes: clocks({workers: {started: 10000}})}),
    }), roster({builder: {status: 'stopped'}}), 90000)
    expect(phase(dropped, 'building').elapsed).toBeUndefined()
  })

  it('does not mutate the lead or members and returns the same snapshot after reload', () => {
    const lead = leadAt('repairing', {}, {
      repairs: 1, clarifying: true,
      checkpoint: checkpoint('repairing', {phaseTimes: clocks({repairing: {elapsed: 2000, started: 70000}})}),
    })
    const members = roster({
      builder: {status: 'running', team: {leadId: 'lead', index: 1, role: 'Builder', brief: 'Builder', workflow: 'milestone', repairs: 1, retries: 1}},
      verifier: {status: 'complete'},
      reviewer: {status: 'complete', team: {leadId: 'lead', index: 3, role: 'Reviewer', brief: 'Reviewer', workflow: 'milestone', clarifying: true}},
    })
    const snapshot = structuredClone({lead, members})
    const first = read(lead, members, 76000)
    expect({lead, members}).toEqual(snapshot)
    expect(read(structuredClone(lead), structuredClone(members), 76000)).toEqual(first)
    expect(first.clarifying).toBe(true)
    expect(first.retries).toBe(1)
  })
})
