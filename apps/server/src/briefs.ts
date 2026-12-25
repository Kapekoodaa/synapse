import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { manual, readChecks } from '../../../packages/shared/src/brief'
import { active } from '../../../packages/shared/src/model'
import { Conflict } from './files'
import { redact } from './redact'
import type { Store } from './store'

export function briefRoutes(app: FastifyInstance, store: Store) {
  const db = store.db
  const project = (id: string) => store.project(id).id
  function profile(id: string) {
    const get = (key: string) => db.prepare('SELECT value FROM settings WHERE key=?').get(key)?.value
    const global = String(get('engineer') ?? manual)
    const override = get('engineer:' + project(id))
    return { global, override: override === undefined ? null : String(override) }
  }
  app.get<{ Params: { id: string } }>('/api/profile/:id', (req) => profile(req.params.id))
  app.post<{ Params: { id: string } }>('/api/profile/:id', (req) => {
    const { scope, previous, value } = z
      .strictObject({
        scope: z.enum(['global', 'override']),
        previous: z.string().nullable(),
        value: z.string().max(4000).nullable(),
      })
      .parse(req.body)
    const id = project(req.params.id)
    if (profile(id)[scope] !== previous)
      throw new Conflict('Instructions changed in another window. Reopen to review them.')
    const key = scope === 'global' ? 'engineer' : 'engineer:' + id
    if (value === null) db.prepare('DELETE FROM settings WHERE key=?').run(key)
    else db.prepare('INSERT OR REPLACE INTO settings VALUES(?,?)').run(key, value)
    return profile(id)
  })

  function checkpoint(id: string) {
    const session = store.session(id)
    const first = db
      .prepare("SELECT text FROM events WHERE sessionId=? AND type='user' ORDER BY id LIMIT 1")
      .get(id)
    const checks = readChecks(String(first?.text ?? ''))
    const last = Number(
      db.prepare("SELECT max(id) AS turn FROM events WHERE sessionId=? AND type='user'").get(id)?.turn ?? 0,
    )
    const row = db.prepare('SELECT * FROM checkpoints WHERE session=?').get(id)
    const evidence: string[] = row ? JSON.parse(String(row.evidence)) : []
    return {
      session,
      checks,
      turn: last,
      version: Number(row?.version ?? 0),
      stale: !!row && row.turn !== last,
      evidence: checks.map((_, i) => evidence[i] ?? ''),
    }
  }
  function snapshot(id: string) {
    const { session, ...value } = checkpoint(id)
    return value
  }
  app.get<{ Params: { id: string } }>('/api/progress/:id', (req) => {
    const key = project(req.params.id)
    const rows = db
      .prepare(
        `SELECT c.session,c.turn,c.evidence,
      (SELECT max(id) FROM events WHERE sessionId=c.session AND type='user') AS latest
      FROM checkpoints c JOIN sessions s ON s.id=c.session
      WHERE json_extract(s.data,'$.projectId')=? AND coalesce(json_extract(s.data,'$.team.index'),0)=0`,
      )
      .all(key)
    return Object.fromEntries(
      rows.map((row) => {
        const evidence: string[] = JSON.parse(String(row.evidence))
        return [
          row.session,
          { total: evidence.length, verified: row.latest === row.turn ? evidence.filter(Boolean).length : 0 },
        ]
      }),
    )
  })
  app.get<{ Params: { id: string } }>('/api/checkpoint/:id', (req) => snapshot(req.params.id))
  app.post<{ Params: { id: string } }>('/api/checkpoint/:id', (req) => {
    const id = req.params.id
    const { version, turn, evidence } = z
      .strictObject({
        version: z.number().int(),
        turn: z.number().int(),
        evidence: z.array(z.string().max(800)).max(12),
      })
      .parse(req.body)
    const current = checkpoint(id)
    if (
      active(current.session) ||
      current.turn !== turn ||
      current.version !== version ||
      !current.checks.length ||
      current.checks.length !== evidence.length
    )
      throw new Conflict('The session or checkpoint changed. Reopen the session before saving.')
    db.prepare('INSERT OR REPLACE INTO checkpoints(session,version,turn,evidence) VALUES(?,?,?,?)').run(
      id,
      version + 1,
      turn,
      JSON.stringify(evidence.map((s) => redact(s.trim()))),
    )
    return snapshot(id)
  })
}
