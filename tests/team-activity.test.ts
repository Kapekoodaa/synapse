import {describe, expect, it} from 'vitest'
import type {Entry, Session, Status, WorkerDraft} from '../packages/shared/src/model'
import {quietAfterMs} from '../apps/web/src/agentTiming'
import {teamActivity} from '../apps/web/src/teamActivity'
import {elapsedTime} from '../apps/web/src/timeline'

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
    id, title: role, writable: role === 'Builder',
    team: {leadId: 'lead', index, role, brief: role, workflow: 'milestone'},
    ...partial,
  })
}

function entries(sessionId: string, ...rows: Array<[Entry['type'], number]>): Entry[] {
  return rows.map(([type, time], i) => ({id: i + 1, sessionId, type, text: type, time}))
}

function queued(...roles: string[]): WorkerDraft[] {
  return roles.map(role => ({role, brief: role + ' assignment'}))
}

describe('team activity', () => {
  it('counts lead and members into running, completed, waiting and failed buckets', () => {
    const lead = session({status: 'running'})
    const members = [
      worker('builder', 'Builder', 1, {status: 'complete'}),
      worker('verifier', 'Verifier', 2, {status: 'waiting'}),
      worker('reviewer', 'Reviewer', 3, {status: 'error'}),
    ]
    expect(teamActivity(lead, members, {}, 5000)).toMatchObject({
      running: 1, completed: 1, waiting: 1, failed: 1, quiet: 0, live: true,
    })
  })

  it('keeps failed, stopped and disconnected agents distinct', () => {
    const lead = session({status: 'stopped'})
    const members = [
      worker('builder', 'Builder', 1, {status: 'error'}),
      worker('verifier', 'Verifier', 2, {status: 'disconnected'}),
      worker('reviewer', 'Reviewer', 3, {status: 'complete'}),
    ]
    const summary = teamActivity(lead, members, {}, 8000)
    expect(summary).toMatchObject({running: 0, completed: 1, waiting: 0, failed: 1, stopped: 1, disconnected: 1, quiet: 0, live: false})
  })

  it('does not place linked agents in the running, completed, waiting or failed buckets', () => {
    const lead = session({status: 'linked'})
    const members = [worker('builder', 'Builder', 1, {status: 'linked'})]
    expect(teamActivity(lead, members, {}, 4000)).toMatchObject({
      running: 0, completed: 0, waiting: 0, failed: 0, quiet: 0, live: false,
    })
  })

  it('lets quiet overlap running and waiting without removing those agents from their buckets', () => {
    const lead = session({id: 'lead', status: 'running', updated: 1000})
    const builder = worker('builder', 'Builder', 1, {status: 'running', updated: 1000})
    const verifier = worker('verifier', 'Verifier', 2, {status: 'waiting', updated: 1000})
    const events = {
      lead: entries('lead', ['user', 1000], ['info', 2000]),
      builder: entries('builder', ['user', 1000], ['tool', 2000]),
      verifier: entries('verifier', ['user', 1000], ['approval', 5000]),
    }
    const before = teamActivity(lead, [builder, verifier], events, 2000 + quietAfterMs - 1)
    expect(before).toMatchObject({running: 2, waiting: 1, quiet: 0, live: true})
    const after = teamActivity(lead, [builder, verifier], events, 5000 + quietAfterMs)
    expect(after.running).toBe(2)
    expect(after.waiting).toBe(1)
    expect(after.quiet).toBe(3)
    expect(teamActivity(lead, [builder, verifier], events, 5000 + quietAfterMs, {
      [builder.id]: 6000,
    }).quiet).toBe(2)
    expect(after.completed).toBe(0)
    expect(after.failed).toBe(0)
  })

  it('does not mark finished agents quiet after the quiet threshold', () => {
    const lead = session({status: 'complete', updated: 8000})
    const builder = worker('builder', 'Builder', 1, {status: 'error', updated: 8000})
    const events = {
      lead: entries('lead', ['user', 1000], ['agent', 4000]),
      builder: entries('builder', ['user', 1000], ['error', 3000]),
    }
    expect(teamActivity(lead, [builder], events, 4000 + quietAfterMs * 4)).toMatchObject({
      running: 0, completed: 1, failed: 1, quiet: 0, live: false,
    })
  })

  it('formats live elapsed time from the earliest team start with the shared helper', () => {
    const lead = session({status: 'running', updated: 2000})
    const builder = worker('builder', 'Builder', 1, {status: 'running', updated: 5000})
    const events = {
      lead: entries('lead', ['user', 2000], ['info', 2500]),
      builder: entries('builder', ['user', 5000], ['tool', 8000]),
    }
    expect(teamActivity(lead, [builder], events, 64000).elapsed).toBe(elapsedTime(2000, 64000))
    expect(teamActivity(lead, [builder], events, 64000).elapsed).toBe('1:02')
    expect(teamActivity(lead, [builder], events, 3905000).elapsed).toBe('1:05:03')
    expect(teamActivity(lead, [builder], events, 1000).elapsed).toBe('0:00')
  })

  it('freezes elapsed time at the latest team finish and ignores later now values', () => {
    const lead = session({status: 'complete', updated: 10000})
    const builder = worker('builder', 'Builder', 1, {status: 'complete', updated: 12000})
    const events = {
      lead: entries('lead', ['user', 2000], ['agent', 10000]),
      builder: entries('builder', ['user', 4000], ['agent', 15000]),
    }
    const frozen = teamActivity(lead, [builder], events, 200000)
    expect(frozen.live).toBe(false)
    expect(frozen.elapsed).toBe(elapsedTime(2000, 15000))
    expect(teamActivity(lead, [builder], events, 400000).elapsed).toBe(frozen.elapsed)
    expect(teamActivity(lead, [builder], events, 0).elapsed).toBe(frozen.elapsed)
  })

  it('resumes a frozen timer from the original milestone start when the lead runs again', () => {
    const finishedLead = session({status: 'stopped', updated: 12000})
    const builder = worker('builder', 'Builder', 1, {status: 'complete', updated: 11000})
    const events = {
      lead: entries('lead', ['user', 2000], ['info', 12000]),
      builder: entries('builder', ['user', 4000], ['agent', 11000]),
    }
    const frozen = teamActivity(finishedLead, [builder], events, 20000)
    expect(frozen.live).toBe(false)
    expect(frozen.elapsed).toBe(elapsedTime(2000, 12000))
    const resumedLead = session({status: 'running', updated: 30000})
    const resumed = teamActivity(resumedLead, [builder], events, 65000)
    expect(resumed.live).toBe(true)
    expect(resumed.running).toBe(1)
    expect(resumed.completed).toBe(1)
    expect(resumed.failed).toBe(0)
    expect(resumed.elapsed).toBe(elapsedTime(2000, 65000))
    expect(resumed.elapsed).not.toBe(frozen.elapsed)
  })

  it('keeps live elapsed from the original earliest team start after a later user turn or repair', () => {
    const lead = session({status: 'running', updated: 40000})
    const builder = worker('builder', 'Builder', 1, {status: 'running', updated: 42000})
    const events = {
      lead: entries('lead', ['user', 2000], ['agent', 10000], ['user', 40000], ['info', 41000]),
      builder: entries('builder', ['user', 5000], ['agent', 12000], ['user', 42000], ['tool', 43000]),
    }
    const summary = teamActivity(lead, [builder], events, 65000)
    expect(summary.live).toBe(true)
    expect(summary.running).toBe(2)
    expect(summary.elapsed).toBe(elapsedTime(2000, 65000))
    expect(summary.elapsed).toBe('1:03')
    expect(summary.elapsed).not.toBe(elapsedTime(40000, 65000))
    expect(summary.elapsed).not.toBe(elapsedTime(42000, 65000))
    expect(teamActivity(lead, [builder], events, 70000).elapsed).toBe(elapsedTime(2000, 70000))
  })

  it('keeps the milestone live while any member is still running or waiting', () => {
    const lead = session({status: 'complete', updated: 9000})
    const builder = worker('builder', 'Builder', 1, {status: 'running', updated: 8000})
    const events = {
      lead: entries('lead', ['user', 2000], ['agent', 9000]),
      builder: entries('builder', ['user', 3000], ['tool', 8000]),
    }
    const summary = teamActivity(lead, [builder], events, 20000)
    expect(summary.live).toBe(true)
    expect(summary.elapsed).toBe(elapsedTime(2000, 20000))
    expect(teamActivity(lead, [builder], events, 25000).elapsed).toBe(elapsedTime(2000, 25000))
  })

  it('counts sessions with missing events and still derives elapsed time from available timestamps', () => {
    const lead = session({status: 'running', updated: 1500})
    const builder = worker('builder', 'Builder', 1, {status: 'waiting', updated: 1800})
    const missing = teamActivity(lead, [builder], {}, 4000)
    expect(missing).toMatchObject({running: 1, waiting: 1, completed: 0, failed: 0, live: true})
    expect(missing.elapsed).toBe(elapsedTime(1500, 4000))
    const partial = teamActivity(lead, [builder], {builder: entries('builder', ['tool', 2200])}, 5000)
    expect(partial.elapsed).toBe(elapsedTime(1500, 5000))
    const finished = teamActivity(
      session({status: 'complete', updated: 7000}),
      [worker('builder', 'Builder', 1, {status: 'complete', updated: 9000})],
      {},
      20000,
    )
    expect(finished.live).toBe(false)
    expect(finished.elapsed).toBe(elapsedTime(7000, 9000))
    expect(teamActivity(session({status: 'running', updated: 1000}), [], {}, 1000 + quietAfterMs - 1).quiet).toBe(0)
    expect(teamActivity(session({status: 'running', updated: 1000}), [], {lead: []}, 1000 + quietAfterMs).quiet).toBe(1)
  })

  it('ignores queued assignments that do not yet have member sessions', () => {
    const lead = session({
      status: 'running',
      team: {
        leadId: 'lead', index: 0, role: 'Lead', brief: 'Coordinate', workflow: 'milestone',
        pendingAssignments: queued('Builder', 'Verifier', 'Reviewer'),
      },
    })
    const planning = teamActivity(lead, [], {lead: entries('lead', ['user', 2000])}, 8000)
    expect(planning).toMatchObject({running: 1, completed: 0, waiting: 0, failed: 0, quiet: 0, live: true})
    const builder = worker('builder', 'Builder', 1, {status: 'running'})
    const partial = teamActivity(lead, [builder], {
      lead: entries('lead', ['user', 2000]),
      builder: entries('builder', ['user', 3000]),
    }, 9000)
    expect(partial).toMatchObject({running: 2, completed: 0, waiting: 0, failed: 0})
  })

  it('ignores events for sessions that are not on the team', () => {
    const lead = session({status: 'running', updated: 2000})
    const builder = worker('builder', 'Builder', 1, {status: 'complete', updated: 6000})
    const events = {
      lead: entries('lead', ['user', 2000], ['info', 3000]),
      builder: entries('builder', ['user', 2500], ['agent', 6000]),
      stranger: entries('stranger', ['user', 100], ['error', 90000]),
    }
    expect(teamActivity(lead, [builder], events, 10000)).toMatchObject({
      running: 1, completed: 1, waiting: 0, failed: 0, quiet: 0, live: true,
    })
    expect(teamActivity(lead, [builder], events, 10000).elapsed).toBe(elapsedTime(2000, 10000))
  })

  it('does not mutate the lead, members or event history', () => {
    const lead = session({status: 'running'})
    const members = [worker('builder', 'Builder', 1, {status: 'waiting'})]
    const events = {
      lead: entries('lead', ['user', 1000], ['info', 1500]),
      builder: entries('builder', ['user', 1200], ['approval', 1800]),
    }
    const snapshot = structuredClone({lead, members, events})
    teamActivity(lead, members, events, 4000)
    expect({lead, members, events}).toEqual(snapshot)
  })

  it('treats every terminal status as finished for freeze and quiet', () => {
    const terminals: Status[] = ['complete', 'error', 'stopped', 'disconnected', 'linked']
    for (const status of terminals) {
      const lead = session({status, updated: 8000})
      const history = {lead: entries('lead', ['user', 1000], ['info', 2000])}
      const summary = teamActivity(lead, [], history, 2000 + quietAfterMs * 3)
      expect(summary.live).toBe(false)
      expect(summary.quiet).toBe(0)
      expect(summary.elapsed).toBe(elapsedTime(1000, 8000))
    }
  })
})

it('does not count the coordinating lead as quiet while its worker is active', () => {
  const lead = session()
  lead.team!.phase = 'reviewing'
  const reviewer = worker('review','Reviewer',3)
  expect(teamActivity(lead,[reviewer],{},quietAfterMs+1000).quiet).toBe(1)
  expect(teamActivity(lead,[reviewer],{},quietAfterMs+1000,{review:quietAfterMs}).quiet).toBe(0)
  reviewer.status = 'complete'
  expect(teamActivity(lead,[reviewer],{},quietAfterMs+1000).quiet).toBe(1)
})
