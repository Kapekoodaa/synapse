import { describe, expect, it } from 'vitest'
import { roadmapMemory } from '../apps/web/src/roadmapMemory'
import type { Roadmap } from '../packages/shared/src/roadmap'

const GOAL = 'Draft project memory'
const STEP_ONE = 'Write the helper'
const STEP_TWO = 'Cover the helper'
const FILE_A = 'src/memory.ts'
const FILE_B = 'tests/memory.test.ts'
const REPORT = 'NEUTRAL_MARKER_STEP_REPORT'
const CHECK_RAW = 'NEUTRAL_MARKER_RAW_CHECK_TEXT'
const MESSAGE = 'NEUTRAL_MARKER_ROADMAP_MESSAGE'
const SNAPSHOT = 'NEUTRAL_MARKER_SNAPSHOT_HEAD'
const LOCATION = '/tmp/NEUTRAL_MARKER_SNAPSHOT_LOCATION'
const LEAD = 'NEUTRAL_MARKER_LEAD_ID'
const MAP_ID = 'NEUTRAL_MARKER_MAP_ID'
const PROJECT = 'NEUTRAL_MARKER_PROJECT_ID'
const MODEL = 'NEUTRAL_MARKER_MODEL'
const BASE = '/tmp/NEUTRAL_MARKER_BASE'
const ABS_FILE = '/tmp/NEUTRAL_MARKER_ABS_FILE.ts'
const WIN_FILE = 'C:\\tmp\\NEUTRAL_MARKER_WIN_FILE.ts'
const TRAVEL_FILE = '../NEUTRAL_MARKER_TRAVEL_FILE.ts'
const NESTED_TRAVEL = 'src/../../NEUTRAL_MARKER_NESTED_TRAVEL.ts'

type Step = Roadmap['steps'][number]
type Status = Roadmap['status']
type StepState = Step['state']

function step(text: string, extra: Partial<Step> = {}): Step {
  return {
    text,
    after: [],
    tests: false,
    checkpoint: false,
    state: 'integrated',
    files: [FILE_A],
    report: REPORT,
    leadId: LEAD,
    ...extra,
  }
}

function map(partial: Partial<Roadmap> = {}): Roadmap {
  return {
    id: MAP_ID,
    projectId: PROJECT,
    base: BASE,
    created: 1,
    updated: 2,
    status: 'ready',
    message: MESSAGE,
    goal: GOAL,
    steps: [step(STEP_ONE), step(STEP_TWO, { files: [FILE_B, FILE_A] })],
    tokens: 424242,
    elapsed: 987654,
    revision: 3,
    provider: 'codex',
    model: MODEL,
    capacity: 2,
    runChecks: true,
    checks: CHECK_RAW,
    autoApply: false,
    repairLimit: 0,
    tokenBudget: 0,
    runtimeMinutes: 3,
    snapshot: { id: 'snap', head: SNAPSHOT, location: LOCATION },
    ...partial,
  }
}

function memory(partial: Partial<Roadmap> = {}): string {
  const text = roadmapMemory(map(partial))
  expect(text).toEqual(expect.any(String))
  return text
}

function expectBound(text: string) {
  expect(text.length).toBeLessThanOrEqual(2000)
}

function expectPrivate(text: string) {
  for (const value of [
    REPORT,
    CHECK_RAW,
    MESSAGE,
    SNAPSHOT,
    LOCATION,
    LEAD,
    MAP_ID,
    PROJECT,
    MODEL,
    BASE,
    ABS_FILE,
    WIN_FILE,
    TRAVEL_FILE,
    NESTED_TRAVEL,
    '424242',
    '987654',
  ]) {
    expect(text).not.toContain(value)
  }
  expect(text).not.toMatch(/\/tmp\/|[A-Za-z]:\\/)
}

function expectMarkdown(text: string) {
  expect(text.trim().length).toBeGreaterThan(0)
  expectBound(text)
  expect(text).toMatch(/^#\s+\S/m)
  expect(text).toContain(GOAL)
  expect(text).toMatch(/1\.\s+/)
  expect(text).toContain(STEP_ONE)
  expect(text).toContain(STEP_TWO)
  expect(text).toContain(FILE_A)
  expect(text).toContain(FILE_B)
  expectPrivate(text)
}

describe('roadmapMemory eligibility', () => {
  it('returns markdown for ready and applied maps whose steps are all integrated', () => {
    const ready = memory({ status: 'ready' })
    const applied = memory({ status: 'applied' })
    expectMarkdown(ready)
    expectMarkdown(applied)
    expect(ready).not.toBe(applied)
    expect(ready).toMatch(/pending application/i)
    expect(applied).toMatch(/\bapplied\b/i)
    expect(applied).not.toMatch(/pending application/i)
  })

  it('returns an empty string for statuses other than ready or applied', () => {
    for (const status of ['running', 'paused', 'cancelled'] as Status[]) {
      expect(roadmapMemory(map({ status }))).toBe('')
    }
  })

  it('returns an empty string unless every step is integrated', () => {
    for (const state of ['pending', 'running', 'approved', 'blocked'] as StepState[]) {
      expect(roadmapMemory(map({ steps: [step(STEP_ONE), step(STEP_TWO, { state })] }))).toBe('')
      expect(
        roadmapMemory(map({ status: 'applied', steps: [step(STEP_ONE, { state }), step(STEP_TWO)] })),
      ).toBe('')
    }
  })
})

describe('roadmapMemory verification and omitted fields', () => {
  it('derives verification only from runChecks and checks presence', () => {
    const skipped = memory({ runChecks: false, checks: undefined })
    const missing = memory({ runChecks: true, checks: undefined })
    const present = memory({ runChecks: true, checks: CHECK_RAW })
    const leftover = memory({ runChecks: false, checks: CHECK_RAW })
    expectMarkdown(skipped)
    expectMarkdown(missing)
    expectMarkdown(present)
    expectMarkdown(leftover)
    expect(skipped).not.toBe(missing)
    expect(missing).not.toBe(present)
    expect(skipped).not.toBe(present)
    for (const text of [skipped, missing, present, leftover]) {
      expect(text).toMatch(/verif|check/i)
      expect(text).not.toContain(CHECK_RAW)
    }
  })

  it('still formats when optional files, checks and snapshot fields are omitted', () => {
    const bare = map({
      runChecks: false,
      snapshot: undefined,
      steps: [step(STEP_ONE, { files: undefined, report: undefined, leadId: undefined })],
    })
    delete bare.checks
    const text = roadmapMemory(bare)
    expect(text).toEqual(expect.any(String))
    expect(text.trim().length).toBeGreaterThan(0)
    expectBound(text)
    expect(text).toContain(GOAL)
    expect(text).toContain(STEP_ONE)
    expect(text).not.toContain(FILE_A)
    expectPrivate(text)
  })
})

describe('roadmapMemory text, files and size', () => {
  it('collapses whitespace in the goal and step text', () => {
    const text = memory({
      goal: '  Draft   project\nmemory  ',
      steps: [step('  Write   the\thelper  '), step('Cover\n\nthe helper', { files: [FILE_B] })],
    })
    expectMarkdown(text)
    expect(text).toContain('Draft project memory')
    expect(text).toContain('Write the helper')
    expect(text).toContain('Cover the helper')
    expect(text).not.toContain('Draft   project')
    expect(text).not.toContain('Write   the')
  })

  it('lists unique relative files and skips absolute or traversal paths', () => {
    const text = memory({
      steps: [
        step(STEP_ONE, { files: [FILE_A, FILE_A, ABS_FILE, TRAVEL_FILE, FILE_B] }),
        step(STEP_TWO, { files: [FILE_B, WIN_FILE, NESTED_TRAVEL, FILE_A] }),
      ],
    })
    expectMarkdown(text)
    expect(text.split(FILE_A).length - 1).toBe(1)
    expect(text.split(FILE_B).length - 1).toBe(1)
    expect(text).not.toContain('NEUTRAL_MARKER_ABS_FILE')
    expect(text).not.toContain('NEUTRAL_MARKER_WIN_FILE')
    expect(text).not.toContain('NEUTRAL_MARKER_TRAVEL_FILE')
    expect(text).not.toContain('NEUTRAL_MARKER_NESTED_TRAVEL')
  })

  it('keeps markdown within 2000 characters for long goals, steps and file lists', () => {
    const files = Array.from({ length: 40 }, (_, index) => 'src/generated/file-' + index + '-memory.ts')
    const text = memory({
      goal: 'Long goal ' + 'word '.repeat(80),
      steps: [
        step('Step one ' + 'detail '.repeat(80), { files }),
        step('Step two ' + 'detail '.repeat(80), {
          files: files.map((file) => file.replace('file-', 'other-')),
        }),
      ],
    })
    expect(text.trim().length).toBeGreaterThan(0)
    expectBound(text)
    expect(text).toMatch(/pending application/i)
    expectPrivate(text)
  })

  it('does not mutate the roadmap and stays deterministic', () => {
    const input = map()
    const snapshot = structuredClone(input)
    const first = roadmapMemory(input)
    const second = roadmapMemory(structuredClone(input))
    expect(input).toEqual(snapshot)
    expect(first).toBe(second)
    expectMarkdown(first)
  })
})
