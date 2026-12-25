import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { runCli } from '../apps/server/src/cli'
import { runCodex } from '../apps/server/src/codex'
import type { GitInfo } from '../apps/server/src/git'
import { serve } from '../apps/server/src/server'
import { applyTeamChanges, inspectApply, reviewRevision } from '../apps/server/src/teamApply'
import type { Assignment, Job, Project, Session, Snapshot, Status } from '../packages/shared/src/model'
import { initialWorkers } from '../packages/shared/src/team'
import { createDirectoryLink, createFileSymlink, dirSymlinksSupported, fileSymlinksSupported } from './fixture-links'
import { commitAll, gitOut, initRepo, inspectTeamChanges, runGit } from './git-fixture'

const fx = vi.hoisted(() => ({
  impl: async (_job: Job): Promise<void> => {},
}))

vi.mock('../apps/server/src/cli', async importOriginal => {
  const actual = await importOriginal<typeof import('../apps/server/src/cli')>()
  return {
    ...actual,
    available: () => true,
    runCli: vi.fn(async (job: Job) => { await fx.impl(job) }),
  }
})

vi.mock('../apps/server/src/codex', () => ({
  runCodex: vi.fn(async (job: Job) => { await fx.impl(job) }),
}))

const cli = vi.mocked(runCli)
const codex = vi.mocked(runCodex)

const SESSION = 'apply-session-1'
const CHANGED = 'The worktree changed. Refresh and review the new patch.'
const CONFLICTS = 'The patch conflicts with local files. Check your changes and refresh the review.'
const MOVED = 'The project moved to a different commit. Review this worktree manually.'
const WAIT_MS = 25_000
const TEST_MS = 60_000
const MARKER = 'WORKER_APPLY_EDIT'
const DIRTY = 'DIRTY_MAIN_ONLY'
const STAGED = 'STAGED_MAIN_ONLY'
const COMMITTED = 'committed-base\n'

const temps: string[] = []

type Live = Awaited<ReturnType<typeof serve>>
type CallResult = { status: number; data: unknown }
type Layout = { home: string; root: string; worktree: string; base: string }
type SnapshotFiles = {
  head: string
  index: string
  tracked: string
  notes: string
  extra?: string
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function errorText(data: unknown): string {
  return isRecord(data) && typeof data.error === 'string' ? data.error : ''
}

function samePath(left: string, right: string): boolean {
  const a = resolve(left)
  const b = resolve(right)
  return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b
}

async function tempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  temps.push(dir)
  return dir
}

async function indexHash(root: string): Promise<string> {
  const gitPath = await gitOut(root, ['rev-parse', '--git-path', 'index'])
  const absolute = gitPath.startsWith('/') || /^[A-Za-z]:[\\/]/.test(gitPath) ? gitPath : join(root, gitPath)
  return createHash('sha256').update(await readFile(absolute)).digest('hex')
}

async function layout(extra: Record<string, string> = {}): Promise<Layout> {
  const home = await tempDir('synapse apply 项目-')
  const root = await initRepo(home, 'repo space')
  await writeFile(join(root, 'tracked.txt'), COMMITTED)
  await writeFile(join(root, 'notes 笔记.txt'), 'unicode-base\n')
  for (const [name, body] of Object.entries(extra)) {
    await mkdir(join(root, name, '..'), { recursive: true })
    await writeFile(join(root, name), body)
  }
  await commitAll(root, 'init')
  const base = await gitOut(root, ['rev-parse', 'HEAD'])
  const worktree = join(home, 'worker space')
  await runGit(root, ['worktree', 'add', '--detach', worktree, base])
  return { home, root, worktree, base }
}

async function snapshot(root: string): Promise<SnapshotFiles> {
  return {
    head: await gitOut(root, ['rev-parse', 'HEAD']),
    index: await indexHash(root),
    tracked: await readFile(join(root, 'tracked.txt'), 'utf8'),
    notes: await readFile(join(root, 'notes 笔记.txt'), 'utf8'),
  }
}

async function review(worktree: string, base: string, id = SESSION): Promise<{ git: GitInfo; revision: string }> {
  const git = await inspectTeamChanges(worktree, base)
  const revision = reviewRevision(id, base, git)
  if (!revision) throw new Error('review was not eligible to apply')
  return { git, revision }
}

async function expectRejected(
  root: string,
  id: string,
  base: string,
  git: GitInfo,
  revision: string,
  message: string | RegExp,
  before: SnapshotFiles,
): Promise<void> {
  await expect(applyTeamChanges(root, id, base, git, revision)).rejects.toThrow(message)
  expect(await gitOut(root, ['rev-parse', 'HEAD'])).toBe(before.head)
  expect(await indexHash(root)).toBe(before.index)
  expect(await readFile(join(root, 'tracked.txt'), 'utf8')).toBe(before.tracked)
  expect(await readFile(join(root, 'notes 笔记.txt'), 'utf8')).toBe(before.notes)
}

afterEach(async () => {
  await Promise.all(temps.splice(0).map(dir => rm(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 75 })))
}, 30_000)

describe('applyTeamChanges', { timeout: 30_000 }, () => {
  it('respects checkout line endings and detects an applied patch after reopening review', async () => {
    const {root, worktree, base} = await layout({'.gitattributes': '*.ts text eol=crlf\n'})
    await writeFile(join(worktree, 'fresh.ts'), 'export const n = 1\n')
    const {git, revision} = await review(worktree, base)
    expect(await inspectApply(root, SESSION, base, git)).toEqual({applyRevision: revision})
    await applyTeamChanges(root, SESSION, base, git, revision)
    expect(await readFile(join(root, 'fresh.ts'), 'utf8')).toBe('export const n = 1\r\n')
    expect(await inspectApply(root, SESSION, base, git)).toMatchObject({applyRevision:null, inProject:true})
    await writeFile(join(root, 'fresh.ts'), 'export const n = 3\n')
    expect(await inspectApply(root, SESSION, base, git)).toMatchObject({applyRevision:null, applyMessage:CONFLICTS})
    expect(await readFile(join(root, 'fresh.ts'), 'utf8')).toBe('export const n = 3\n')
  })

  it('does not apply text through custom Git conversion attributes', async () => {
    const {root, worktree, base} = await layout({'.gitattributes': '*.ts filter=custom\n'})
    await writeFile(join(worktree, 'filtered.ts'), 'export const input = 1\n')
    const {git, revision} = await review(worktree, base)
    expect(await inspectApply(root, SESSION, base, git)).toMatchObject({applyRevision:null, applyMessage:expect.stringMatching(/attributes/)})
    await expect(applyTeamChanges(root, SESSION, base, git, revision)).rejects.toThrow(/attributes/)
    await expect(readFile(join(root, 'filtered.ts'))).rejects.toMatchObject({code:'ENOENT'})
  })

  it('applies a reviewed text edit and Unicode or spaced new files without staging', async () => {
    const { root, worktree, base } = await layout()
    await writeFile(join(worktree, 'tracked.txt'), 'worker edit 变更\n')
    await writeFile(join(worktree, 'notes 笔记.txt'), 'unicode worker\n')
    await mkdir(join(worktree, 'src', 'nested'), { recursive: true })
    await writeFile(join(worktree, 'fresh.ts'), 'export const n = 1\n')
    await writeFile(join(worktree, 'sp ace.ts'), 'spaced\n')
    await writeFile(join(worktree, '日本語.ts'), 'uni\n')
    await writeFile(join(worktree, 'src', 'nested', 'deep.ts'), 'deep\n')

    const workerBefore = {
      head: await gitOut(worktree, ['rev-parse', 'HEAD']),
      index: await indexHash(worktree),
      tracked: await readFile(join(worktree, 'tracked.txt'), 'utf8'),
    }
    const { git, revision } = await review(worktree, base)
    expect(git.truncated).toBe(false)
    expect(git.files).toEqual(expect.arrayContaining([
      { path: 'tracked.txt', status: ' M' },
      { path: 'notes 笔记.txt', status: ' M' },
      { path: 'fresh.ts', status: '??' },
      { path: 'sp ace.ts', status: '??' },
      { path: '日本語.ts', status: '??' },
      { path: 'src/nested/deep.ts', status: '??' },
    ]))
    expect(revision).toMatch(/^[0-9a-f]{64}$/)

    const before = await snapshot(root)
    await applyTeamChanges(root, SESSION, base, git, revision)

    expect(await readFile(join(root, 'tracked.txt'), 'utf8')).toBe('worker edit 变更\n')
    expect(await readFile(join(root, 'notes 笔记.txt'), 'utf8')).toBe('unicode worker\n')
    expect(await readFile(join(root, 'fresh.ts'), 'utf8')).toBe('export const n = 1\n')
    expect(await readFile(join(root, 'sp ace.ts'), 'utf8')).toBe('spaced\n')
    expect(await readFile(join(root, '日本語.ts'), 'utf8')).toBe('uni\n')
    expect(await readFile(join(root, 'src', 'nested', 'deep.ts'), 'utf8')).toBe('deep\n')
    expect(await gitOut(root, ['rev-parse', 'HEAD'])).toBe(before.head)
    expect(await indexHash(root)).toBe(before.index)
    expect(await gitOut(root, ['diff', '--cached', '--name-only'])).toBe('')
    const status = await gitOut(root, ['status', '--porcelain=v1', '-uall'], false)
    expect(status).toContain(' M tracked.txt')
    expect(status).toContain('?? fresh.ts')
    expect(status).toContain('?? "sp ace.ts"')
    expect(status).toContain('?? 日本語.ts')

    expect(await gitOut(worktree, ['rev-parse', 'HEAD'])).toBe(workerBefore.head)
    expect(await indexHash(worktree)).toBe(workerBefore.index)
    expect(await readFile(join(worktree, 'tracked.txt'), 'utf8')).toBe(workerBefore.tracked)
  })

  it('keeps unrelated dirty and staged files and leaves the index unchanged', async () => {
    const { root, worktree, base } = await layout({
      'keep.txt': 'keep-base\n',
      'staged.txt': 'staged-base\n',
    })
    await writeFile(join(worktree, 'tracked.txt'), 'applied-edit\n')
    await writeFile(join(worktree, 'fresh.ts'), 'export const fresh = true\n')
    await writeFile(join(root, 'keep.txt'), DIRTY + '\n')
    await writeFile(join(root, 'main-only.txt'), DIRTY + '\n')
    await writeFile(join(root, 'staged.txt'), STAGED + '\n')
    await runGit(root, ['add', 'staged.txt'])

    const before = {
      ...(await snapshot(root)),
      keep: await readFile(join(root, 'keep.txt'), 'utf8'),
      extra: await readFile(join(root, 'main-only.txt'), 'utf8'),
      staged: await readFile(join(root, 'staged.txt'), 'utf8'),
      cached: await gitOut(root, ['diff', '--cached', '--name-only']),
    }
    const { git, revision } = await review(worktree, base)
    await applyTeamChanges(root, SESSION, base, git, revision)

    expect(await readFile(join(root, 'tracked.txt'), 'utf8')).toBe('applied-edit\n')
    expect(await readFile(join(root, 'fresh.ts'), 'utf8')).toBe('export const fresh = true\n')
    expect(await readFile(join(root, 'keep.txt'), 'utf8')).toBe(before.keep)
    expect(await readFile(join(root, 'main-only.txt'), 'utf8')).toBe(before.extra)
    expect(await readFile(join(root, 'staged.txt'), 'utf8')).toBe(before.staged)
    expect(await gitOut(root, ['diff', '--cached', '--name-only'])).toBe(before.cached)
    expect(await indexHash(root)).toBe(before.index)
    expect(await gitOut(root, ['rev-parse', 'HEAD'])).toBe(before.head)
    expect(await gitOut(root, ['diff', '--cached', '--name-only', '--', 'tracked.txt', 'fresh.ts'])).toBe('')
  })

  it('rejects a stale or altered reviewed patch and leaves the checkout unchanged', async () => {
    const { root, worktree, base } = await layout()
    await writeFile(join(worktree, 'tracked.txt'), 'first review\n')
    const first = await review(worktree, base)
    await writeFile(join(worktree, 'tracked.txt'), 'second review\n')
    const second = await inspectTeamChanges(worktree, base)
    expect(reviewRevision(SESSION, base, second)).not.toBe(first.revision)

    const before = await snapshot(root)
    await expectRejected(root, SESSION, base, second, first.revision, CHANGED, before)
    await expectRejected(root, SESSION, base, first.git, '0'.repeat(64), CHANGED, before)
    await expectRejected(root, 'other-session', base, first.git, first.revision, CHANGED, before)
    await expectRejected(root, SESSION, base, { ...first.git, diff: first.git.diff + '\n' }, first.revision, CHANGED, before)
    expect(existsSync(join(root, 'fresh.ts'))).toBe(false)
  })

  it('binds a non-overlapping patch to the reviewed local edits and never stages them', async () => {
    const original = Array.from({length:24}, (_,i)=>'line '+i+'\n').join('')
    const {root,worktree,base}=await layout({'shared.txt':original})
    const target=join(root,'shared.txt')
    await writeFile(join(worktree,'shared.txt'),original.replace('line 18','worker'))
    await writeFile(join(worktree,'fresh.ts'),'new file\n')
    const {git,revision}=await review(worktree,base)
    const index=await indexHash(root)
    await writeFile(target,'local\n'+original)
    const first=await inspectApply(root,SESSION,base,git)
    expect(first.localEdits).toBe(true)
    expect(first.applyRevision).not.toBe(revision)
    await expect(applyTeamChanges(root,SESSION,base,git,revision)).rejects.toThrow(CHANGED)
    await writeFile(target,'updated\n'+original)
    await expect(applyTeamChanges(root,SESSION,base,git,first.applyRevision!)).rejects.toThrow(CHANGED)
    expect(existsSync(join(root,'fresh.ts'))).toBe(false)
    const second=await inspectApply(root,SESSION,base,git)
    await applyTeamChanges(root,SESSION,base,git,second.applyRevision!)
    expect(await readFile(target,'utf8')).toBe('updated\n'+original.replace('line 18','worker'))
    expect(await indexHash(root)).toBe(index)
    expect((await inspectApply(root,SESSION,base,git)).inProject).toBe(true)
  })

  it('does not redirect a conflicting hunk into an identical block elsewhere',async()=>{
    const block='a\nb\nc\noriginal\nd\ne\nf\n'
    const text='top\n'+block+'middle\n'+block+'bottom\n'
    const {root,worktree,base}=await layout({'repeat.txt':text})
    await writeFile(join(worktree,'repeat.txt'),text.replace('original','worker'))
    await writeFile(join(root,'repeat.txt'),text.replace('original','mine'))
    const {git}=await review(worktree,base)
    expect(await inspectApply(root,SESSION,base,git)).toMatchObject({applyRevision:null,applyMessage:CONFLICTS})
  })

  it('blocks an ambiguous offset even when Git would apply to the wrong copy',async()=>{
    const block='a\nb\nc\noriginal\nd\ne\nf\n'
    const local='first\n'+block+'second\n'+block+'tail\n'
    const original='preface\n'.repeat(8)+local
    const {root,worktree,base}=await layout({'repeat.txt':original})
    await writeFile(join(worktree,'repeat.txt'),original.replace('original','worker'))
    await writeFile(join(root,'repeat.txt'),local)
    const {git,revision}=await review(worktree,base)
    expect(await inspectApply(root,SESSION,base,git)).toMatchObject({applyRevision:null,applyMessage:CONFLICTS})
    await expect(applyTeamChanges(root,SESSION,base,git,revision)).rejects.toThrow(CONFLICTS)
    expect(await readFile(join(root,'repeat.txt'),'utf8')).toBe(local)
  })

  it('rejects same-path local edits, staged files, and ignored files without partial updates', async () => {
    const { root, worktree, base } = await layout()
    await writeFile(join(worktree, 'tracked.txt'), 'worker tracked\n')
    await writeFile(join(worktree, 'fresh.ts'), 'export const fresh = true\n')
    const { git, revision } = await review(worktree, base)

    await writeFile(join(root, 'tracked.txt'), DIRTY + '\n')
    const dirty = await snapshot(root)
    await expectRejected(root, SESSION, base, git, revision, CONFLICTS, dirty)
    expect(existsSync(join(root, 'fresh.ts'))).toBe(false)
    expect(await readFile(join(root, 'tracked.txt'), 'utf8')).toBe(DIRTY + '\n')

    await writeFile(join(root, 'tracked.txt'), COMMITTED)
    await writeFile(join(root, 'tracked.txt'), STAGED + '\n')
    await runGit(root, ['add', 'tracked.txt'])
    const staged = await snapshot(root)
    await expectRejected(root, SESSION, base, git, revision, CONFLICTS, staged)
    expect(existsSync(join(root, 'fresh.ts'))).toBe(false)
    expect(await gitOut(root, ['diff', '--cached', '--name-only'])).toBe('tracked.txt')

    await runGit(root, ['reset', '-q', 'HEAD', '--', 'tracked.txt'])
    await writeFile(join(root, 'tracked.txt'), COMMITTED)
    await writeFile(join(root, '.gitignore'), 'fresh.ts\n')
    await writeFile(join(root, 'fresh.ts'), 'USER_IGNORED\n')
    const ignored = await snapshot(root)
    await expectRejected(root, SESSION, base, git, revision, CONFLICTS, ignored)
    expect(await readFile(join(root, 'fresh.ts'), 'utf8')).toBe('USER_IGNORED\n')
    expect(await readFile(join(root, 'tracked.txt'), 'utf8')).toBe(COMMITTED)
    expect(await readFile(join(root, '.gitignore'), 'utf8')).toBe('fresh.ts\n')
  })

  it('rejects a moved project HEAD and does not apply the reviewed patch', async () => {
    const { root, worktree, base } = await layout()
    await writeFile(join(worktree, 'tracked.txt'), 'worker edit\n')
    await writeFile(join(worktree, 'fresh.ts'), 'export const fresh = true\n')
    const { git, revision } = await review(worktree, base)
    await writeFile(join(root, 'later.txt'), 'moved-head\n')
    await commitAll(root, 'moved')
    const before = await snapshot(root)
    await expectRejected(root, SESSION, base, git, revision, MOVED, before)
    expect(existsSync(join(root, 'fresh.ts'))).toBe(false)
    expect(await readFile(join(root, 'later.txt'), 'utf8')).toBe('moved-head\n')
  })

  it('refuses truncated, incomplete, binary, deleted, and non-regular reviews', async () => {
    const truncatedLayout = await layout()
    await writeFile(join(truncatedLayout.worktree, 'tracked.txt'), 'changed\n')
    await writeFile(join(truncatedLayout.worktree, 'fresh.ts'), 'export const fresh = true\n')
    const eligible = await review(truncatedLayout.worktree, truncatedLayout.base)
    expect(reviewRevision(SESSION, truncatedLayout.base, { ...eligible.git, truncated: true })).toBeNull()
    const truncatedBefore = await snapshot(truncatedLayout.root)
    await expectRejected(
      truncatedLayout.root,
      SESSION,
      truncatedLayout.base,
      { ...eligible.git, truncated: true },
      eligible.revision,
      CHANGED,
      truncatedBefore,
    )

    const incompleteGit = { ...eligible.git, diff: eligible.git.diff.slice(0, Math.max(1, Math.floor(eligible.git.diff.length / 2))) }
    const incompleteRevision = reviewRevision(SESSION, truncatedLayout.base, incompleteGit)
    await expect(
      applyTeamChanges(
        truncatedLayout.root,
        SESSION,
        truncatedLayout.base,
        incompleteGit,
        incompleteRevision ?? eligible.revision,
      ),
    ).rejects.toThrow()
    expect(await readFile(join(truncatedLayout.root, 'tracked.txt'), 'utf8')).toBe(COMMITTED)
    expect(existsSync(join(truncatedLayout.root, 'fresh.ts'))).toBe(false)
    expect(await indexHash(truncatedLayout.root)).toBe(truncatedBefore.index)

    const binaryLayout = await layout()
    await writeFile(join(binaryLayout.worktree, 'tracked.txt'), Buffer.from([0, 1, 2, 3, 9]))
    const binary = await inspectTeamChanges(binaryLayout.worktree, binaryLayout.base)
    expect(binary.truncated).toBe(true)
    expect(reviewRevision(SESSION, binaryLayout.base, binary)).toBeNull()
    const binaryBefore = await snapshot(binaryLayout.root)
    await expect(
      applyTeamChanges(binaryLayout.root, SESSION, binaryLayout.base, binary, eligible.revision),
    ).rejects.toThrow(CHANGED)
    expect(await readFile(join(binaryLayout.root, 'tracked.txt'))).toEqual(Buffer.from(COMMITTED))
    expect(await indexHash(binaryLayout.root)).toBe(binaryBefore.index)

    const deletedLayout = await layout()
    await unlink(join(deletedLayout.worktree, 'tracked.txt'))
    const deleted = await inspectTeamChanges(deletedLayout.worktree, deletedLayout.base)
    expect(deleted.files).toEqual(expect.arrayContaining([{ path: 'tracked.txt', status: ' D' }]))
    expect(reviewRevision(SESSION, deletedLayout.base, deleted)).toBeNull()
    const deletedBefore = await snapshot(deletedLayout.root)
    await expect(
      applyTeamChanges(deletedLayout.root, SESSION, deletedLayout.base, deleted, 'a'.repeat(64)),
    ).rejects.toThrow(CHANGED)
    expect(await readFile(join(deletedLayout.root, 'tracked.txt'), 'utf8')).toBe(COMMITTED)
    expect(await indexHash(deletedLayout.root)).toBe(deletedBefore.index)

    const irregular = await layout()
    const outside = join(irregular.home, 'outside-nonregular.ts')
    await writeFile(outside, 'NONREGULAR_SECRET\n')
    if (fileSymlinksSupported()) {
      createFileSymlink(outside, join(irregular.worktree, 'alias.ts'))
      const nonregular = await inspectTeamChanges(irregular.worktree, irregular.base)
      expect(nonregular.truncated).toBe(true)
      expect(nonregular.diff).not.toContain('NONREGULAR_SECRET')
      expect(reviewRevision(SESSION, irregular.base, nonregular)).toBeNull()
      const irregularBefore = await snapshot(irregular.root)
      await expect(
        applyTeamChanges(irregular.root, SESSION, irregular.base, nonregular, 'b'.repeat(64)),
      ).rejects.toThrow(CHANGED)
      expect(existsSync(join(irregular.root, 'alias.ts'))).toBe(false)
      expect(await readFile(outside, 'utf8')).toBe('NONREGULAR_SECRET\n')
      expect(await indexHash(irregular.root)).toBe(irregularBefore.index)
    }
  })

  it('rejects a symlink or junction at the apply target when the platform supports it', async () => {
    const fileCase = await layout()
    await writeFile(join(fileCase.worktree, 'tracked.txt'), 'worker symlink target\n')
    const fileReview = await review(fileCase.worktree, fileCase.base)
    const outsideFile = join(fileCase.home, 'outside-target.txt')
    await writeFile(outsideFile, 'OUTSIDE_FILE\n')
    if (fileSymlinksSupported()) {
      await unlink(join(fileCase.root, 'tracked.txt'))
      createFileSymlink(outsideFile, join(fileCase.root, 'tracked.txt'))
      const beforeIndex = await indexHash(fileCase.root)
      await expect(
        applyTeamChanges(fileCase.root, SESSION, fileCase.base, fileReview.git, fileReview.revision),
      ).rejects.toThrow()
      expect(await readFile(outsideFile, 'utf8')).toBe('OUTSIDE_FILE\n')
      expect(await indexHash(fileCase.root)).toBe(beforeIndex)
      expect(await readFile(join(fileCase.root, 'notes 笔记.txt'), 'utf8')).toBe('unicode-base\n')
    }

    const dirCase = await layout()
    await mkdir(join(dirCase.worktree, 'pkg'))
    await writeFile(join(dirCase.worktree, 'pkg', 'mod.ts'), 'export const linked = true\n')
    const dirReview = await review(dirCase.worktree, dirCase.base)
    const outsideDir = join(dirCase.home, 'outside-dir')
    await mkdir(outsideDir)
    await writeFile(join(outsideDir, 'mod.ts'), 'OUTSIDE_DIR\n')
    let linked = false
    try {
      createDirectoryLink(outsideDir, join(dirCase.root, 'pkg'))
      linked = true
    } catch {
      linked = false
    }
    if (!linked && (dirSymlinksSupported() || process.platform === 'win32')) {
      throw new Error('directory link should be available on this platform')
    }
    if (!linked) return
    const before = await snapshot(dirCase.root)
    await expect(
      applyTeamChanges(dirCase.root, SESSION, dirCase.base, dirReview.git, dirReview.revision),
    ).rejects.toThrow()
    expect(await readFile(join(outsideDir, 'mod.ts'), 'utf8')).toBe('OUTSIDE_DIR\n')
    expect(await indexHash(dirCase.root)).toBe(before.index)
    expect(await readFile(join(dirCase.root, 'tracked.txt'), 'utf8')).toBe(COMMITTED)
  })
})

function workers(writableFirst = false): Assignment[] {
  return initialWorkers().map((worker, index) => ({
    ...worker,
    writable: writableFirst && index === 0,
  }))
}

function teamBody(projectId: string) {
  return {
    projectId,
    provider: 'grok',
    model: 'grok-4',
    prompt: 'Apply the isolated writer change',
    context: [] as string[],
    workers: workers(true),
  }
}

function sessionOf(data: unknown): Session {
  if (!isRecord(data) || typeof data.id !== 'string') throw new Error('session response missing')
  return data as unknown as Session
}

describe('team apply HTTP', { timeout: TEST_MS }, () => {
  let home = ''
  let profile = ''
  let repo = ''
  let vault = ''
  let live: Live | undefined
  let project: Project
  let originalHead = ''

  beforeEach(async () => {
    home = await tempDir('synapse apply http 项目-')
    profile = join(home, 'profile space')
    vault = join(home, 'vault space')
    await mkdir(profile)
    await mkdir(vault)
    repo = await initRepo(home, 'repo space')
    await writeFile(join(repo, 'tracked.txt'), COMMITTED)
    await commitAll(repo, 'init')
    originalHead = await gitOut(repo, ['rev-parse', 'HEAD'])
    live = await serve(profile, '', 0)
    const created = await call('/api/projects', { name: 'Team Apply', root: repo, vault })
    expect(created.status).toBe(200)
    project = created.data as Project
    cli.mockClear()
    codex.mockClear()
    fx.impl = async job => {
      if (job.session.writable) {
        expect(samePath(job.project.root, project.root)).toBe(false)
        await writeFile(join(job.project.root, 'tracked.txt'), MARKER + '\n')
        await writeFile(join(job.project.root, 'worker-change.ts'), 'export const mark = "' + MARKER + '"\n')
        job.hooks.changed?.(join(job.project.root, 'worker-change.ts'))
      }
      job.hooks.identify('ext-' + job.session.id)
      job.hooks.message('ANSWER_' + (job.session.team?.role ?? 'session'))
    }
  }, TEST_MS)

  afterEach(async () => {
    const current = live
    live = undefined
    if (current) await current.close()
  }, TEST_MS)

  function server(): Live {
    if (!live) throw new Error('server closed')
    return live
  }

  async function call(path: string, body?: unknown, token?: string): Promise<CallResult> {
    const current = server()
    const res = await fetch(current.origin + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        ...(token === '' ? {} : { authorization: 'Bearer ' + (token ?? current.token) }),
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    return { status: res.status, data: await res.json() as unknown }
  }

  async function workspace(): Promise<Snapshot> {
    const result = await call('/api/workspace')
    expect(result.status).toBe(200)
    return result.data as Snapshot
  }

  async function waitFor(check: () => Promise<void>): Promise<void> {
    await vi.waitFor(check, { timeout: WAIT_MS, interval: 150 })
  }

  async function waitForStatus(id: string, expected: Status): Promise<Session> {
    let found: Session | undefined
    await waitFor(async () => {
      found = (await workspace()).sessions.find(session => session.id === id)
      expect(found?.status).toBe(expected)
    })
    if (!found) throw new Error('session missing')
    return found
  }

  async function finishedWriter(): Promise<Session> {
    const started = await call('/api/teams', teamBody(project.id))
    expect(started.status).toBe(200)
    const lead = sessionOf(started.data)
    await waitForStatus(lead.id, 'complete')
    let writer: Session | undefined
    await waitFor(async () => {
      writer = (await workspace()).sessions.find(session => session.team?.leadId === lead.id && session.writable)
      expect(writer?.status).toBe('complete')
    })
    if (!writer) throw new Error('writer missing')
    return writer
  }

  it('applies the reviewed worker patch through the real route without staging', async () => {
    await writeFile(join(repo, 'keep.txt'), DIRTY + '\n')
    const writer = await finishedWriter()
    expect(cli).toHaveBeenCalled()
    expect(codex).not.toHaveBeenCalled()

    expect((await call('/api/sessions/' + writer.id + '/apply', { revision: 'a'.repeat(64) }, '')).status).toBe(401)
    const reviewResult = await call('/api/sessions/' + writer.id + '/changes')
    expect(reviewResult.status).toBe(200)
    if (!isRecord(reviewResult.data) || typeof reviewResult.data.applyRevision !== 'string') {
      throw new Error('apply revision missing')
    }
    const revision = reviewResult.data.applyRevision
    expect(revision).toMatch(/^[0-9a-f]{64}$/)
    expect((await call('/api/sessions/' + writer.id + '/apply', { revision, extra: true })).status).toBe(400)

    const indexBefore = await indexHash(repo)
    const applied = await call('/api/sessions/' + writer.id + '/apply', { revision })
    expect(applied.status).toBe(200)
    expect(applied.data).toEqual({ applied: expect.any(Number) })
    expect(await readFile(join(repo, 'tracked.txt'), 'utf8')).toBe(MARKER + '\n')
    expect(await readFile(join(repo, 'worker-change.ts'), 'utf8')).toBe('export const mark = "' + MARKER + '"\n')
    expect(await readFile(join(repo, 'keep.txt'), 'utf8')).toBe(DIRTY + '\n')
    expect(await gitOut(repo, ['rev-parse', 'HEAD'])).toBe(originalHead)
    expect(await indexHash(repo)).toBe(indexBefore)
    expect(await gitOut(repo, ['diff', '--cached', '--name-only'])).toBe('')
    expect(await readFile(join(writer.location, 'tracked.txt'), 'utf8')).toBe(MARKER + '\n')
    const undo='/api/sessions/'+writer.id+'/undo'
    await writeFile(join(repo,'tracked.txt'),MARKER+'\nextra user edit\n')
    expect((await call(undo,{revision})).status).toBe(400)
    expect(await readFile(join(repo,'tracked.txt'),'utf8')).toContain('extra user edit')
    await writeFile(join(repo,'tracked.txt'),MARKER+'\n')
    expect((await call(undo,{revision})).status).toBe(200)
    expect(existsSync(join(repo,'worker-change.ts'))).toBe(false)
    expect(await readFile(join(repo,'keep.txt'),'utf8')).toBe(DIRTY+'\n')
    expect(await gitOut(repo,['diff','--name-only','--','tracked.txt'])).toBe('')
    expect((await call(undo,{revision})).status).toBe(409)
  })

  it('rejects a stale apply revision after the worker patch changes', async () => {
    const writer = await finishedWriter()
    const reviewResult = await call('/api/sessions/' + writer.id + '/changes')
    expect(reviewResult.status).toBe(200)
    if (!isRecord(reviewResult.data) || typeof reviewResult.data.applyRevision !== 'string') {
      throw new Error('apply revision missing')
    }
    const revision = reviewResult.data.applyRevision
    await writeFile(join(writer.location, 'tracked.txt'), 'WORKER_CHANGED_AGAIN\n')

    const stale = await call('/api/sessions/' + writer.id + '/apply', { revision })
    expect(stale.status).toBeGreaterThanOrEqual(400)
    expect(errorText(stale.data)).toMatch(/changed|refresh|review/i)
    expect(JSON.stringify(stale.data)).not.toContain(MARKER)
    expect(await readFile(join(repo, 'tracked.txt'), 'utf8')).toBe(COMMITTED)
    expect(existsSync(join(repo, 'worker-change.ts'))).toBe(false)
    expect(await gitOut(repo, ['rev-parse', 'HEAD'])).toBe(originalHead)
  })
})
