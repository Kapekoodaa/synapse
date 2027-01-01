import { creationBrief } from '../packages/shared/src/roadmap'
import { expect, it } from 'vitest'
import { TurnReservations } from '../apps/server/src/dispatch'

it('reserves room for review, summary and other live turns in the same run', () => {
  const turns = new TurnReservations()
  const writer = turns.acquire('run', 120000, 300000, 'Builder')
  expect(writer.available).toBe(72000)
  expect(() => turns.acquire('run', 120000, 300000, 'Test Builder')).toThrow(/headroom/)
  const other = turns.acquire('other', 120000, 300000, 'Builder')
  expect(other.available).toBe(72000)
  writer.release()
  writer.release()
  expect(turns.acquire('run', 48000, 300000, 'Reviewer').available).toBe(32000)
  expect(() => turns.acquire('run', 47999, 300000, 'Lead')).toThrow(/headroom/)
  expect(() => turns.acquire('last', 15000, 250000, 'Lead')).toThrow(/headroom/)
})
it('narrows only explicit file creation requests', () => {
  expect(creationBrief('Create only `src/one.ts` and tests/a.ts')).toBe(true)
  for (const text of ['Create only ../file.ts', 'Update a.ts. Create only src/b.ts', 'Create only the UI'])
    expect(creationBrief(text)).toBe(false)
})

it('waits for other turns, checks the actual new balance and honors cancellation', async () => {
  const turns = new TurnReservations()
  const abort = new AbortController()
  let balance = 120000
  const writer = await turns.reserve('run', () => balance, 300000, 'Builder', abort.signal)
  const next = turns.reserve('run', () => balance, 300000, 'Test Builder', abort.signal)
  balance = 100000
  writer.release()
  const ticket = await next
  expect(ticket.available).toBe(52000)
  const blocked = turns.reserve('run', () => balance, 300000, 'Builder', abort.signal)
  abort.abort()
  await expect(blocked).rejects.toMatchObject({ name: 'AbortError' })
  ticket.release()
  await expect(
    turns.reserve('run', () => 30000, 300000, 'Reviewer', new AbortController().signal),
  ).rejects.toThrow(/headroom/)
})
