import { it, expect } from 'vitest'
import { roleRouting } from '../apps/server/src/roleRouting'
import { prepareMilestone, restoreMilestone } from '../apps/server/src/milestones'

it('allows only known roles, providers and safe model identifiers', () => {
  const valid = { provider: 'codex', model: 'test-model' }
  expect(roleRouting.parse({ Reviewer: valid })).toEqual({ Reviewer: valid })
  expect(roleRouting.safeParse({ Director: valid }).success).toBe(false)
  expect(roleRouting.safeParse({ Lead: { ...valid, provider: 'unknown' } }).success).toBe(false)
  expect(roleRouting.safeParse({ Lead: { ...valid, writable: true } }).success).toBe(false)
  for (const model of ['--allow', 'one two', 'a\nb', 'x'.repeat(129)]) {
    expect(roleRouting.safeParse({ Reviewer: { ...valid, model } }).success).toBe(false)
  }
})

it('preserves independent test writer routing and refuses modified sessions', () => {
  const project = {
    id: 'p',
    root: '/project',
    name: 'P',
    remote: '',
    remotePath: '',
    vault: '',
    description: '',
  }
  const { lead, workers } = prepareMilestone(
    {
      projectId: 'p',
      provider: 'grok',
      model: '',
      prompt: 'Goal',
      context: [],
      allowEdits: true,
      autoRepair: true,
      parallelTests: true,
      routing: {
        Lead: { provider: 'codex', model: '' },
        'Test Builder': { provider: 'opencode', model: 'lab/test' },
      },
    },
    project,
    [],
  )
  lead.status = 'stopped'
  const restored = restoreMilestone(lead, project, 'Goal', [], [])
  expect(restored.workers[0].session.provider).toBe('grok')
  expect(restored.workers[3].session).toMatchObject({
    provider: 'opencode',
    model: 'lab/test',
    writable: true,
  })
  const verifier = workers[1].session
  verifier.status = 'complete'
  verifier.model = 'altered'
  expect(() => restoreMilestone(lead, project, 'Goal', [], [verifier])).toThrow('team changed')
})
