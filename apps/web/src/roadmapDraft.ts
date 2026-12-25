import type { RoadmapStep } from '../../../packages/shared/src/roadmap'

const MIN_STEPS = 1
const MAX_STEPS = 24
const MAX_TEXT = 4000
const REQUIRED_KEYS = ['text', 'after', 'tests', 'checkpoint'] as const

function fail(message: string): never {
  throw new Error(message)
}

function normalizeNewlines(text: string): string {
  return text.replace(/\r\n/g, '\n').replace(/\r/g, '\n')
}

function unwrapDraft(text: string): string {
  const source = normalizeNewlines(text).trim()
  if (!source) fail('Roadmap draft is empty.')
  if (!source.startsWith('```')) return source

  const lines = source.split('\n')
  const open = lines[0]?.trim() ?? ''
  if (open !== '```' && open !== '```json') {
    fail('Roadmap draft must be a JSON array or one unlabeled or json code fence.')
  }
  if (lines.length < 2 || (lines[lines.length - 1]?.trim() ?? '') !== '```') {
    fail('Roadmap draft must be one closed JSON code fence.')
  }

  const bodyLines = lines.slice(1, -1)
  if (bodyLines.some((line) => line.trim().startsWith('```'))) {
    fail('Roadmap draft must contain only one JSON code fence.')
  }

  const body = bodyLines.join('\n').trim()
  if (!body) fail('Roadmap draft fence is empty.')
  return body
}

function parseJson(payload: string): unknown {
  try {
    return JSON.parse(payload) as unknown
  } catch {
    fail('Roadmap draft is not valid JSON.')
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function hasExactStepKeys(value: Record<string, unknown>): boolean {
  const keys = Object.keys(value)
  if (keys.length !== REQUIRED_KEYS.length) return false
  return REQUIRED_KEYS.every((key) => Object.hasOwn(value, key))
}

function parseAfter(value: unknown, step: number): number[] {
  if (!Array.isArray(value)) {
    fail(`Step ${step} after must be an array of earlier step numbers.`)
  }

  const seen = new Set<number>()
  const after: number[] = []
  for (const item of value) {
    if (typeof item !== 'number' || !Number.isInteger(item) || item < 1 || item >= step || seen.has(item)) {
      fail(`Step ${step} dependencies must be unique positive step numbers earlier than step ${step}.`)
    }
    seen.add(item)
    after.push(item)
  }
  return after
}

function parseStep(value: unknown, step: number): RoadmapStep {
  if (!isPlainObject(value) || !hasExactStepKeys(value)) {
    fail(`Step ${step} must be an object with exactly text, after, tests, and checkpoint.`)
  }
  if (typeof value.text !== 'string') {
    fail(`Step ${step} text must be a string.`)
  }

  const text = value.text.trim()
  if (text.length < 1 || text.length > MAX_TEXT) {
    fail(`Step ${step} text must be 1 to 4000 characters after trimming.`)
  }
  if (typeof value.tests !== 'boolean' || typeof value.checkpoint !== 'boolean') {
    fail(`Step ${step} tests and checkpoint must be boolean.`)
  }

  return {
    text,
    after: parseAfter(value.after, step),
    tests: value.tests,
    checkpoint: value.checkpoint,
  }
}

export function parseRoadmapDraft(text: string): RoadmapStep[] {
  if (typeof text !== 'string') fail('Roadmap draft must be text.')

  const parsed = parseJson(unwrapDraft(text))
  if (!Array.isArray(parsed)) fail('Roadmap draft must be a JSON array of steps.')
  if (parsed.length < MIN_STEPS || parsed.length > MAX_STEPS) {
    fail('Roadmap draft must contain between 1 and 24 steps.')
  }
  return parsed.map((step, index) => parseStep(step, index + 1))
}
