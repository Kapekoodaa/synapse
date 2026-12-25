import {describe, expect, it} from 'vitest'
import type {Entry, Session} from '../packages/shared/src/model'
import {agentActivity, quietAfterMs} from '../apps/web/src/agentTiming'
import {elapsedTime} from '../apps/web/src/timeline'

function session(partial: Partial<Session> = {}): Session {
  return {
    id: 'session', projectId: 'project', title: 'Agent', provider: 'grok', model: 'model',
    externalId: 'ext', status: 'running', context: [], updated: 1000, writable: true, location: '/',
    ...partial,
  }
}

function entries(...rows: Array<[Entry['type'], number]>): Entry[] {
  return rows.map(([type, time], i) => ({id: i + 1, sessionId: 'session', type, text: type, time}))
}

describe('agent activity', () => {
  it('starts at the last user entry, else the first entry, else the session update', () => {
    const member = session({updated: 500})
    expect(agentActivity(member, entries(['info', 800], ['user', 1200], ['tool', 1500], ['user', 2000], ['agent', 2400]), 3000).start)
      .toBe(2000)
    expect(agentActivity(member, entries(['info', 800], ['tool', 1500]), 3000).start).toBe(800)
    expect(agentActivity(member, [], 3000).start).toBe(500)
  })

  it('freezes elapsed time at the later of the last entry and session update when finished', () => {
    const finished = session({status: 'complete', updated: 9000})
    const history = entries(['user', 2000], ['agent', 65000])
    const frozen = agentActivity(finished, history, 200000)
    expect(frozen.end).toBe(65000)
    expect(frozen.elapsed).toBe(elapsedTime(2000, 65000))
    expect(frozen.live).toBe(false)
    expect(agentActivity(finished, history, 400000).elapsed).toBe(frozen.elapsed)
    const finishedAfterQuiet = session({status: 'complete', updated: 80000})
    expect(agentActivity(finishedAfterQuiet, history, 200000).end).toBe(80000)
    expect(agentActivity(finishedAfterQuiet, history, 200000).elapsed).toBe(elapsedTime(2000, 80000))
    expect(agentActivity(finished, [], 200000).end).toBe(9000)
    expect(agentActivity(finished, [], 200000).elapsed).toBe(elapsedTime(9000, 9000))
  })

  it('marks a live session quiet after 90 seconds without logged activity', () => {
    const member = session({status: 'waiting', updated: 1000})
    const history = entries(['user', 1000], ['approval', 5000])
    expect(agentActivity(member, history, 5000 + quietAfterMs - 1).quiet).toBe(false)
    expect(agentActivity(member, history, 5000 + quietAfterMs).quiet).toBe(true)
    expect(agentActivity(member, [], 1000 + quietAfterMs).quiet).toBe(true)
  })

  it('does not keep a finished session live, quiet, or ticking against now', () => {
    const finished = session({status: 'stopped', updated: 8000})
    const history = entries(['user', 1000], ['info', 2000])
    const state = agentActivity(finished, history, 2000 + quietAfterMs * 4)
    expect(state.live).toBe(false)
    expect(state.quiet).toBe(false)
    expect(state.end).toBe(8000)
    expect(state.elapsed).toBe(elapsedTime(1000, 8000))
  })

  it('treats missing history or a missing user start as incomplete', () => {
    const member = session()
    expect(agentActivity(member, [], 3000).incomplete).toBe(true)
    expect(agentActivity(member, entries(['tool', 1200], ['agent', 1800]), 3000).incomplete).toBe(true)
    expect(agentActivity(member, entries(['user', 1200], ['agent', 1800]), 3000).incomplete).toBe(false)
  })

  it('formats elapsed duration with the shared timeline helper', () => {
    const member = session({status: 'running'})
    const history = entries(['user', 2000], ['tool', 3000])
    expect(agentActivity(member, history, 64000).elapsed).toBe(elapsedTime(2000, 64000))
    expect(agentActivity(member, history, 3905000).elapsed).toBe('1:05:03')
    expect(agentActivity(session({status: 'complete'}), history, 3905000).elapsed).toBe(elapsedTime(2000, 3000))
  })
})
