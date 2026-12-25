import { readFile, stat } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import { z } from 'zod'

const quota = z.number().min(0).max(100).nullish()
const accounts = z.object({
  accounts: z.array(
    z.object({
      accountId: z.string().min(1),
      displayName: z.string(),
      planType: z.string(),
      status: z.string(),
      primaryRemainingPercent: quota,
      secondaryRemainingPercent: quota,
      resetAtPrimary: z.string().nullish(),
      resetAtSecondary: z.string().nullish(),
    }),
  ),
})
type Account = z.infer<typeof accounts>['accounts'][number]
const lease = z.object({ sessionId: z.string().regex(/^[\w-]+$/), apiKey: z.string().min(1) })
export type Route = { base: string; key: string }
const known = (row: Account) =>
  [row.primaryRemainingPercent, row.secondaryRemainingPercent].filter(
    (value): value is number => value != null,
  )
const remaining = (row: Account) => {
  const values = known(row)
  return values.length ? Math.min(...values) : null
}
const measured = (row: Account) =>
  row.primaryRemainingPercent != null && row.secondaryRemainingPercent != null
const rank = (row: Account) => {
  const left = remaining(row)
  if (left == null) return 0
  if (left <= 10) return 1
  return measured(row) ? 3 : 2
}
const healthier = (a: Account, b: Account) =>
  rank(a) - rank(b) ||
  (remaining(a) ?? -1) - (remaining(b) ?? -1) ||
  Number(measured(a)) - Number(measured(b))

export function chooseAccount(rows: Account[], preferred: string | null) {
  const ready = rows.filter((row) => {
    const left = remaining(row)
    return ['active', 'ready', 'in_use'].includes(row.status.toLowerCase()) && (left == null || left > 0)
  })
  const pinned = ready.find((row) => row.accountId === preferred)
  const best = ready.sort((a, b) => healthier(b, a))[0]
  if (!best) throw new Error('No eligible Codex LB account. Check quotas in Settings.')
  return pinned && ((remaining(pinned) ?? 0) > 10 || healthier(best, pinned) <= 0) ? pinned : best
}

// Only the desktop operator can configure the server. Never accept a URL or
// credentials from a workspace, note, provider, or browser request.
export class Balancer {
  private mode: 'direct' | 'auto' | 'preferred' = 'direct'
  private preferred: string | null = null
  private origin = ''
  private device = ''
  private access = ''
  private readonly host = 'https://codex.4ivg.xyz'
  get routing() {
    return this.mode
  }
  get configured() {
    return !!(this.file || this.access)
  }
  constructor(private file = process.env.SYNAPSE_CLB_CONFIG) {}

  async authorize(check: boolean) {
    const pending = this.device
    if (check && !pending) throw new Error('Start a new sign-in.')
    const response = await fetch(this.host + '/api/cli/device' + (check ? '/token' : ''), {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(8000),
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(check ? { deviceCode: pending } : { clientName: 'Synapse desktop' }),
    })
    if (!response.ok) throw new Error('Codex LB sign-in is unavailable.')
    const data = await response.json()
    if (!check) {
      const { deviceCode, userCode } = z
        .object({ deviceCode: z.string().min(24), userCode: z.string().min(4).max(32) })
        .parse(data)
      this.device = deviceCode
      return { url: this.host + '/console/authorize?code=' + encodeURIComponent(userCode) }
    }
    if (pending !== this.device) throw new Error('A newer sign-in is waiting.')
    if (data.status === 'pending') throw new Error('Waiting for approval in your browser.')
    if (data.status !== 'approved' || typeof data.accessToken !== 'string' || !data.accessToken)
      throw new Error('Start a new sign-in.')
    this.device = ''
    this.access = data.accessToken
    await this.select('direct', null)
    return { connected: true }
  }

  private async connect() {
    let server: string, token: string
    if (this.access) {
      server = this.host
      token = this.access
    } else
      try {
        if (!this.file) throw Error()
        if (!isAbsolute(this.file)) throw Error()
        const meta = await stat(this.file)
        if (!meta.isFile() || meta.size > 65536 || (process.platform !== 'win32' && meta.mode & 0o077))
          throw Error()
        const config = JSON.parse(await readFile(this.file, 'utf8'))
        const url = new URL(config.server)
        if (
          url.username ||
          url.password ||
          url.pathname !== '/' ||
          url.search ||
          url.hash ||
          !(
            url.protocol === 'https:' ||
            (url.protocol === 'http:' && ['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname))
          )
        )
          throw Error()
        if (typeof config.access_token !== 'string' || !config.access_token) throw Error()
        server = url.origin
        token = config.access_token
      } catch {
        throw new Error('Connect your Codex LB account to view available quota.')
      }
    const request = async (path: string, method = 'GET', body?: unknown) => {
      try {
        const response = await fetch(server + '/api/cli/' + path, {
          method,
          redirect: 'error',
          signal: AbortSignal.timeout(8000),
          headers: {
            Authorization: 'Bearer ' + token,
            ...(body ? { 'Content-Type': 'application/json' } : {}),
          },
          body: body ? JSON.stringify(body) : undefined,
        })
        if (!response.ok) throw Error()
        return method === 'DELETE' || path.endsWith('/heartbeat') ? null : await response.json()
      } catch {
        throw new Error('Codex LB unavailable. Check your Console login and connection.')
      }
    }
    return { server, request }
  }

  async list() {
    const { server, request } = await this.connect()
    const rows = accounts.parse(await request('accounts')).accounts
    return { server, mode: this.mode, preferred: this.preferred, accounts: rows }
  }
  async select(mode: 'direct' | 'auto' | 'preferred', id: string | null) {
    if (mode !== 'direct') {
      const data = await this.list()
      if (mode === 'preferred' && !data.accounts.some((a) => a.accountId === id))
        throw new Error('Unknown Codex LB account.')
      this.origin = data.server
    }
    this.mode = mode
    this.preferred = mode === 'preferred' ? id : null
    return { mode, preferred: this.preferred }
  }
  async run(start: (route?: Route) => Promise<void>) {
    if (this.mode === 'direct') return start()
    const { origin, preferred } = this
    const { server, request } = await this.connect()
    if (server !== origin) throw new Error('Codex LB server changed. Reconnect in Settings.')
    const rows = accounts.parse(await request('accounts')).accounts
    const selected = chooseAccount(rows, preferred)
    const session = lease.parse(
      await request('sessions', 'POST', { name: 'Synapse', accountId: selected.accountId }),
    )
    const path = 'sessions/' + session.sessionId
    const timer = setInterval(() => void request(path + '/heartbeat', 'POST', {}).catch(() => {}), 30000)
    try {
      await start({ base: server + '/backend-api/codex', key: session.apiKey })
    } finally {
      clearInterval(timer)
      await request(path, 'DELETE').catch(() => {})
    }
  }
}
