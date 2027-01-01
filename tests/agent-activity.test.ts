import {createElement} from 'react'
import {renderToStaticMarkup} from 'react-dom/server'
import {describe, expect, it} from 'vitest'
import type {Entry, Session} from '../packages/shared/src/model'
import {WallTimeline} from '../apps/web/src/MilestoneTimeline'
import {AgentActivity} from '../apps/web/src/AgentActivity'
import {agentActivity, quietAfterMs} from '../apps/web/src/agentTiming'
import {elapsedTime} from '../apps/web/src/timeline'

function session(partial: Partial<Session> = {}): Session {
  return {
    id: 'session', projectId: 'project', title: 'Agent', provider: 'grok', model: 'model',
    externalId: 'ext', status: 'running', context: [], updated: 1000, writable: true, location: '/',
    ...partial,
  }
}

function entries(...rows: Array<[Entry['type'], number] | [Entry['type'], number, string]>): Entry[] {
  return rows.map(([type, time, text], i) => ({id: i + 1, sessionId: 'session', type, text: text ?? type, time}))
}

function renderActivity(member: Session, history: Entry[]): string {
  return renderToStaticMarkup(createElement(AgentActivity, {member, entries: history}))
}

function visibleMarkup(html: string): string {
  return html.replace(/\s(?:title|aria-label)="[^"]*"/g, '')
}

function timeValues(html: string): string[] {
  return [...html.matchAll(/<time\b[^>]*\sdatetime="([^"]+)"/gi)].map(match => match[1])
}

function encodesTimestamp(value: string, ms: number): boolean {
  if (value === String(ms)) return true
  return Date.parse(value) === ms
}

function hasTimestamp(html: string, ms: number): boolean {
  return timeValues(html).some(value => encodesTimestamp(value, ms))
}

describe('agent activity', () => {
  it('counts new streamed text until it goes silent and ignores stale streams after completion', () => {
    const history = entries(['user', 1000])
    const now = 1000 + quietAfterMs
    expect(agentActivity(session(), history, now, now - 1)).toMatchObject({
      lastActivity: now - 1, quiet: false, explanation: '',
    })
    expect(agentActivity(session(), history, now + quietAfterMs, now).explanation).toContain('90s')
    expect(agentActivity(session({status: 'complete'}), history, now, now)).toMatchObject({
      lastActivity: 1000, end: 1000, explanation: '',
    })
  })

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

  it('keeps the existing quiet flag based on the latest log timestamp', () => {
    const member = session({status: 'running'})
    const history = entries(['user', 1000], ['tool', 2000], ['info', 50000])
    expect(agentActivity(member, history, 50000 + quietAfterMs - 1).quiet).toBe(false)
    expect(agentActivity(member, history, 50000 + quietAfterMs).quiet).toBe(true)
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

  it('records lastActivity from the last meaningful event in the current turn', () => {
    const member = session({updated: 500})
    const history = entries(
      ['user', 1000], ['tool', 1500], ['user', 2000], ['info', 2100], ['tool', 2200], ['info', 2300], ['agent', 2400],
    )
    const state = agentActivity(member, history, 3000)
    expect(state.start).toBe(2000)
    expect(state.lastActivity).toBe(2400)
    expect(state.elapsed).toBe(elapsedTime(2000, 3000))
    expect(state.live).toBe(true)
  })

  it('uses the current user start as lastActivity until a later meaningful event arrives', () => {
    const member = session()
    expect(agentActivity(member, entries(['user', 2000]), 2500).lastActivity).toBe(2000)
    expect(agentActivity(member, entries(['user', 1000], ['agent', 1800], ['user', 4000]), 4500).lastActivity).toBe(4000)
  })

  it('skips info chatter when choosing lastActivity', () => {
    const member = session()
    expect(agentActivity(member, entries(['user', 2000], ['tool', 2500], ['info', 8000], ['info', 9000]), 9500).lastActivity)
      .toBe(2500)
    expect(agentActivity(member, entries(['user', 2000], ['approval', 2600], ['info', 2700]), 2800).lastActivity).toBe(2600)
    expect(agentActivity(member, entries(['user', 2000], ['error', 2550], ['info', 4000]), 4100).lastActivity).toBe(2550)
    expect(agentActivity(member, entries(['user', 2000], ['diff', 2450], ['info', 5000]), 5100).lastActivity).toBe(2450)
  })

  it('falls back to the current turn start when the turn has only info chatter', () => {
    const member = session({updated: 500})
    expect(agentActivity(member, entries(['user', 1000], ['tool', 1500], ['user', 2000], ['info', 2100], ['info', 2800]), 3000).lastActivity)
      .toBe(2000)
    expect(agentActivity(member, entries(['info', 800], ['info', 900]), 3000).lastActivity).toBe(800)
    expect(agentActivity(member, [], 3000).lastActivity).toBe(500)
  })

  it('ignores meaningful events from an earlier turn', () => {
    const member = session()
    const history = entries(['user', 1000], ['tool', 1800], ['agent', 1900], ['user', 4000], ['info', 4100])
    const state = agentActivity(member, history, 4500)
    expect(state.start).toBe(4000)
    expect(state.lastActivity).toBe(4000)
  })

  it('keeps lastActivity on the latest meaningful type when history has no user start', () => {
    const member = session({updated: 500})
    expect(agentActivity(member, entries(['info', 800], ['tool', 1500], ['info', 1800]), 3000).lastActivity).toBe(1500)
    expect(agentActivity(member, entries(['tool', 1200], ['agent', 1800]), 3000).lastActivity).toBe(1800)
  })

  it('keeps lastActivity fixed while now advances and distinct from a later info or session update', () => {
    const live = session({status: 'running', updated: 9000})
    const history = entries(['user', 2000], ['tool', 4000], ['info', 5000])
    expect(agentActivity(live, history, 6000).lastActivity).toBe(4000)
    expect(agentActivity(live, history, 6000 + quietAfterMs).lastActivity).toBe(4000)
    const finished = session({status: 'complete', updated: 9000})
    const finishedHistory = entries(['user', 2000], ['agent', 65000], ['info', 70000])
    const state = agentActivity(finished, finishedHistory, 200000)
    expect(state.end).toBe(70000)
    expect(state.lastActivity).toBe(65000)
    expect(state.elapsed).toBe(elapsedTime(2000, 70000))
  })

  it('explains that a waiting agent needs approval', () => {
    const waiting = session({status: 'waiting', updated: 1000})
    const history = entries(['user', 1000], ['approval', 2000])
    const recent = agentActivity(waiting, history, 2500)
    expect(recent.explanation).toMatch(/approv|permission/i)
    expect(recent.explanation).not.toMatch(/fail/i)
    const quietWait = agentActivity(waiting, history, 2000 + quietAfterMs)
    expect(quietWait.explanation).toMatch(/approv|permission/i)
    expect(quietWait.explanation).not.toMatch(/fail/i)
    expect(agentActivity(session({status: 'waiting'}), entries(['user', 1000]), 1500).explanation).toMatch(/approv|permission/i)
  })

  it('explains a running stall after 90 seconds without claiming failure', () => {
    const member = session({status: 'running'})
    const history = entries(['user', 1000], ['tool', 2000])
    expect(agentActivity(member, history, 2000 + quietAfterMs - 1).explanation).toBe('')
    const stalled = agentActivity(member, history, 2000 + quietAfterMs)
    expect(stalled.lastActivity).toBe(2000)
    expect(stalled.explanation.length).toBeGreaterThan(0)
    expect(stalled.explanation).toMatch(/recent|updat|activ|quiet|log|stall/i)
    expect(stalled.explanation).not.toMatch(/fail|error|crash|dead|hung/i)
  })

  it('treats later info chatter as a stall when meaningful activity is older than 90 seconds', () => {
    const member = session({status: 'running'})
    const history = entries(['user', 1000], ['tool', 2000], ['info', 2000 + quietAfterMs - 1000])
    const stalled = agentActivity(member, history, 2000 + quietAfterMs)
    expect(stalled.lastActivity).toBe(2000)
    expect(stalled.explanation.length).toBeGreaterThan(0)
    expect(stalled.explanation).toMatch(/recent|updat|activ|quiet|log|stall/i)
    expect(stalled.explanation).not.toMatch(/fail|error|crash|dead|hung/i)
  })

  it('explains a stall from the turn start when the current turn has only info chatter', () => {
    const member = session({status: 'running'})
    const history = entries(['user', 1000], ['info', 1500], ['info', 2000])
    expect(agentActivity(member, history, 1000 + quietAfterMs - 1).explanation).toBe('')
    const stalled = agentActivity(member, history, 1000 + quietAfterMs)
    expect(stalled.lastActivity).toBe(1000)
    expect(stalled.explanation.length).toBeGreaterThan(0)
    expect(stalled.explanation).toMatch(/recent|updat|activ|quiet|log|stall/i)
    expect(stalled.explanation).not.toMatch(/fail|error|crash|dead|hung/i)
  })

  it('leaves explanation empty unless the agent is waiting or running quiet', () => {
    const history = entries(['user', 1000], ['tool', 2000])
    expect(agentActivity(session({status: 'running'}), history, 2500).explanation).toBe('')
    expect(agentActivity(session({status: 'complete', updated: 3000}), history, 3000 + quietAfterMs * 4).explanation).toBe('')
    expect(agentActivity(session({status: 'stopped', updated: 3000}), history, 3000 + quietAfterMs * 4).explanation).toBe('')
    expect(agentActivity(session({status: 'error', updated: 3000}), history, 3000 + quietAfterMs * 4).explanation).toBe('')
    expect(agentActivity(session({status: 'disconnected', updated: 3000}), history, 3000 + quietAfterMs * 4).explanation).toBe('')
    expect(agentActivity(session({status: 'linked', updated: 3000}), history, 3000 + quietAfterMs * 4).explanation).toBe('')
  })

  it('preserves existing timing fields when lastActivity and explanation are present', () => {
    const member = session({status: 'running', updated: 500})
    const history = entries(['info', 800], ['user', 2000], ['tool', 2400], ['info', 2600])
    const state = agentActivity(member, history, 2700)
    expect(state).toMatchObject({
      start: 2000,
      end: 2700,
      elapsed: elapsedTime(2000, 2700),
      quiet: false,
      incomplete: false,
      live: true,
      lastActivity: 2400,
      explanation: '',
    })
    expect(Number.isFinite(state.lastActivity)).toBe(true)
  })
})

describe('agent activity display', () => {
  it('keeps the elapsed timer and exposes last activity as a semantic time', () => {
    const member = session({status: 'complete', updated: 9000})
    const history = entries(['user', 2000], ['tool', 4000], ['info', 5000], ['agent', 65000])
    const state = agentActivity(member, history, 200000)
    const html = renderActivity(member, history)
    const visible = visibleMarkup(html)
    expect(visible).toContain('Elapsed')
    expect(visible).toContain(state.elapsed)
    expect(html).toMatch(/<time\b/i)
    expect(html).toMatch(/<time\b[^>]*>[^<]+<\/time>/i)
    expect(hasTimestamp(html, state.lastActivity)).toBe(true)
    expect(state.lastActivity).toBe(65000)
    expect(visible).not.toMatch(/quiet/i)
  })

  it('shows last activity for a live agent without treating info chatter as the timestamp', () => {
    const now = Date.now()
    const member = session({status: 'running', updated: now})
    const history = entries(['user', now - 8000], ['tool', now - 4000], ['info', now - 500, 'MARKER-NEUTRAL-INFO'])
    const state = agentActivity(member, history, now)
    const html = renderActivity(member, history)
    expect(state.lastActivity).toBe(now - 4000)
    expect(hasTimestamp(html, state.lastActivity)).toBe(true)
    expect(visibleMarkup(html)).toContain('Elapsed')
    expect(visibleMarkup(html)).not.toContain('MARKER-NEUTRAL-INFO')
  })

  it('shows waiting and stalled explanations as visible text', () => {
    const now = Date.now()
    const waiting = session({status: 'waiting', updated: 1000})
    const waitingHistory = entries(['user', 1000], ['approval', 2000, 'MARKER-NEUTRAL-WAIT'])
    const waitingState = agentActivity(waiting, waitingHistory, now)
    const waitingHtml = visibleMarkup(renderActivity(waiting, waitingHistory))
    expect(waitingState.explanation).toMatch(/approv|permission/i)
    expect(waitingHtml).toMatch(/approv|permission/i)
    expect(waitingHtml).not.toContain('MARKER-NEUTRAL-WAIT')

    const running = session({status: 'running', updated: 1000})
    const stalledHistory = entries(['user', 1000], ['tool', 2000, 'MARKER-NEUTRAL-TOOL'])
    const stalledState = agentActivity(running, stalledHistory, now)
    const stalledHtml = visibleMarkup(renderActivity(running, stalledHistory))
    expect(now - stalledState.lastActivity).toBeGreaterThanOrEqual(quietAfterMs)
    expect(stalledState.explanation).toMatch(/recent|updat|activ|quiet|log|stall/i)
    expect(stalledHtml).toMatch(/recent|updat|activ|quiet|log|stall/i)
    expect(stalledHtml).not.toMatch(/fail|crash/i)
    expect(stalledHtml).not.toContain('MARKER-NEUTRAL-TOOL')
  })

  it('does not present a finished agent as quietly active', () => {
    const finished = session({status: 'complete', updated: 8000})
    const history = entries(['user', 1000], ['agent', 4000], ['info', 4500])
    const html = visibleMarkup(renderActivity(finished, history))
    const state = agentActivity(finished, history, 4500 + quietAfterMs * 4)
    expect(state.live).toBe(false)
    expect(state.quiet).toBe(false)
    expect(state.explanation).toBe('')
    expect(state.lastActivity).toBe(4000)
    expect(html).toContain('Elapsed')
    expect(html).toContain(state.elapsed)
    expect(html).not.toMatch(/quiet/i)
    expect(hasTimestamp(renderActivity(finished, history), 4000)).toBe(true)
  })
})

describe('agent wall progress and recovery', () => {
  it('shows known tools without exposing their arguments or a previous turn', () => {
    const now = Date.now()
    const history = entries(['user', now], ['tool', now, 'glob'])
    expect(renderActivity(session(), history)).toContain('Last tool · glob')
    expect(renderActivity(session(), entries(['tool', now, 'read private.txt']))).not.toContain('private.txt')
    expect(renderActivity(session(), [...history, ...entries(['user', now])])).not.toContain('Last tool')
    expect(renderActivity(session({status:'complete'}), history)).not.toContain('Last tool')
  })

  it('keeps recovery advice tied to the latest failure and the permission boundary', () => {
    const history = entries(['error', 1000, 'Grok tool limit reached. MARKER-PRIVATE'])
    const failure = session({status:'error'})
    const html = renderActivity(failure, history)
    expect(html).toContain('Check partial edits')
    expect(html).not.toContain('MARKER-PRIVATE')
    expect(renderActivity({...failure, writable:false}, history)).toContain('Narrow the assignment')
    expect(renderActivity(failure, [...history, ...entries(['user', 2000])])).not.toContain('Tool limit')
    expect(renderActivity(session(), history)).not.toContain('Tool limit')
  })

  it('keeps prior passes in per-role usage and excludes an actively coordinating lead from stall hints', () => {
    const member = session({team:{leadId:'session', index:0, brief:'', role:'Lead', phase:'workers', priorTokens:20},
      usage:{scope:'turn', inputTokens:10, outputTokens:2}})
    const history = entries(['user', 1000])
    expect(renderActivity(member, history)).toContain('No progress')
    const html = renderToStaticMarkup(createElement(AgentActivity, {member, entries:history, supervising:true}))
    expect(html).not.toContain('No progress')
    expect(html).toContain('32 tokens')
  })
})

it('shows reported headroom and overrun after completion without treating missing reports as zero', () => {
  const lead = session({status:'complete', writable:false, team:{
    leadId:'session', index:0, brief:'', role:'Lead', workflow:'milestone', verdict:'approved', tokenBudget:100,
  }})
  const member = session({id:'worker',team:{leadId:'session', index:1, brief:'', role:'Builder'}})
  const render = () => renderToStaticMarkup(createElement(WallTimeline, {lead, members:[member]}))
  expect(render()).toContain('— / 100 tokens · incomplete reports')
  lead.usage = {scope:'turn',inputTokens:0,outputTokens:0}
  expect(render()).toContain('0 / 100 tokens · 100 left · incomplete reports')
  member.usage = {scope:'turn',inputTokens:71,outputTokens:9}
  lead.team!.priorTokens = 20
  expect(render()).toContain('100 / 100 tokens · limit reached')
  lead.team!.priorTokens = 30
  expect(render()).toContain('110 / 100 tokens · 10 over limit')
  lead.team!.roadmap = {id:'map',step:1}
  expect(render()).not.toContain('wall-budget')
})
