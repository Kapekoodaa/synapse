import { describe, expect, it } from 'vitest'
import type { Session, TeamMember, Usage } from '../packages/shared/src/model'
import { roleUsage } from '../apps/web/src/roleUsage'

function team(role: string, extra: Partial<TeamMember> = {}): TeamMember {
  return { leadId: 'lead', index: 0, role, brief: 'work', ...extra }
}

function usage(inputTokens: number, outputTokens: number, extra: Partial<Usage> = {}): Usage {
  return { inputTokens, outputTokens, scope: 'turn', ...extra }
}

function session(id: string, extra: Partial<Session> = {}): Session {
  return {
    id,
    projectId: 'project',
    title: 'Session ' + id,
    provider: 'grok',
    model: 'test-model',
    externalId: 'ext-' + id,
    status: 'complete',
    context: [],
    updated: 1,
    writable: false,
    location: '/project',
    ...extra,
  }
}

describe('roleUsage', () => {
  it('groups team sessions by role and sums input plus output tokens', () => {
    const sessions = [
      session('a', { team: team('Builder'), usage: usage(10, 4) }),
      session('b', { team: team('Builder', { index: 1 }), usage: usage(3, 2) }),
      session('c', { team: team('Reviewer', { index: 2 }), usage: usage(7, 1) }),
    ]

    expect(roleUsage(sessions)).toEqual([
      { role: 'Builder', tokens: 19, missing: 0 },
      { role: 'Reviewer', tokens: 8, missing: 0 },
    ])
  })

  it('adds priorTokens to reported usage and treats missing priorTokens as zero', () => {
    const sessions = [
      session('a', { team: team('Lead', { priorTokens: 20 }), usage: usage(5, 3) }),
      session('b', { team: team('Lead', { index: 1 }), usage: usage(2, 1) }),
      session('c', { team: team('Builder', { index: 2, priorTokens: 9 }), usage: usage(1, 1) }),
    ]

    expect(roleUsage(sessions)).toEqual([
      { role: 'Lead', tokens: 31, missing: 0 },
      { role: 'Builder', tokens: 11, missing: 0 },
    ])
  })

  it('counts sessions without usage as missing even when priorTokens are present', () => {
    const sessions = [
      session('a', { team: team('Verifier', { priorTokens: 12 }) }),
      session('b', { team: team('Verifier', { index: 1, priorTokens: 4 }), usage: usage(6, 2) }),
      session('c', { team: team('Test Builder', { index: 2 }) }),
    ]

    expect(roleUsage(sessions)).toEqual([
      { role: 'Verifier', tokens: 24, missing: 1 },
      { role: 'Test Builder', tokens: 0, missing: 1 },
    ])
  })

  it('sorts by tokens descending, then alphabetically by role', () => {
    const sessions = [
      session('a', { team: team('Reviewer'), usage: usage(4, 1) }),
      session('b', { team: team('Lead', { index: 1 }), usage: usage(10, 5) }),
      session('c', { team: team('Builder', { index: 2 }), usage: usage(8, 7) }),
      session('d', { team: team('Verifier', { index: 3 }), usage: usage(3, 2) }),
    ]

    expect(roleUsage(sessions).map((row) => row.role)).toEqual(['Builder', 'Lead', 'Reviewer', 'Verifier'])
    expect(roleUsage(sessions)).toEqual([
      { role: 'Builder', tokens: 15, missing: 0 },
      { role: 'Lead', tokens: 15, missing: 0 },
      { role: 'Reviewer', tokens: 5, missing: 0 },
      { role: 'Verifier', tokens: 5, missing: 0 },
    ])
  })

  it('ignores sessions without a team even when they report usage', () => {
    const sessions = [
      session('solo', { usage: usage(100, 50) }),
      session('lead', { team: team('Lead'), usage: usage(2, 3) }),
      session('plain'),
    ]

    expect(roleUsage(sessions)).toEqual([{ role: 'Lead', tokens: 5, missing: 0 }])
    expect(roleUsage([session('solo', { usage: usage(9, 9) })])).toEqual([])
  })

  it('does not add cached input tokens again and leaves the input list unchanged', () => {
    const sessions = Object.freeze([
      session('a', {
        team: team('Builder', { priorTokens: 1 }),
        usage: usage(8, 2, { cachedInputTokens: 6, costUsd: 0.01, scope: 'thread' }),
      }),
    ])

    expect(roleUsage(sessions)).toEqual([{ role: 'Builder', tokens: 11, missing: 0 }])
    expect(sessions).toHaveLength(1)
  })
})
