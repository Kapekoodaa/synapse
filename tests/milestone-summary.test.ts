import {describe, expect, it} from 'vitest'
import type {PhaseClock, Session, Status, TeamPhase} from '../packages/shared/src/model'
import {formatMilestoneSummary} from '../apps/web/src/milestoneSummary'
import {elapsedTime} from '../apps/web/src/timeline'

const PRIVATE = {
  leadId: 'lead-INTERNAL-001',
  builderId: 'builder-INTERNAL-002',
  verifierId: 'verifier-INTERNAL-003',
  reviewerId: 'reviewer-INTERNAL-004',
  projectId: 'project-INTERNAL-005',
  externalId: 'ext-INTERNAL-006',
  brief: 'SECRET_BRIEF_DO_NOT_COPY implement /home/secret/project',
  prompt: 'RAW_PROMPT_TEXT_XYZ rotate the API key',
  log: 'AGENT_LOG_LINE_PRIVATE tool output follows',
  credential: 'sk-live-SECRETTOKEN',
  privateMarker: 'PRIVATE_FIXTURE_DO_NOT_COPY',
  checkout: '/home/secret/checkout',
  worktree: '/tmp/synapse-worktree-secret',
  vault: '/home/secret/vault/note.md',
  checkSummary: 'tsc failed at /home/secret/project/src/app.ts with token sk-live-SECRETTOKEN',
  revision: 'deadbeefcafebabe0123456789abcdef0123456789abcdef0123456789abcdef',
  goalHash: 'goal-INTERNAL-007',
  commit: 'commit-INTERNAL-008',
} as const

function session(partial: Partial<Session> = {}): Session {
  return {
    id: PRIVATE.leadId, projectId: PRIVATE.projectId, title: PRIVATE.prompt, provider: 'codex', model: 'model',
    externalId: PRIVATE.externalId, status: 'running', context: [PRIVATE.vault], updated: 1000, writable: false,
    location: PRIVATE.checkout,
    team: {leadId: PRIVATE.leadId, index: 0, role: 'Lead', brief: PRIVATE.brief, workflow: 'milestone'},
    ...partial,
  }
}

function worker(id: string, role: string, index: number, partial: Partial<Session> = {}): Session {
  return session({
    id, title: role, writable: role === 'Builder' || role === 'Test Builder',
    team: {
      leadId: PRIVATE.leadId, index, role, brief: PRIVATE.brief, workflow: 'milestone',
      base: PRIVATE.worktree,
    },
    ...partial,
  })
}

function checkpoint(step: TeamPhase, extra: Partial<NonNullable<Session['team']>['checkpoint']> = {}) {
  return {
    step, autoRepair: false, references: [{path: PRIVATE.vault, revision: PRIVATE.revision}],
    goalHash: PRIVATE.goalHash, commit: PRIVATE.commit, ...extra,
  }
}

function leadAt(phase: TeamPhase | undefined, partial: Partial<Session> = {}, team: Partial<NonNullable<Session['team']>> = {}): Session {
  return session({
    status: partial.status ?? 'running',
    ...partial,
    team: {
      leadId: PRIVATE.leadId, index: 0, role: 'Lead', brief: PRIVATE.brief, workflow: 'milestone',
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
      leadId: PRIVATE.leadId, index: 0, role: 'Lead', brief: PRIVATE.brief, workflow: 'milestone',
      verdict: 'approved', reviewRevision: PRIVATE.revision,
      ...team,
    },
  })
}

function roster(partial: {builder?: Partial<Session>; verifier?: Partial<Session>; reviewer?: Partial<Session>} = {}) {
  return [
    worker(PRIVATE.builderId, 'Builder', 1, partial.builder),
    worker(PRIVATE.verifierId, 'Verifier', 2, partial.verifier),
    worker(PRIVATE.reviewerId, 'Reviewer', 3, partial.reviewer),
  ]
}

function clocks(partial: Partial<Record<TeamPhase, PhaseClock>>): Partial<Record<TeamPhase, PhaseClock>> {
  return partial
}

function summary(lead: Session, members: readonly Session[] = roster(), now = 5000): string {
  const text = formatMilestoneSummary(lead, members, now)
  expect(text).toEqual(expect.any(String))
  expect(text!.trim().length).toBeGreaterThan(0)
  return text!
}

function expectRoles(text: string) {
  expect(text).toContain('Lead')
  expect(text).toContain('Builder')
  expect(text).toContain('Verifier')
  expect(text).toContain('Reviewer')
}

function expectPrivate(text: string) {
  for (const value of Object.values(PRIVATE)) expect(text).not.toContain(value)
  expect(text).not.toMatch(/\/home\/|\/tmp\/|[A-Za-z]:\\/)
  expect(text).not.toMatch(/sk-live-|password\s*=/i)
}

function expectElapsed(text: string, ...milliseconds: number[]) {
  const labels = milliseconds.map(value => elapsedTime(0, value))
  expect(labels.some(label => text.includes(label)), 'elapsed ' + labels.join(' or ')).toBe(true)
}

describe('formatMilestoneSummary contract', () => {
  it('returns undefined unless the lead is a milestone', () => {
    expect(formatMilestoneSummary(session({
      status: 'complete',
      team: {leadId: PRIVATE.leadId, index: 0, role: 'Lead', brief: PRIVATE.brief},
    }), roster(), 8000)).toBeUndefined()
    expect(formatMilestoneSummary(session({team: undefined, status: 'complete'}), roster(), 8000)).toBeUndefined()
    expect(formatMilestoneSummary(session({
      team: {leadId: PRIVATE.leadId, index: 0, role: 'Implementation', brief: PRIVATE.brief},
    }), [
      worker(PRIVATE.builderId, 'Implementation', 1),
      worker(PRIVATE.verifierId, 'Verification', 2),
    ], 8000)).toBeUndefined()
  })

  it('returns a shareable summary for a milestone without mutating inputs', () => {
    const lead = leadAt('workers', {}, {
      checkpoint: checkpoint('workers', {phaseTimes: clocks({
        preparing: {elapsed: 2000},
        planning: {elapsed: 6000},
        workers: {elapsed: 1000, started: 10000},
      })}),
    })
    const members = roster({
      builder: {status: 'running'},
      verifier: {status: 'running'},
    })
    const snapshot = structuredClone({lead, members})
    const text = summary(lead, members, 16000)
    expect({lead, members}).toEqual(snapshot)
    expect(formatMilestoneSummary(structuredClone(lead), structuredClone(members), 16000)).toBe(text)
    expectRoles(text)
    expectPrivate(text)
  })
})

describe('formatMilestoneSummary status', () => {
  it('covers a running milestone with completed phases, roles and live elapsed time', () => {
    const times = clocks({
      preparing: {elapsed: 2000},
      planning: {elapsed: 6000},
      workers: {elapsed: 1000, started: 10000},
    })
    const lead = leadAt('workers', {}, {checkpoint: checkpoint('workers', {phaseTimes: times})})
    const members = roster({builder: {status: 'running'}, verifier: {status: 'running'}})
    const text = summary(lead, members, 16000)
    expect(text).toMatch(/\brunning\b/i)
    expect(text).not.toMatch(/\bpaused\b/i)
    expect(text).not.toMatch(/\bfailed\b/i)
    expectRoles(text)
    expect(text).toMatch(/Planning/i)
    expect(text).toContain('- Elapsed: ' + elapsedTime(0, 15000))
    const later = summary(lead, members, 22000)
    expectElapsed(later, 8000, 13000, 21000)
    expect(later).not.toBe(text)
    expectPrivate(text)
  })

  it('covers a paused milestone without treating the stop as a failure', () => {
    for (const status of ['stopped', 'disconnected'] as Status[]) {
      const text = summary(leadAt(undefined, {status, updated: 16000}, {
        checkpoint: checkpoint('workers', {phaseTimes: clocks({
          preparing: {elapsed: 2000},
          planning: {elapsed: 6000},
          workers: {elapsed: 4000},
        })}),
      }), roster({
        builder: {status}, verifier: {status: 'complete'}, reviewer: {status: 'running'},
      }), 90000)
      expect(text).toMatch(/\bpaused\b/i)
      expect(text).not.toMatch(/\bfailed\b/i)
      expect(text).toMatch(/Planning/i)
      expectElapsed(text, 8000, 4000, 12000)
      expectRoles(text)
      expectPrivate(text)
    }
  })

  it('covers a completed milestone with frozen elapsed time', () => {
    const lead = finishedLead({
      phaseTimes: clocks({
        preparing: {elapsed: 2000},
        planning: {elapsed: 6000},
        workers: {elapsed: 8000},
        reviewing: {elapsed: 10000},
        synthesizing: {elapsed: 5000},
      }),
      checkResult: {status: 'passed', summary: PRIVATE.checkSummary},
    })
    const members = roster({
      builder: {status: 'complete'}, verifier: {status: 'complete'}, reviewer: {status: 'complete'},
    })
    const text = summary(lead, members, 200000)
    expect(text).toMatch(/\bcompleted\b|\bcomplete\b/i)
    expect(text).toMatch(/Planning/i)
    expect(text).toMatch(/Building/i)
    expect(text).toMatch(/Reviewing/i)
    expect(text).toContain('Review approved')
    expect(text).toContain('Checks passed')
    expect(text).toContain('Finalizing · ' + elapsedTime(0, 5000))
    expect(text).toContain('- Elapsed: ' + elapsedTime(0, 31000))
    expect(summary(lead, members, 400000)).toBe(text)
    expectRoles(text)
    expectPrivate(text)
  })

  it('covers a failed milestone at the saved checkpoint', () => {
    const text = summary(leadAt(undefined, {status: 'error', updated: 15000}, {
      checkpoint: checkpoint('workers', {phaseTimes: clocks({
        preparing: {elapsed: 2000},
        planning: {elapsed: 6000},
        workers: {elapsed: 3000},
      })}),
    }), roster({
      builder: {status: 'error'}, verifier: {status: 'complete'}, reviewer: {status: 'running'},
    }), 20000)
    expect(text).toMatch(/\bfailed\b/i)
    expect(text).not.toMatch(/\bpaused\b/i)
    expect(text).toMatch(/Planning/i)
    expectRoles(text)
    expectPrivate(text)
  })

  it('covers an incomplete milestone that is not finished, paused or failed', () => {
    const missingVerdict = summary(session({
      status: 'complete',
      updated: 95000,
      team: {
        leadId: PRIVATE.leadId, index: 0, role: 'Lead', brief: PRIVATE.brief, workflow: 'milestone',
        phaseTimes: clocks({planning: {elapsed: 4000}, workers: {elapsed: 6000}}),
      },
    }), roster({
      builder: {status: 'complete'}, verifier: {status: 'complete'}, reviewer: {status: 'stopped'},
    }), 120000)
    expect(missingVerdict).toMatch(/\bincomplete\b/i)
    expect(missingVerdict).not.toMatch(/\bfailed\b/i)

    const leftoverCheckpoint = summary(finishedLead({
      checkpoint: checkpoint('reviewing'),
      verdict: 'approved',
    }), roster({
      builder: {status: 'complete'}, verifier: {status: 'complete'}, reviewer: {status: 'complete'},
    }), 80000)
    expect(leftoverCheckpoint).toMatch(/\bincomplete\b/i)

    const stoppedWithoutCheckpoint = summary(session({
      status: 'stopped',
      team: {
        leadId: PRIVATE.leadId, index: 0, role: 'Lead', brief: PRIVATE.brief, workflow: 'milestone',
      },
    }), roster({builder: {status: 'stopped'}}), 9000)
    expect(stoppedWithoutCheckpoint).toMatch(/\bincomplete\b/i)
    expectPrivate(missingVerdict)
    expectPrivate(leftoverCheckpoint)
    expectPrivate(stoppedWithoutCheckpoint)
  })
})

describe('formatMilestoneSummary review, checks, retries and repairs', () => {
  it('includes retries and repairs without treating them as completion', () => {
    const text = summary(leadAt('repairing', {}, {
      repairs: 1,
      verdict: 'changes',
      checkpoint: checkpoint('repairing', {repairLimit: 1, retryLimit: 2, phaseTimes: clocks({
        repairing: {elapsed: 2000, started: 70000},
      })}),
    }), roster({
      builder: {
        status: 'running',
        team: {
          leadId: PRIVATE.leadId, index: 1, role: 'Builder', brief: PRIVATE.brief, workflow: 'milestone',
          repairs: 1, retries: 2, base: PRIVATE.worktree,
        },
      },
      verifier: {
        status: 'complete',
        team: {
          leadId: PRIVATE.leadId, index: 2, role: 'Verifier', brief: PRIVATE.brief, workflow: 'milestone',
          retries: 1, base: PRIVATE.worktree,
        },
      },
      reviewer: {status: 'complete'},
    }), 76000)
    expect(text).toMatch(/retr(y|ies)/i)
    expect(/\b3\b/.test(text) || (/\b2\b/.test(text) && /\b1\b/.test(text))).toBe(true)
    expect(text).toMatch(/repair/i)
    expect(text).toMatch(/\b1\b/)
    expect(text).toContain('Changes requested')
    expect(text).toMatch(/Reviewing/i)
    expect(text).toMatch(/\brunning\b/i)
    expectPrivate(text)
  })

  it('uses the contract review labels for pending, skipped, approved, changes and unverified', () => {
    const pending = summary(leadAt('reviewing'), roster({
      builder: {status: 'complete'}, verifier: {status: 'complete'}, reviewer: {status: 'running'},
    }), 45000)
    expect(pending).toContain('Review pending')
    expect(pending).not.toContain('Review approved')
    expect(pending).not.toContain('Review skipped')

    const skippedLead = finishedLead({verdict: 'unverified', reviewRevision: undefined})
    delete skippedLead.team!.reviewRevision
    const skipped = summary(skippedLead, roster({
      builder: {status: 'complete'}, verifier: {status: 'complete'}, reviewer: {status: 'stopped'},
    }), 30000)
    expect(skipped).toContain('Review skipped')
    expect(skipped).not.toContain('Review approved')

    const approved = summary(finishedLead(), roster({
      builder: {status: 'complete'}, verifier: {status: 'complete'}, reviewer: {status: 'complete'},
    }), 200000)
    expect(approved).toContain('Review approved')
    expect(approved).not.toContain('Changes requested')

    const changes = summary(finishedLead({verdict: 'changes', repairs: 1}), roster({
      builder: {status: 'complete'}, verifier: {status: 'complete'}, reviewer: {status: 'complete'},
    }), 200000)
    expect(changes).toContain('Changes requested')
    expect(changes).not.toContain('Review approved')

    const unverified = summary(finishedLead({verdict: 'unverified'}), roster({
      builder: {status: 'complete'}, verifier: {status: 'complete'}, reviewer: {status: 'complete'},
    }), 200000)
    expect(unverified).toContain('Review unverified')
    expect(unverified).not.toContain('Review approved')
    expect(unverified).not.toContain('Review skipped')
  })

  it('uses the contract check labels and never copies checkResult.summary', () => {
    const members = roster({
      builder: {status: 'complete'}, verifier: {status: 'complete'}, reviewer: {status: 'complete'},
    })
    const notRun = summary(finishedLead(), members, 200000)
    expect(notRun).toContain('Checks not run')
    expect(notRun).not.toContain('Checks passed')

    const passed = summary(finishedLead({
      checkResult: {status: 'passed', summary: PRIVATE.checkSummary},
    }), members, 200000)
    expect(passed).toContain('Checks passed')
    expect(passed).not.toContain(PRIVATE.checkSummary)

    const failed = summary(finishedLead({
      checkResult: {status: 'failed', summary: PRIVATE.checkSummary},
    }), members, 200000)
    expect(failed).toContain('Checks failed')
    expect(failed).not.toContain(PRIVATE.checkSummary)
    expect(failed).not.toContain('Checks passed')

    const unavailable = summary(finishedLead({
      checkResult: {status: 'unavailable', summary: PRIVATE.checkSummary},
    }), members, 200000)
    expect(unavailable).toContain('Checks unavailable')
    expect(unavailable).not.toContain(PRIVATE.checkSummary)
    expectPrivate(passed)
    expectPrivate(failed)
    expectPrivate(unavailable)
  })

  it('keeps review approval distinct from successful automated checks', () => {
    const members = roster({
      builder: {status: 'complete'}, verifier: {status: 'complete'}, reviewer: {status: 'complete'},
    })
    const approvedFailed = summary(finishedLead({
      verdict: 'approved',
      checkResult: {status: 'failed', summary: PRIVATE.checkSummary},
    }), members, 200000)
    expect(approvedFailed).toContain('Review approved')
    expect(approvedFailed).toContain('Checks failed')
    expect(approvedFailed).not.toContain('Checks passed')
    expect(approvedFailed).not.toContain('Review unverified')

    const passedUnverified = summary(finishedLead({
      verdict: 'unverified',
      checkResult: {status: 'passed', summary: PRIVATE.checkSummary},
    }), members, 200000)
    expect(passedUnverified).toContain('Checks passed')
    expect(passedUnverified).toContain('Review unverified')
    expect(passedUnverified).not.toContain('Review approved')
    expect(passedUnverified).not.toContain('Checks failed')
    expect(approvedFailed).not.toBe(passedUnverified)
    expectPrivate(approvedFailed)
    expectPrivate(passedUnverified)
  })
})

describe('formatMilestoneSummary missing information and privacy', () => {
  it('still formats when clocks, roles, verdict and checks are missing', () => {
    const lead = leadAt('reviewing', {updated: 1000}, {checkpoint: checkpoint('reviewing')})
    delete lead.team!.verdict
    delete lead.team!.checkResult
    delete lead.team!.phaseTimes
    delete lead.team!.checkpoint!.phaseTimes
    lead.team!.role = ''
    const members = roster({
      builder: {
        status: 'complete',
        team: {leadId: PRIVATE.leadId, index: 1, role: '', brief: PRIVATE.brief, workflow: 'milestone', base: PRIVATE.worktree},
      },
      verifier: {status: 'complete'},
      reviewer: {status: 'running'},
    })
    const text = summary(lead, members, 125000)
    expect(text).toMatch(/\brunning\b/i)
    expect(text).toContain('Review pending')
    expect(text).toContain('Checks not run')
    expect(text).toContain('Verifier')
    expect(text).toContain('Reviewer')
    expect(text).not.toContain(elapsedTime(1000, 125000))
    expect(text).not.toContain(PRIVATE.builderId)
    expect(text).not.toContain(PRIVATE.leadId)
    expectPrivate(text)
  })

  it('does not echo free-form role labels into team or retry details', () => {
    const member = worker(PRIVATE.verifierId, PRIVATE.prompt, 2)
    member.team!.retries = 1
    const text = summary(finishedLead(), [member, worker('t', 'Test Builder', 4)], 200000)
    expect(text).toContain('Test Builder')
    expectPrivate(text)
  })

  it('omits briefs, ids, absolute paths, prompts, credentials, logs and check summaries', () => {
    const lead = finishedLead({
      clarifying: true,
      clarifications: 1,
      checkResult: {status: 'failed', summary: PRIVATE.checkSummary + ' ' + PRIVATE.log + ' ' + PRIVATE.privateMarker},
      phaseTimes: clocks({planning: {elapsed: 1000}, workers: {elapsed: 2000}, reviewing: {elapsed: 3000}}),
    })
    lead.context = [PRIVATE.vault, PRIVATE.prompt, PRIVATE.credential]
    const members = roster({
      builder: {status: 'complete'},
      verifier: {status: 'complete'},
      reviewer: {
        status: 'complete',
        team: {
          leadId: PRIVATE.leadId, index: 3, role: 'Reviewer', brief: PRIVATE.brief + ' ' + PRIVATE.log + ' ' + PRIVATE.privateMarker,
          workflow: 'milestone', clarifying: true, base: PRIVATE.worktree, reviewRevision: PRIVATE.revision,
        },
      },
    })
    const text = summary(lead, members, 200000)
    expect(text).toContain('Review approved')
    expect(text).toContain('Checks failed')
    expectRoles(text)
    expectPrivate(text)
    expect(text).not.toContain(PRIVATE.log)
    expect(text).not.toContain(PRIVATE.prompt)
    expect(text).not.toContain(PRIVATE.credential)
    expect(text).not.toContain(PRIVATE.privateMarker)
    expect(text).not.toContain(PRIVATE.checkSummary)
  })
})
