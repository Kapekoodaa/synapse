import {roleRouting} from './roleRouting'
import {milestoneLimits} from './milestoneLimits'
import { createHash, randomBytes } from 'node:crypto'
import { chmodSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join, resolve, sep } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'
import type { Project, Provider, Session, Status, TeamMember } from '../../../packages/shared/src/model'
import {tools} from '../../../packages/shared/src/verification'
import { assignmentIssue, MAX_BRIEF, MAX_ROLE, MAX_WORKERS } from '../../../packages/shared/src/team'
import { portableChangedPath } from './sessionPaths'
import type { Store } from './store'

import { MAX_FILE, MAX_TOTAL, MAX_FILES } from './files'
const PROVIDERS: Provider[] = ['codex', 'grok', 'opencode']
const STATUSES: Status[] = ['running', 'waiting', 'complete', 'error', 'stopped', 'disconnected', 'linked']
const TEAM_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const TEAM_SHA = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/
const phases = z.enum(['preparing', 'planning', 'workers', 'reviewing', 'repairing', 'synthesizing'])
const digest = z.string().regex(/^[0-9a-f]{64}$/)
const phaseClock = z.strictObject({
  started: z.number().int().positive().optional(),
  elapsed: z.number().int().nonnegative().optional(),
})
const phaseTimes = z.strictObject({
  preparing: phaseClock.optional(),
  planning: phaseClock.optional(),
  workers: phaseClock.optional(),
  reviewing: phaseClock.optional(),
  repairing: phaseClock.optional(),
  synthesizing: phaseClock.optional(),
})
const milestone = z.strictObject({
  workflow: z.literal('milestone'),
  roadmap: z.strictObject({
    direct:z.boolean().optional(), namedCreation:z.boolean().optional(),
    id:z.uuid(),step:z.number().int().min(1).max(24),
    checksToRun:z.array(z.enum(Object.keys(tools) as [keyof typeof tools,...(keyof typeof tools)[]])).max(Object.keys(tools).length).optional(),
    custom:z.string().max(300).optional(),
    snapshot:z.strictObject({id:z.uuid(),head:z.string().regex(TEAM_SHA)}).optional(),
  }).optional(),
  retries: z.number().int().min(0).max(2).optional(),
  tokenBudget: milestoneLimits.shape.tokenBudget,
  toolStalled: z.boolean().optional(),
  restartUsage: z.array(z.number().int().nonnegative().nullable()).optional(),
  priorTokens: z.number().int().nonnegative().optional(),
  repairs: z.number().int().min(0).max(5).optional(),
  reviewRevision: digest.optional(),
  reviewProgress: z.strictObject({part:z.number().int().min(1).max(8),total:z.number().int().min(1).max(8)}).optional(),
  clarifications: z.number().int().nonnegative().optional(),
  checkResult: z.strictObject({status:z.enum(['passed','failed','unavailable']),summary:z.string().max(800)}).optional(),
  reviewPart: z.number().int().min(0).max(7).optional(),
  clarifying: z.boolean().optional(),
  verdict: z.enum(['approved','changes','unverified']).optional(),
  phaseTimes: phaseTimes.optional(),
  checkpoint: z.strictObject({
    routing: roleRouting.optional(),
    phaseTimes: phaseTimes.optional(),
    checkSummary: z.string().max(800).optional(),
    step: phases, ...milestoneLimits.shape, commit:z.string().regex(TEAM_SHA).optional(), goalHash:digest,
    references:z.array(z.strictObject({path:z.string().max(500), revision:digest})).max(50),
  }).optional(),
})
const TEAM_KEYS = new Set(['leadId', 'index', 'role', 'brief', 'base', 'phase', 'pendingAssignments', 'initialContext'])

type FileHash = { path: string; sha256: string }
type Manifest = { version: 1; kind: 'synapse-profile-backup'; created: number; sourceFolder: string; files: FileHash[]; skipped: string[] }

function sha(data: Buffer | string): string { return createHash('sha256').update(data).digest('hex') }
function fail(message: string): never { throw new Error(message) }
function rec(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) fail('Invalid backup record.')
  return value as Record<string, unknown>
}
function stat(path: string) {
  try { return lstatSync(path) } catch (err) {
    if (typeof err === 'object' && err !== null && 'code' in err && (err as { code: unknown }).code === 'ENOENT') return null
    throw err
  }
}
function inside(root: string, full: string): void {
  const base = resolve(root)
  const resolved = resolve(full)
  const prefix = base.endsWith(sep) ? base : base + sep
  if (resolved !== base && !resolved.startsWith(prefix)) fail(`Path escapes root: ${full}`)
}
function safe(path: string): string {
  if (!path || path.includes('\0') || path.includes('\\') || path.startsWith('/') || /^[A-Za-z]:/.test(path)) fail(`Invalid path: ${path}`)
  if (path.split('/').some((part) => part.length === 0 || part === '.' || part === '..')) fail(`Invalid path: ${path}`)
  return path
}
function nativeAbsolute(path: string): boolean {
  if (!path || path.includes('\0') || !isAbsolute(path)) return false
  if (process.platform === 'win32') {
    return /^[A-Za-z]:[\\/]/.test(path) || path.startsWith('\\\\') || path.startsWith('//')
  }
  return path.startsWith('/')
}
function under(path: string, folder: string): boolean {
  if (!nativeAbsolute(path) || !nativeAbsolute(folder)) return false
  const resolved = resolve(path)
  const root = resolve(folder)
  return resolved === root || resolved.startsWith(root.endsWith(sep) ? root : root + sep)
}
function remap(path: string, from: string, to: string): string {
  if (!under(path, from)) return path
  const resolved = resolve(path)
  const root = resolve(from)
  return resolved === root ? to : join(to, resolved.slice(root.endsWith(sep) ? root.length : root.length + 1))
}
function write(path: string, data: Buffer | string): void {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
  writeFileSync(path, data, {mode:0o600,flag:"wx"})
}
function active(status: string): boolean { return status === 'running' || status === 'waiting' }

function collect(vault: string, projectId: string): { notes: { path: string; body: Buffer }[]; skipped: string[] } {
  const root = stat(vault)
  if (root === null || root.isSymbolicLink() || !root.isDirectory()) fail(`Unavailable source vault: ${projectId}`)
  const notes: { path: string; body: Buffer }[] = []
  const skipped: string[] = []
  let total = 0
  const walk = (dir: string, prefix: string): void => {
    let names: string[]
    try { names = readdirSync(dir) } catch { fail(`Unreadable notes: ${projectId}:${prefix || '.'}`) }
    for (const name of names.sort()) {
      const rel = prefix === '' ? name : `${prefix}/${name}`
      const current = stat(join(dir, name))
      if (current === null) fail(`Unreadable notes: ${projectId}:${rel}`)
      if (current.isSymbolicLink()) { skipped.push(`${projectId}:${rel}`); continue }
      if (current.isDirectory()) {
        if (name.startsWith('.') || name === 'node_modules') { skipped.push(`${projectId}:${rel}/`); continue }
        walk(join(dir, name), rel)
        continue
      }
      if (!current.isFile() || name.startsWith('.') || !name.toLowerCase().endsWith('.md')) { skipped.push(`${projectId}:${rel}`); continue }
      if (notes.length >= MAX_FILES || current.size > MAX_FILE || total + current.size > MAX_TOTAL) fail(`Note limit exceeded: ${projectId}:${rel}`)
      let body: Buffer
      try { body = readFileSync(join(dir, name)) } catch { fail(`Unreadable notes: ${projectId}:${rel}`) }
      if (body.length > MAX_FILE || total + body.length > MAX_TOTAL) fail(`Note limit exceeded: ${projectId}:${rel}`)
      try { new TextDecoder('utf-8', { fatal: true }).decode(body) } catch { fail(`Unreadable notes: ${projectId}:${rel}`) }
      notes.push({ path: safe(rel), body })
      total += body.length
    }
  }
  walk(vault, '')
  return { notes, skipped }
}

function readManifest(backup: string): Manifest {
  let parsed: unknown
  try { parsed = JSON.parse(readFileSync(join(backup, 'manifest.json'), 'utf8')) } catch { fail('Backup manifest is unreadable.') }
  const raw = rec(parsed)
  if (raw.version !== 1 || raw.kind !== 'synapse-profile-backup') fail('Backup is untrusted or uses an unsupported version.')
  if (typeof raw.sourceFolder !== 'string' || typeof raw.created !== 'number' || !Array.isArray(raw.files) || !Array.isArray(raw.skipped)) fail('Backup manifest is invalid.')
  const files: FileHash[] = raw.files.map((item) => {
    const row = rec(item)
    if (typeof row.path !== 'string' || typeof row.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(row.sha256)) fail('Backup file list is invalid.')
    return { path: safe(row.path), sha256: row.sha256 }
  })
  const skipped = raw.skipped.map((item) => { if (typeof item !== 'string') fail('Backup skip list is invalid.'); return item })
  return { version: 1, kind: 'synapse-profile-backup', created: raw.created, sourceFolder: raw.sourceFolder, files, skipped }
}

function walkBackup(root: string, prefix: string, found: string[]): void {
  const dir = prefix === '' ? root : join(root, prefix)
  const current = lstatSync(dir)
  if (current.isSymbolicLink() || !current.isDirectory()) fail(`Invalid backup directory: ${prefix || '.'}`)
  for (const name of readdirSync(dir).sort()) {
    const rel = safe(prefix === '' ? name : `${prefix}/${name}`)
    const full = join(root, rel)
    inside(root, full)
    const entry = lstatSync(full)
    if (entry.isSymbolicLink()) fail(`Backup contains a symlink: ${rel}`)
    if (entry.isDirectory()) walkBackup(root, rel, found)
    else if (entry.isFile()) found.push(rel)
    else fail(`Backup contains an unsupported entry: ${rel}`)
  }
}

function parseProject(data: string): Project {
  const p = rec(JSON.parse(data) as unknown)
  if (typeof p.id !== 'string' || typeof p.name !== 'string' || typeof p.root !== 'string' || typeof p.vault !== 'string' || typeof p.description !== 'string' || typeof p.remote !== 'string' || typeof p.remotePath !== 'string') fail('Backup project record is invalid.')
  return { id: p.id, name: p.name, root: p.root, vault: p.vault, description: p.description, remote: p.remote, remotePath: p.remotePath }
}

function optionalFlag(value: unknown): boolean | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'boolean') fail('Backup session record is invalid.')
  return value
}

function teamUuid(value: unknown): string {
  if (typeof value !== 'string' || !TEAM_UUID.test(value)) fail('Backup session record is invalid.')
  return value
}

function parseTeam(value: unknown, sessionId: string, writable: boolean): TeamMember | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'object' || value === null || Array.isArray(value)) fail('Backup session record is invalid.')
  const team = value as Record<string, unknown>
  const extra = Object.entries(team).filter(([key]) => !TEAM_KEYS.has(key))
  const parsed = extra.length ? milestone.safeParse(Object.fromEntries(extra)) : undefined
  if (parsed && !parsed.success) fail('Backup milestone record is invalid.')
  const fields = parsed?.data
  const leadId = teamUuid(team.leadId)
  if (!TEAM_UUID.test(sessionId)) fail('Backup session record is invalid.')
  if (typeof team.index !== 'number' || !Number.isInteger(team.index) || team.index < 0 || team.index > MAX_WORKERS) {
    fail('Backup session record is invalid.')
  }
  if (typeof team.role !== 'string' || typeof team.brief !== 'string') fail('Backup session record is invalid.')
  if (team.phase !== undefined && !phases.safeParse(team.phase).success) {
    fail('Backup session record is invalid.')
  }
  if (team.base !== undefined && (typeof team.base !== 'string' || !TEAM_SHA.test(team.base))) {
    fail('Backup session record is invalid.')
  }
  if (team.index === 0) {
    if (writable || sessionId !== leadId || team.role !== 'Lead' || team.brief !== '' || team.base !== undefined) {
      fail('Backup session record is invalid.')
    }
    const lead: TeamMember = { leadId, index: 0, role: 'Lead', brief: '', ...fields }
    if (team.initialContext !== undefined) {
      if (!Array.isArray(team.initialContext) || team.initialContext.length > 50) fail('Backup team context is invalid.')
      lead.initialContext = team.initialContext.map((id: unknown) => {
        if (typeof id !== 'string' || !id || id.length > 128) fail('Backup team context is invalid.')
        return id
      })
    }
    if (team.pendingAssignments !== undefined) {
      if (!Array.isArray(team.pendingAssignments) || team.pendingAssignments.length > MAX_WORKERS) fail('Backup assignments are invalid.')
      lead.pendingAssignments = team.pendingAssignments.map(value => {
        const draft = rec(value)
        if (typeof draft.role !== 'string' || typeof draft.brief !== 'string' ||
          Object.keys(draft).some(k=>!['role','brief','provider'].includes(k)) ||
          (draft.provider !== undefined && !PROVIDERS.includes(draft.provider as Provider))) fail('Backup assignments are invalid.')
        return { role: draft.role, brief: draft.brief, ...(draft.provider ? {provider:draft.provider as Provider} : {}) }
      })
      if (assignmentIssue(lead.pendingAssignments)) fail('Backup assignments are invalid.')
    }
    return lead
  }
  if (team.initialContext !== undefined || team.pendingAssignments !== undefined || team.phase !== undefined || leadId === sessionId) {
    fail('Backup session record is invalid.')
  }
  const role = team.role
  const brief = team.brief
  if (!role.trim() || role.length > MAX_ROLE || /[\x00-\x1f\x7f]/.test(role) || role.trim().toLowerCase() === 'lead') {
    fail('Backup session record is invalid.')
  }
  if (!brief.trim() || brief.length > MAX_BRIEF || brief.includes('\0')) fail('Backup session record is invalid.')
  if ((team.base !== undefined) !== writable) fail('Backup session record is invalid.')
  if (fields?.checkpoint || fields?.verdict || fields?.phaseTimes || fields?.tokenBudget) fail('Backup milestone record is invalid.')
  const member: TeamMember = { leadId, index: team.index, role, brief, ...fields }
  if (typeof team.base === 'string') member.base = team.base
  return member
}

function parseSession(data: string): Session {
  const s = rec(JSON.parse(data) as unknown)
  if (typeof s.id !== 'string' || typeof s.projectId !== 'string' || typeof s.title !== 'string' || typeof s.model !== 'string' || typeof s.externalId !== 'string' || typeof s.updated !== 'number' || typeof s.writable !== 'boolean' || typeof s.location !== 'string' || !Array.isArray(s.context)) fail('Backup session record is invalid.')
  if (typeof s.provider !== 'string' || !PROVIDERS.includes(s.provider as Provider)) fail('Backup session record is invalid.')
  if (typeof s.status !== 'string' || !STATUSES.includes(s.status as Status)) fail('Backup session record is invalid.')
  const context = s.context.map((item) => { if (typeof item !== 'string') fail('Backup session record is invalid.'); return item })
  let changedFiles: string[] | undefined
  if (s.changedFiles !== undefined) {
    if (!Array.isArray(s.changedFiles) || s.changedFiles.length > 300) fail('Backup file history is invalid.')
    changedFiles = s.changedFiles.map((file: unknown) => {
      if (typeof file !== 'string') fail('Backup file history is invalid.')
      const portable = portableChangedPath(file)
      if (!portable) fail('Backup file history is invalid.')
      return portable
    })
  }
  const session: Session = { changedFiles, id: s.id, projectId: s.projectId, title: s.title, provider: s.provider as Provider, model: s.model, externalId: s.externalId, status: s.status as Status, context, updated: s.updated, writable: s.writable, location: s.location }
  if (s.usage !== undefined) {
    const {scope, inputTokens, outputTokens, cachedInputTokens, costUsd} = rec(s.usage)
    if ((scope !== 'turn' && scope !== 'thread') ||
        typeof inputTokens !== 'number' || !Number.isSafeInteger(inputTokens) || inputTokens < 0 ||
        (cachedInputTokens !== undefined && (typeof cachedInputTokens !== 'number' || !Number.isSafeInteger(cachedInputTokens) ||
          cachedInputTokens < 0 || cachedInputTokens > inputTokens)) ||
        typeof outputTokens !== 'number' || !Number.isSafeInteger(outputTokens) || outputTokens < 0 ||
        (costUsd !== undefined && (typeof costUsd !== 'number' || !Number.isFinite(costUsd) || costUsd <= 0))) {
      fail('Backup usage data is invalid.')
    }
    session.usage = {scope, inputTokens, outputTokens, ...(cachedInputTokens === undefined ? {} : {cachedInputTokens}), ...(costUsd === undefined ? {} : {costUsd})}
  }
  const pinned = optionalFlag(s.pinned)
  const archived = optionalFlag(s.archived)
  if (pinned !== undefined) session.pinned = pinned
  if (archived !== undefined) session.archived = archived
  const team = parseTeam(s.team, s.id, s.writable)
  if (team) session.team = team
  return session
}

function rowText(row: unknown): string {
  return String(rec(row).data)
}

export function backupProfile(store: Store): string {
  if (store.sessions().some((session) => active(session.status))) fail('Cannot back up while a session is active.')
  const folder = resolve(store.folder)
  const backups = join(folder, 'backups')
  const existing = stat(backups)
  if (existing?.isSymbolicLink() || (existing !== null && !existing.isDirectory())) fail('Backups path is not a private directory.')
  mkdirSync(backups, { recursive: true, mode: 0o700 })
  chmodSync(backups, 0o700)
  const id = `${new Date().toISOString().replaceAll(':', '').replaceAll('.', '')}-${randomBytes(8).toString('hex')}`
  const tmp = join(backups, `.tmp-${id}`)
  const dest = join(backups, id)
  mkdirSync(tmp, { mode: 0o700 })
  try {
    for(const project of store.projects()) store.refresh(project)
    const dbPath = join(tmp, 'synapse.db')
    store.db.exec(`VACUUM INTO '${dbPath.replaceAll("'", "''")}'`)
    // Windows can spell the profile with a short (8.3) name while Git
    // worktrees use the native long path. Normalize only the backup copy,
    // from the trusted live profile. Restore still requires an exact match.
    if (process.platform === 'win32') {
      const native = realpathSync.native(folder)
      const copy = new DatabaseSync(dbPath)
      try {
        const update = copy.prepare('UPDATE sessions SET data=? WHERE id=?')
        for (const session of store.sessions()) {
          if (!session.team?.base || !TEAM_UUID.test(session.id)) continue
          const expected = join(native, 'worktrees', session.id.toLowerCase())
          if (isAbsolute(session.location) && resolve(session.location).toLowerCase() === expected.toLowerCase()) {
            const location = join(folder, 'worktrees', session.id)
            if (location !== session.location) update.run(JSON.stringify({...session, location}), session.id)
          }
        }
      } finally { copy.close() }
    }
    chmodSync(dbPath, 0o600)
    const files: FileHash[] = [{ path: 'synapse.db', sha256: sha(readFileSync(dbPath)) }]
    const skipped: string[] = []
    for (const project of store.projects()) {
      const collected = collect(project.vault, project.id)
      skipped.push(...collected.skipped)
      for (const note of collected.notes) {
        const rel = `notes/${safe(project.id)}/${note.path}`
        const out = join(tmp, rel)
        inside(tmp, out)
        write(out, note.body)
        files.push({ path: rel, sha256: sha(note.body) })
      }
    }
    const manifest: Manifest = { version: 1, kind: 'synapse-profile-backup', created: Date.now(), sourceFolder: folder, files, skipped }
    write(join(tmp, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`)
    chmodSync(tmp, 0o700)
    if (stat(dest) !== null) fail('Backup destination already exists.')
    renameSync(tmp, dest)
    return dest
  } catch (err) {
    rmSync(tmp, { recursive: true, force: true })
    throw err
  }
}

export function restoreProfile(backup: string, target: string): void {
  const source = resolve(backup)
  const dest = resolve(target)
  const sourceStat = stat(source)
  if (sourceStat === null || sourceStat.isSymbolicLink() || !sourceStat.isDirectory()) fail('Backup path is not a directory.')
  if (stat(dest) !== null) fail('Restore target already exists.')
  const found: string[] = []
  walkBackup(source, '', found)
  const manifest = readManifest(source)
  const listed = new Set(manifest.files.map((file) => file.path))
  if (!listed.has('synapse.db') || !found.includes('manifest.json')) fail('Backup is missing required files.')
  for (const path of found) {
    if (path !== 'manifest.json' && !listed.has(path)) fail(`Unexpected file in backup: ${path}`)
  }
  for (const file of manifest.files) {
    if (file.path === 'manifest.json') fail('Backup file list is invalid.')
    const full = join(source, file.path)
    inside(source, full)
    const entry = stat(full)
    if (entry === null || entry.isSymbolicLink() || !entry.isFile()) fail(`Missing backup file: ${file.path}`)
    if (sha(readFileSync(full)) !== file.sha256) fail(`Checksum mismatch: ${file.path}`)
    if (file.path !== 'synapse.db' && !file.path.startsWith('notes/')) fail(`Unexpected backup payload: ${file.path}`)
    if (file.path.startsWith('notes/')) {
      const rest = file.path.slice('notes/'.length)
      const slash = rest.indexOf('/')
      if (slash <= 0) fail(`Invalid note path: ${file.path}`)
      safe(rest.slice(0, slash))
      const notePath = safe(rest.slice(slash + 1))
      if (!notePath.toLowerCase().endsWith('.md')) fail(`Invalid note path: ${file.path}`)
    }
  }
  mkdirSync(dirname(dest), { recursive: true, mode: 0o700 })
  const tmp = join(dirname(dest), `.restore-${randomBytes(8).toString('hex')}`)
  mkdirSync(tmp, { mode: 0o700 })
  try {
    write(join(tmp, 'synapse.db'), readFileSync(join(source, 'synapse.db')))
    const db = new DatabaseSync(join(tmp, 'synapse.db'))
    try {
      const projects = db.prepare('SELECT data FROM projects').all().map((row) => parseProject(rowText(row)))
      for (const project of projects) {
        safe(project.id)
        const managed = under(project.root, manifest.sourceFolder)
        const liveRoot = managed ? remap(project.root, manifest.sourceFolder, dest) : project.root
        const liveVault = join(dest, 'projects', project.id, 'Notes')
        const writeVault = join(tmp, 'projects', project.id, 'Notes')
        mkdirSync(writeVault, { recursive: true, mode: 0o700 })
        if (managed) mkdirSync(remap(project.root, manifest.sourceFolder, tmp), { recursive: true, mode: 0o700 })
        const prefix = `notes/${project.id}/`
        for (const file of manifest.files) {
          if (!file.path.startsWith(prefix)) continue
          const notePath = file.path.slice(prefix.length)
          const out = join(writeVault, notePath)
          inside(writeVault, out)
          if (stat(out) !== null) fail(`Refusing to overwrite restored note: ${notePath}`)
          write(out, readFileSync(join(source, file.path)))
        }
        db.prepare('UPDATE projects SET data=? WHERE id=?').run(JSON.stringify({ ...project, root: liveRoot, vault: liveVault }), project.id)
      }
      // A portable backup does not include detached Git worktrees. Keep team
      // transcripts, but never import executable plans or old Apply permissions.
      db.exec('DROP TABLE IF EXISTS roadmaps; DROP TABLE IF EXISTS roadmapEvidence')
      for (const row of db.prepare('SELECT data FROM sessions').all()) {
        const raw = rec(JSON.parse(rowText(row)) as unknown)
        const session = parseSession(rowText(row))
        if (session.team?.base) {
          const sourceWorktree = join(manifest.sourceFolder, 'worktrees', session.id)
          if (!isAbsolute(session.location) || resolve(session.location) !== resolve(sourceWorktree)) {
            fail('Backup session record is invalid.')
          }
        }
        const location = isAbsolute(session.location) ? remap(session.location, manifest.sourceFolder, dest) : session.location
        const filesChanged = JSON.stringify(session.changedFiles ?? null) !== JSON.stringify(raw.changedFiles ?? null)
        const teamChanged = JSON.stringify(session.team ?? null) !== JSON.stringify(raw.team ?? null)
        if (location !== session.location || filesChanged || teamChanged || session.usage) {
          db.prepare('UPDATE sessions SET data=? WHERE id=?').run(JSON.stringify({ ...session, location }), session.id)
        }
      }
    } finally {
      db.close()
    }
    chmodSync(tmp, 0o700)
    if (stat(dest) !== null) fail('Restore target already exists.')
    renameSync(tmp, dest)
  } catch (err) {
    rmSync(tmp, { recursive: true, force: true })
    throw err
  }
}
