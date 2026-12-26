import { it, expect } from 'vitest'
import { projectIndex, projectSummary, tuneStep } from '../apps/web/src/planAssist'
import { roadmapCommand } from '../apps/server/src/roadmaps'
const blank = { text: '', after: [], tests: false, checkpoint: false }
it('sizes work locally, suggests narrow file scope and excludes unsafe paths', () => {
  const index = projectIndex([
    'src/LoginForm.tsx',
    'src/login.spec.ts',
    '../LoginForm.tsx',
    '.env',
    'src/login-secret.ts',
    '/login.ts',
    'src/home.tsx',
  ])
  const simple = tuneStep(blank, 'Improve login form spacing', index)
  expect(simple).toMatchObject({
    direct: true,
    tests: false,
    guided: true,
    focus: ['src/LoginForm.tsx', 'src/login.spec.ts'],
  })
  expect(tuneStep(blank, 'Migrate the authentication API', index)).toMatchObject({
    tests: true,
    direct: false,
  })
  expect(tuneStep({ ...blank, tests: true }, 'Change spacing', index).tests).toBe(true)
  expect(projectSummary(['pnpm-lock.yaml', 'app/tsconfig.json'])).toEqual(['pnpm', 'TypeScript'])
})
it('keeps redirects revision gated with validated provider identifiers', () => {
  const redirect = {
    action: 'redirect',
    id: '8ccf8cb4-6fb5-47dd-a675-a124edd97fab',
    revision: 2,
    step: 1,
    text: 'Update docs',
    provider: 'grok',
    model: '',
    confirm: true,
  }
  expect(roadmapCommand.safeParse(redirect).success).toBe(true)
  for (const dangerous of [
    { step: 0 },
    { confirm: false },
    { model: '--flag' },
    { text: '' },
    { location: '/tmp' },
  ])
    expect(roadmapCommand.safeParse({ ...redirect, ...dangerous }).success).toBe(false)
})
