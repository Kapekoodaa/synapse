import { expect, it } from 'vitest'
import { parseThreads } from '../apps/server/src/discover'

const dir = '/work/demo'
const older = '11111111-1111-4111-8111-111111111111'
const live = '22222222-2222-4222-8222-222222222222'
const idle = '33333333-3333-4333-8333-333333333333'

it('parses Codex threads for the exact directory only', () => {
  const threads = parseThreads('codex', dir, [
    { id: older, cwd: dir, updatedAt: 10, name: 'Old api_key=synthetic-secret', status: { type: 'notLoaded' } },
    { id: live, cwd: dir, updatedAt: 30, name: 'Live', status: { type: 'active' } },
    { id: idle, cwd: dir, updatedAt: 20, name: 'Idle', status: { type: 'idle' }, ephemeral: false },
    { id: older, cwd: dir, updatedAt: 10, name: 'Old api_key=synthetic-secret', status: { type: 'notLoaded' } },
    { id: 'bad', cwd: dir, updatedAt: 50, name: 'Malformed', status: { type: 'idle' } },
    { id: '44444444-4444-4444-8444-444444444444', cwd: '/work/other', updatedAt: 60, name: 'Other', status: { type: 'idle' } },
    { id: '55555555-5555-4555-8555-555555555555', cwd: '/work/demo-extra', updatedAt: 70, name: 'Sibling', status: { type: 'idle' } },
    { id: '66666666-6666-4666-8666-666666666666', cwd: '/work/demo/nested', updatedAt: 80, name: 'Nested', status: { type: 'idle' } },
    { id: '77777777-7777-4777-8777-777777777777', cwd: dir, updatedAt: 90, name: 'Temp', status: { type: 'active' }, ephemeral: true },
  ])
  expect(threads).toEqual([
    { externalId: live, title: 'Live', updated: 30000, active: true },
    { externalId: idle, title: 'Idle', updated: 20000, active: false },
    { externalId: older, title: 'Old api_key=[redacted]', updated: 10000, active: false },
  ])
})

it('parses OpenCode threads for the exact directory only', () => {
  const threads = parseThreads('opencode', dir, [
    { id: 'ses_old', title: 'Old password=synthetic-secret', directory: dir, updated: 1000 },
    { id: 'ses_new', title: 'New', directory: dir, updated: 3000 },
    { id: 'ses_old', title: 'Old password=synthetic-secret', directory: dir, updated: 1000 },
    { id: 'bad', title: 'Malformed', directory: dir, updated: 5000 },
    { id: 'ses_', title: 'Empty', directory: dir, updated: 5100 },
    { id: 'ses_other', title: 'Other', directory: '/work/other', updated: 6000 },
    { id: 'ses_sib', title: 'Sibling', directory: '/work/demo-extra', updated: 7000 },
    { id: 'ses_nest', title: 'Nested', directory: '/work/demo/nested', updated: 8000 },
  ])
  expect(threads).toEqual([
    { externalId: 'ses_new', title: 'New', updated: 3000, active: false },
    { externalId: 'ses_old', title: 'Old password=[redacted]', updated: 1000, active: false },
  ])
})

it('returns an empty list when there are no matching rows', () => {
  expect(parseThreads('codex', dir, [])).toEqual([])
  expect(parseThreads('opencode', dir, [])).toEqual([])
})
