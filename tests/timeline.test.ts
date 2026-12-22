import {describe, expect, it} from 'vitest'
import type {Entry} from '../packages/shared/src/model'
import {elapsedTime, timeline} from '../apps/web/src/timeline'

function entries(...types: Entry['type'][]): Entry[] {
  return types.map((type, i) => ({id:i+1, sessionId:'session', type, text:'entry ' + i, time:1000 + i}))
}

describe('session timeline', () => {
  it('only combines adjacent tool events and leaves each decision or error in sequence', () => {
    const source = entries('user','tool','tool','error','tool','approval','tool','info','tool','diff','diff','agent')
    const result = timeline(Object.freeze(source))
    expect(result.rows.map(row => row.type === 'tools' ? row.entries.length : row.entry.type))
      .toEqual(['user', 2, 'error', 1, 'approval', 1, 'info', 1, 'diff', 'diff', 'agent'])
    expect(result.rows.flatMap(row => row.type === 'tools' ? row.entries : [row.entry])).toEqual(source)
    expect(result.latestDiff).toBe(11)
    expect(result.turnStart).toBe(1000)
  })

  it('a new turn cannot reactivate a previous request while waiting for the new event', () => {
    expect(timeline(entries('user','approval','info','user')).approval).toBeUndefined()
    expect(timeline(entries('user','approval','info','approval')).approval).toBe(4)
    expect(timeline([]).turnStart).toBeUndefined()
  })

  it('uses the user start time for seconds, minutes and hours, clamped for clock changes', () => {
    expect(elapsedTime(2000, 1000)).toBe('0:00')
    expect(elapsedTime(2000, 64000)).toBe('1:02')
    expect(elapsedTime(2000, 3905000)).toBe('1:05:03')
  })
})
