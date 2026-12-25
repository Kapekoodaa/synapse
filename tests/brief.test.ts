import { it, expect } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Fastify from 'fastify'
import { analyze, command, generate, readChecks, manual } from '../packages/shared/src/brief'
import { briefRoutes } from '../apps/server/src/briefs'
import { Store } from '../apps/server/src/store'
import { Conflict } from '../apps/server/src/files'
import { countdown } from '../apps/web/src/countdown'

it('preserves direct and focused requests and only recognizes commands at the start', () => {
  const raw = ' Fix a typo in the title. '
  expect(generate(raw, 'Auto', manual, 'codex')).toBe(raw)
  expect(generate(raw, 'Direct', manual, 'codex')).toBe(raw)
  expect(command('Discuss the phrase "plan first"')).toBeNull()
  expect(command('  PLAN FIRST: move /docs')).toEqual({ mode: 'Plan first', request: 'move /docs' })
  expect(command('Upgrade my prompt — test UI')?.mode).toBe('Enhance')
  expect(command('just build it, fix 42')?.mode).toBe('Just build it')
  expect(generate('How do we redesign this page?', 'Auto', manual, 'codex')).toContain('Do not modify')
})
it('bounds worker count, retains numeric constraints and extracts only final checks', () => {
  const text = 'Redesign UI and API for 42 records, measure performance, update docs and review privacy.'
  const info = analyze(text)
  expect(info.workers.map((w) => w.role)).toEqual(['Frontend', 'Backend', 'Performance', 'Verification'])
  expect(info.workers.every((w) => !w.writable && !w.provider)).toBe(true)
  const brief = generate(text, 'Goal', manual, 'grok')
  expect(brief.startsWith(text)).toBe(true)
  expect(readChecks(brief)).toHaveLength(6)
  expect(readChecks(brief + '\nnot a check')).toEqual([])
  expect(readChecks(brief + '\n## Acceptance checks\n- one\n- one')).toEqual(['one'])
  expect(readChecks(generate(text, 'Plan first', manual, 'codex'))).toHaveLength(2)
})
it('handles expired, unknown and multi-day reset windows', () => {
  const now = Date.parse('2026-01-01T00:00:00Z')
  expect(countdown('bad', now)).toBe('')
  expect(countdown('2025-12-30T00:00:00Z', now)).toBe('reset due')
  expect(countdown('2026-01-03T01:00:00Z', now)).toBe('resets in 2d 1h')
})
it('persists reviewed evidence, rejects stale writes and requests revalidation after a new turn', async () => {
  const home = await mkdtemp(join(tmpdir(), 'syn-brief-'))
  let store = new Store(home)
  const open = () => {
    const app = Fastify()
    app.setErrorHandler((err, _, reply) =>
      reply.code(err instanceof Conflict ? 409 : 400).send({ error: true }),
    )
    briefRoutes(app, store)
    return app
  }
  let app = open()
  try {
    const profile = '/api/profile/welcome'
    const save = { scope: 'override', previous: null, value: 'Use the project conventions.' }
    expect((await app.inject({ method: 'POST', url: profile, payload: save })).statusCode).toBe(200)
    expect((await app.inject({ method: 'POST', url: profile, payload: save })).statusCode).toBe(409)
    store.saveSession({
      id: 's',
      projectId: 'welcome',
      title: 'Review',
      provider: 'codex',
      status: 'complete',
      externalId: '',
      location: '',
      model: '',
      updated: 1,
      writable: false,
      context: [],
    })
    const first = store.append('s', 'user', generate('Review', 'Goal', manual, 'codex'))
    store.append('s', 'agent', 'Everything passed!')
    const url = '/api/checkpoint/s'
    expect((await app.inject({ url })).json().evidence).toEqual([''])
    expect((await app.inject({ url: '/api/progress/welcome' })).json()).toEqual({
      s: { verified: 0, total: 1 },
    })
    const payload = { version: 0, turn: first.id, evidence: ['Browser tests passed'] }
    expect((await app.inject({ method: 'POST', url, payload })).statusCode).toBe(200)
    expect((await app.inject({ method: 'POST', url, payload })).statusCode).toBe(409)
    await app.close()
    store.db.close()
    store = new Store(home)
    app = open()
    expect((await app.inject({ url: profile })).json().override).toBe(save.value)
    expect((await app.inject({ url })).json()).toMatchObject({ stale: false, evidence: payload.evidence })
    expect((await app.inject({ url: '/api/progress/welcome' })).json()).toEqual({
      s: { verified: 1, total: 1 },
    })
    store.append('s', 'user', 'Change the result')
    expect((await app.inject({ url })).json()).toMatchObject({ stale: true })
    expect((await app.inject({ url: '/api/progress/welcome' })).json()).toEqual({
      s: { verified: 0, total: 1 },
    })
    expect((await app.inject({ method: 'POST', url, payload: { ...payload, version: 1 } })).statusCode).toBe(
      409,
    )
  } finally {
    await app.close()
    store.db.close()
    await rm(home, { recursive: true, force: true })
  }
})
