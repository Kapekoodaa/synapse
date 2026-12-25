import { it, expect, vi } from 'vitest'
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { Balancer, chooseAccount } from '../apps/server/src/balancer'

it('keeps the device secret and authorization token out of browser responses', async () => {
  const fetcher = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ deviceCode: 'test-device'.repeat(4), userCode: 'TEST-ONLY' }))
    .mockResolvedValueOnce(Response.json({ status: 'pending' }))
    .mockResolvedValueOnce(Response.json({ status: 'approved', accessToken: 'test-access' }))
    .mockResolvedValueOnce(Response.json({ accounts: [] }))
  vi.stubGlobal('fetch', fetcher)
  try {
    const b = new Balancer()
    expect(await b.authorize(false)).toEqual({
      url: 'https://codex.4ivg.xyz/console/authorize?code=TEST-ONLY',
    })
    await expect(b.authorize(true)).rejects.toThrow('Waiting')
    expect(await b.authorize(true)).toEqual({ connected: true })
    expect(await b.list()).toEqual({
      accounts: [],
      server: 'https://codex.4ivg.xyz',
      mode: 'direct',
      preferred: null,
    })
    expect(fetcher.mock.calls.at(-1)?.[1].headers.Authorization).toBe('Bearer test-access')
    await expect(b.authorize(true)).rejects.toThrow('Start a new')
  } finally {
    vi.unstubAllGlobals()
  }
})

const row = (id: string, primary: number | null, secondary: number | null) => ({
  accountId: id,
  displayName: id,
  status: 'active',
  planType: 'plus',
  primaryRemainingPercent: primary,
  secondaryRemainingPercent: secondary,
})
it('honors preference until either window is low and excludes paused or depleted accounts', () => {
  const rows = [
    row('A', 80, 11),
    row('B', 40, 60),
    row('C', 0, 100),
    { ...row('D', 95, 100), status: 'paused' },
  ]
  expect(chooseAccount(rows, 'A').accountId).toBe('A')
  expect(chooseAccount([row('A',80,10),...rows.slice(1)],'A').accountId).toBe('B')
  expect(chooseAccount([{...row('unknown',100,100),primaryRemainingPercent:null,secondaryRemainingPercent:null},row('known',32,65)],null).accountId).toBe('known')
  expect(chooseAccount(rows, null).accountId).toBe('B')
  expect(() => chooseAccount(rows.slice(2), null)).toThrow('No eligible')
})

it('ranks measured quota without treating unknown windows as full', () => {
  expect(chooseAccount([row('partial', 95, null), row('known', 80, 70)], null).accountId).toBe('known')
  expect(chooseAccount([row('partial', null, 90), row('low', 10, 95)], 'low').accountId).toBe('partial')
  expect(chooseAccount([row('full', 40, 60), row('partial', null, 90)], null).accountId).toBe('full')
  expect(chooseAccount([row('partial', null, 90), row('low', 4, 90)], null).accountId).toBe('partial')
  expect(chooseAccount([row('unknown', null, null), row('low', 4, 90)], null).accountId).toBe('low')
  expect(chooseAccount([row('unknown', null, null), row('partial', 80, null)], null).accountId).toBe(
    'partial',
  )
  expect(chooseAccount([row('pinned', 4, 90), row('partial', null, 90)], 'pinned').accountId).toBe(
    'partial',
  )
  expect(chooseAccount([row('pinned', 80, 11), row('better', 40, 90)], 'pinned').accountId).toBe('pinned')
  expect(chooseAccount([row('pinned', null, 90), row('full', 40, 60)], 'pinned').accountId).toBe('pinned')
  expect(chooseAccount([row('pinned', 5, 90), row('full', 40, 60)], 'pinned').accountId).toBe('full')
  expect(chooseAccount([row('pinned', null, null), row('full', 40, 60)], 'pinned').accountId).toBe('full')
  expect(chooseAccount([row('ready', 12, 40), { ...row('paused', 95, 100), status: 'paused' }], null).accountId).toBe(
    'ready',
  )
  expect(() => chooseAccount([row('empty', 0, null), row('gone', null, 0)], null)).toThrow('No eligible')
  expect(chooseAccount([{ ...row('busy', 9, 20), status: 'in_use' }], null).accountId).toBe('busy')
})

it('routes at turn boundaries and releases each lease even after provider failure', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'synapse-pool-'))
  const config = join(folder, 'config.json')
  let quota = 80
  const calls: string[] = []
  const server = createServer(async (req, res) => {
    if (req.headers.authorization !== 'Bearer fixture') {
      res.writeHead(401).end()
      return
    }
    if (req.url === '/api/cli/accounts') {
      res.end(
        JSON.stringify({
          accounts: [{ ...row('first', quota, 70), email: 'private' }, row('second', 90, 90)],
        }),
      )
      return
    }
    if (req.method === 'DELETE') {
      calls.push('close')
      res.writeHead(204).end()
      return
    }
    let data = ''
    for await (const part of req) data += part
    calls.push(JSON.parse(data).accountId)
    res.end(JSON.stringify({ sessionId: 'test', apiKey: 'ephemeral' }))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  try {
    const address = server.address()
    if (!address || typeof address === 'string') throw Error()
    const base = `http://127.0.0.1:${address.port}`
    await writeFile(config, JSON.stringify({ server: base, access_token: 'fixture' }), { mode: 0o600 })
    const pool = new Balancer(config)
    expect(JSON.stringify(await pool.list())).not.toMatch(/private|fixture|ephemeral/)
    await pool.select('preferred', 'first')
    await pool.run(async (route) => {
      expect(route?.base).toBe(base + '/backend-api/codex')
    })
    quota = 5
    await expect(
      pool.run(async () => {
        throw Error('interrupted')
      }),
    ).rejects.toThrow('interrupted')
    await pool.select('direct', null)
    await pool.run(async (route) => {
      expect(route).toBeUndefined()
    })
    expect(calls).toEqual(['first', 'close', 'second', 'close'])
  } finally {
    server.close()
    await rm(folder, { recursive: true, force: true })
  }
})
