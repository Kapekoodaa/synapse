import { describe, expect, it } from 'vitest'
import { parseRoadmapDraft } from '../apps/web/src/roadmapDraft'
import type { RoadmapStep } from '../packages/shared/src/roadmap'

const MARKER = 'NEUTRAL_MARKER_ROADMAP_DRAFT'
const POLLUTED = 'roadmapDraftPolluted'

const step = (text: string, after: number[] = [], tests = false, checkpoint = false): RoadmapStep => ({
  text,
  after,
  tests,
  checkpoint,
})

const encode = (value: unknown) => JSON.stringify(value)

const fence = (body: string, info = 'json') => '```' + info + '\n' + body + '\n```'

const marked = (text = MARKER, after: number[] = []): RoadmapStep => step(text, after)

function expectRejected(input: string, leaked: readonly string[] = [MARKER]) {
  let caught: unknown
  try {
    parseRoadmapDraft(input)
  } catch (error) {
    caught = error
  }
  expect(caught).toBeInstanceOf(Error)
  const message = (caught as Error).message
  expect(message.trim().length).toBeGreaterThan(0)
  for (const part of leaked) {
    if (part.length > 0) expect(message).not.toContain(part)
  }
}

function twentyFour(): RoadmapStep[] {
  return Array.from({ length: 24 }, (_, index) =>
    step('Step ' + (index + 1), index === 0 ? [] : [index], index % 2 === 0, index === 23),
  )
}

describe('parseRoadmapDraft valid drafts', () => {
  it('accepts a one-step plain JSON array', () => {
    const draft = [step('Write the parser', [], true, false)]
    expect(parseRoadmapDraft(encode(draft))).toEqual(draft)
  })

  it('accepts 24 steps with earlier dependencies', () => {
    const draft = twentyFour()
    expect(parseRoadmapDraft(encode(draft))).toEqual(draft)
  })

  it('accepts a json fence and an unlabeled fence', () => {
    const draft = [step('Plan the work', [], false, true), step('Check the work', [1], true, false)]
    expect(parseRoadmapDraft(fence(encode(draft), 'json'))).toEqual(draft)
    expect(parseRoadmapDraft(fence(encode(draft), ''))).toEqual(draft)
  })

  it('accepts a 24-step json fence', () => {
    const draft = twentyFour()
    expect(parseRoadmapDraft(fence(encode(draft)))).toEqual(draft)
  })

  it('trims a plain array and a fenced draft', () => {
    const draft = [step('Keep the trimmed draft')]
    expect(parseRoadmapDraft('\n  ' + encode(draft) + '  \n')).toEqual(draft)
    expect(parseRoadmapDraft('\n' + fence(encode(draft)) + '\n')).toEqual(draft)
  })

  it('trims step text and keeps a 4000-character value', () => {
    const padded = [{ text: '  Build the parser  ', after: [], tests: false, checkpoint: true }]
    expect(parseRoadmapDraft(encode(padded))).toEqual([step('Build the parser', [], false, true)])

    const max = 'a'.repeat(4000)
    expect(
      parseRoadmapDraft(encode([{ text: '  ' + max + '  ', after: [], tests: true, checkpoint: false }])),
    ).toEqual([step(max, [], true, false)])
  })

  it('accepts empty after lists and unique earlier dependencies', () => {
    const draft = [step('Start', []), step('Follow', [1], true, false), step('Join', [2, 1], false, true)]
    expect(parseRoadmapDraft(encode(draft))).toEqual(draft)
  })

  it('returns only the contract keys and stays pure', () => {
    const input = encode([{ text: '  Review notes  ', after: [], tests: true, checkpoint: false }])
    const first = parseRoadmapDraft(input)
    const second = parseRoadmapDraft(input)
    expect(first).toEqual([step('Review notes', [], true, false)])
    expect(second).toEqual(first)
    expect(Object.keys(first[0]!).sort()).toEqual(['after', 'checkpoint', 'tests', 'text'])
  })
})

describe('parseRoadmapDraft unsafe or malformed drafts', () => {
  it('rejects invalid JSON without echoing the fixture', () => {
    expectRejected('[{"text":"' + MARKER + '",')
    expectRejected(MARKER + ' is not json')
    expectRejected('[{"text":"' + MARKER + '","after":[],"tests":false,"checkpoint":false,}]')
  })

  it('rejects wrappers instead of a plain array', () => {
    expectRejected(encode({ steps: [marked()] }))
    expectRejected(encode({ roadmap: [marked()] }))
    expectRejected(encode({ text: MARKER, after: [], tests: false, checkpoint: false }))
    expectRejected(encode(MARKER))
    expectRejected('null')
  })

  it('rejects extra keys and missing keys', () => {
    expectRejected(encode([{ ...marked(), done: true }]))
    expectRejected(encode([{ ...marked(), id: 1 }]))
    expectRejected(encode([{ text: MARKER, after: [], tests: false }]))
    expectRejected(encode([{ text: MARKER, after: [], checkpoint: false }]))
    expectRejected(encode([{ after: [], tests: false, checkpoint: false }]))
  })

  it('rejects prototype keys and does not pollute Object.prototype', () => {
    const proto =
      '[{"text":"' +
      MARKER +
      '","after":[],"tests":false,"checkpoint":false,"__proto__":{"' +
      POLLUTED +
      '":true}}]'
    const ctor =
      '[{"text":"' +
      MARKER +
      '","after":[],"tests":false,"checkpoint":false,"constructor":{"prototype":{"' +
      POLLUTED +
      '":true}}}]'
    const named =
      '[{"text":"' +
      MARKER +
      '","after":[],"tests":false,"checkpoint":false,"prototype":{"' +
      POLLUTED +
      '":true}}]'
    expectRejected(proto)
    expectRejected(ctor)
    expectRejected(named)
    expect((Object.prototype as Record<string, unknown>)[POLLUTED]).toBeUndefined()
    expect(Object.hasOwn(Object.prototype, POLLUTED)).toBe(false)
  })

  it('rejects 0 or 25 steps', () => {
    expectRejected('[]', [])
    expectRejected(
      encode(Array.from({ length: 25 }, (_, index) => marked('Step ' + (index + 1) + ' ' + MARKER))),
    )
  })

  it('rejects blank or 4001-character text', () => {
    expectRejected(encode([{ text: '   ', after: [], tests: false, checkpoint: false }, marked(MARKER, [1])]))
    expectRejected(encode([{ text: '', after: [], tests: false, checkpoint: false }, marked(MARKER, [1])]))
    const tooLong = MARKER + 'x'.repeat(4001 - MARKER.length)
    expect(tooLong.length).toBe(4001)
    expectRejected(encode([marked(tooLong)]), [MARKER, tooLong])
    const paddedOverflow = '  ' + 'b'.repeat(4001) + '  '
    expectRejected(encode([{ text: paddedOverflow, after: [], tests: false, checkpoint: false }]), [
      'b'.repeat(32),
    ])
  })

  it('rejects nonboolean flags', () => {
    expectRejected(encode([{ text: MARKER, after: [], tests: 'true', checkpoint: false }]))
    expectRejected(encode([{ text: MARKER, after: [], tests: 1, checkpoint: false }]))
    expectRejected(encode([{ text: MARKER, after: [], tests: false, checkpoint: 'false' }]))
    expectRejected(encode([{ text: MARKER, after: [], tests: false, checkpoint: 0 }]))
    expectRejected(encode([{ text: MARKER, after: [], tests: null, checkpoint: false }]))
  })

  it('rejects duplicate, zero, self, forward, and noninteger after values', () => {
    const first = marked()
    expectRejected(encode([first, marked(MARKER, [1, 1])]))
    expectRejected(encode([first, marked(MARKER, [0])]))
    expectRejected(encode([marked(MARKER, [1])]))
    expectRejected(encode([first, marked(MARKER, [2])]))
    expectRejected(encode([first, marked(MARKER, [3])]))
    expectRejected(encode([first, { text: MARKER, after: [1.5], tests: false, checkpoint: false }]))
    expectRejected(encode([first, { text: MARKER, after: ['1'], tests: false, checkpoint: false }]))
    expectRejected(encode([first, { text: MARKER, after: [-1], tests: false, checkpoint: false }]))
    expectRejected(encode([first, { text: MARKER, after: 1, tests: false, checkpoint: false }]))
  })

  it('rejects extra fences or surrounding prose', () => {
    const body = encode([marked()])
    expectRejected('Here is a draft:\n' + fence(body))
    expectRejected(fence(body) + '\nPlease review this.')
    expectRejected(fence(body) + '\n' + fence(encode([step('Second')])))
    expectRejected(fence(body, 'javascript'))
    expectRejected('```json\n' + body)
    expectRejected(body + '\n' + fence(body))
  })

  it('throws an Error whose message omits fixture input', () => {
    const fixtures = [
      encode({ note: MARKER, steps: [marked()] }),
      encode([{ ...marked(), extra: MARKER }]),
      '```json\n' + encode([marked()]) + '\n```\n' + MARKER,
      MARKER + '{',
    ]
    for (const input of fixtures) {
      expectRejected(input, [MARKER, input])
    }
  })
})
