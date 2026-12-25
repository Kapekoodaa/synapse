import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'
import { providers } from '../../../packages/shared/src/model'
import { MAX_BRIEF, MAX_ROLE, MAX_WORKERS, MIN_WORKERS } from '../../../packages/shared/src/team'
import { Conflict } from './files'

const ids = z.array(z.string().min(1).max(128)).max(50)
const prompt = z.string().max(40000)
const run = z.strictObject({
  prompt,
  selected: ids,
  provider: z.enum(providers).optional(),
  openCodeModel: z.string().max(128),
  milestone: z.literal(true).optional(),
  workers: z
    .array(z.strictObject({ role: z.string().max(MAX_ROLE), brief: z.string().max(MAX_BRIEF), provider: z.enum(providers).optional() }))
    .min(MIN_WORKERS)
    .max(MAX_WORKERS)
    .optional(),
})
const follow = z.strictObject({ prompt, context: ids.nullable() })
const input = z.strictObject({
  key: z
    .string()
    .max(400)
    .regex(/^synapse(?:\.run-draft\.|-followup:)[a-zA-Z0-9_:-]+$/),
  version: z.string().max(40),
  value: z.string().max(300000).nullable(),
})

// One local database connection owns the profile. No awaits between compare and write.
export function saveComposer(db: DatabaseSync, body: unknown) {
  const { key, version, value } = input.parse(body)
  const row = db.prepare('SELECT version FROM composers WHERE key=?').get(key)
  if ((row?.version ?? '') !== version) throw new Conflict('Draft changed in another window.')
  if (value === null) {
    db.prepare('DELETE FROM composers WHERE key=?').run(key)
    return { version: '' }
  }
  const schema = key.startsWith('synapse-followup:') ? follow : run
  const data = schema.parse(JSON.parse(value))
  const next = randomUUID()
  db.prepare('INSERT OR REPLACE INTO composers(key,version,value) VALUES(?,?,?)').run(
    key,
    next,
    JSON.stringify(data),
  )
  return { version: next }
}
