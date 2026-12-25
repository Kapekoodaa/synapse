import {execFile} from 'node:child_process'
import {createHash} from 'node:crypto'
import {lstat,readFile} from 'node:fs/promises'
import {join} from 'node:path'
import {permitsSourcePath} from '../../../packages/shared/src/sourcePath'
import type {GitInfo} from './git'
import {decodeUtf8, gitSafeArgs, runGitBytes, sanitizedGitEnv} from './gitEnv'
import {relativeChangedPath} from './sessionPaths'
import {teamBase} from './teamWorktrees'

const changed = 'The worktree changed. Refresh and review the new patch.'
const conflicts = 'The patch conflicts with local files. Check your changes and refresh the review.'
const unsupported = 'Use Git in the worker’s directory for this change.'
const moved = 'The project moved to a different commit. Review this worktree manually.'

// A review authorizes one exact patch in one workspace. No patch text, file
// names, working directories or Git arguments are accepted from the client.
export function reviewRevision(id: string, base: string, git: GitInfo): string | null {
  if (!git.diff || !git.files.length || git.truncated) return null
  const windows = process.platform === 'win32'
  const paths = new Set<string>()
  for (const {path, status, from} of git.files) {
    if (from || ![' M','A ','??'].includes(status) || !permitsSourcePath(path, windows)) return null
    const key = windows ? path.toLowerCase() : path
    if (paths.has(key)) return null
    paths.add(key)
  }
  // Restrict in-app application to normal, non-destructive text edits. Other
  // changes remain reviewable and the complete checkout is always retained.
  if (/^(?:deleted file mode|(?:old|new) mode|rename (?:from|to)|copy (?:from|to)|new file mode (?!100644)|index [0-9a-f]+\.\.[0-9a-f]+ (?:120|160)|Binary files |GIT binary patch)/m.test(git.diff)) return null
  return createHash('sha256').update(JSON.stringify([id, base, git.files, git.diff])).digest('hex')
}

function apply(root: string, diff: string, mode: 'paths' | 'check' | 'reverseCheck' | 'reverse' | 'apply'): Promise<string> {
  const options = mode === 'paths' ? ['--numstat', '-z'] : mode === 'check' ? ['--check'] :
    mode === 'reverseCheck' ? ['--reverse', '--check'] : mode==='reverse' ? ['--reverse'] : []
  const args = gitSafeArgs(['apply', '--whitespace=nowarn', ...options, '-'])
  return new Promise((resolve, reject) => {
    const child = execFile('git', args, {
      cwd: root, env: sanitizedGitEnv(), windowsHide: true, shell: false,
      timeout: 15_000, maxBuffer: 512_000, encoding: 'utf8',
    }, (error, stdout) => {
      if (error) reject(new Error(mode === 'paths' ? unsupported : conflicts))
      else resolve(stdout)
    })
    child.stdin?.on('error', () => reject(new Error(conflicts)))
    child.stdin?.end(diff)
  })
}

// Git applies the project's normal line endings. Custom conversion, encoding
// and ident attributes can change the actual source text shown in a review.
async function checkDestinations(root: string, paths: string[]) {
  if (paths.join(' ').length > 24000 || paths.some(path => relativeChangedPath(root, path) !== path)) {
    throw new Error(unsupported)
  }
  const attributes = ['filter', 'working-tree-encoding', 'ident']
  const check = await runGitBytes(root, ['check-attr', '-z', ...attributes, '--', ...paths], 512_000)
  const fields = decodeUtf8(check.out)?.split('\0')
  if (!check.ok || check.cut || fields?.length !== paths.length * attributes.length * 3 + 1) throw new Error(unsupported)
  for (let i = 2; i < fields.length; i += 3) {
    if (fields[i] !== 'unspecified' && fields[i] !== 'unset') {
      throw new Error('Git attributes can transform these files. Apply the patch manually in Git.')
    }
  }
}

// Git may relocate a hunk onto another copy of the same block. Reject edits
// inside the original hunk (including context) even if another copy matches.
async function checkLocalHunks(root: string, path: string, patch: string) {
  const local = await runGitBytes(root, ['diff', '--no-ext-diff', '--no-textconv', '--no-color', '-U0', '--', path], 512_000)
  const diff = decodeUtf8(local.out)
  if (!local.ok || local.cut || !diff || /^(old mode|new mode|Binary files )/m.test(diff)) throw new Error(conflicts)
  const ranges = (text: string) => Array.from(text.matchAll(/^@@ -(\d+)(?:,(\d+))? \+/gm), match => {
    const start = Number(match[1])
    const count = Number(match[2] ?? 1)
    // An insertion at -N,0 falls between lines N and N+1.
    return count ? [start, start + count - 1] : [start + 0.5, start + 0.5]
  })
  const edits = ranges(diff)
  const hunks = ranges(patch)
  if (!edits.length || !hunks.length || edits.some(([a,b]) => hunks.some(([c,d]) => a <= d && c <= b))) {
    throw new Error(conflicts)
  }
}

// Removing lines above a repeated block can make Git prefer the wrong copy.
// Require one exact match for every old context, even when --check succeeds.
function checkUniqueContext(bytes: Buffer, patch: string) {
  const text = decodeUtf8(bytes)
  if (text == null || text.includes('\0')) throw new Error(conflicts)
  const source = '\n' + text.replaceAll('\r\n', '\n') + '\n'
  const hunks = patch.split(/^@@ -\d+[^\n]*\n/m).slice(1)
  // Bound the work on unusually large or fragmented edits.
  if (!hunks.length || source.length * hunks.length > 128_000_000) throw new Error(unsupported)
  for (const hunk of hunks) {
    const lines = hunk.split('\n').filter(line => line.startsWith(' ') || line.startsWith('-'))
    const context = '\n' + lines.map(line => line.slice(1).replace(/\r$/, '')).join('\n') + '\n'
    const first = source.indexOf(context)
    if (!lines.length || first < 0 || source.indexOf(context, first + 1) !== -1) throw new Error(conflicts)
  }
}

// Only ordinary unstaged edits to already tracked files may share a destination.
// Bind confirmation to their exact contents, independently of the worker verdict.
async function destinationReview(root: string, git: GitInfo, revision: string) {
  const paths = git.files.map(file => file.path)
  const status = await runGitBytes(root, ['status', '--porcelain=v1', '-z', '-uall', '--ignored=matching', '--', ...paths], 128_000)
  const output = decodeUtf8(status.out)
  if (!status.ok || status.cut || output == null) throw new Error(conflicts)
  if (!output) return {applyRevision: revision}

  // Never apply an already-present patch a second time.
  const present = await apply(root, git.diff, 'reverseCheck').then(() => true, () => false)
  if (present) return {applyRevision: null, applyMessage: 'This patch is already present in the project.', inProject: true}

  // inspectTeamChanges lists tracked files in Git diff order, then appends new files.
  const patches = git.diff.split(/^diff --git /m).slice(1)
  if (patches.length !== git.files.length) throw new Error(conflicts)
  const edited = output.split('\0').filter(Boolean).map(record => {
    const path = record.slice(3)
    if (!record.startsWith(' M ') || !git.files.some(file => file.path === path && file.status === ' M')) {
      throw new Error(conflicts)
    }
    return path
  })
  for (const path of edited) await checkLocalHunks(root, path, patches[paths.indexOf(path)])
  await apply(root, git.diff, 'check')
  const before = await fileFingerprint(root, edited, (path, bytes) =>
    checkUniqueContext(bytes, patches[paths.indexOf(path)]))
  return {applyRevision: createHash('sha256').update(revision).update(before).digest('hex'), localEdits: true}
}

export async function inspectApply(root: string, id: string, base: string, git: GitInfo): Promise<{
  applyRevision: string | null; applyMessage?: string; inProject?: boolean; localEdits?: boolean
}> {
  const revision = reviewRevision(id, base, git)
  if (!revision) {
    const applyMessage = git.truncated ? 'The preview is incomplete. Use Git to review and apply the worktree.' :
      git.files.some(f => f.from || /[RC]/.test(f.status)) ? 'Use Git to apply renames or copies.' :
      git.files.some(f => f.status.includes('D')) ? 'Use Git to apply file deletions.' :
      'Only complete text edits and new source files can be applied here.'
    return {applyRevision: null, applyMessage}
  }
  const paths = git.files.map(file => file.path)
  try {
    if (await teamBase(root) !== base) throw new Error(moved)
    await checkDestinations(root, paths)
    return await destinationReview(root, git, revision)
  } catch (error) {
    return {applyRevision: null, applyMessage: error instanceof Error ? error.message : unsupported}
  }
}

export async function applyTeamChanges(root: string, id: string, base: string, git: GitInfo, revision: string): Promise<void> {
  const workerRevision = reviewRevision(id, base, git)
  if (!revision || !workerRevision) throw new Error(changed)
  if (await teamBase(root) !== base) throw new Error(moved)
  const paths = git.files.map(file => file.path)
  await checkDestinations(root, paths)
  // Use Git's own patch parser to check the destination of every hunk. Never
  // accept an extra file or a path through a symlink, including on Windows.
  const destinations = (await apply(root, git.diff, 'paths')).split('\0').filter(Boolean)
  const expected = new Set(paths)
  for (const record of destinations) {
    const path = /^\d+\t\d+\t(.+)$/.exec(record)?.[1]
    if (!path || !expected.delete(path)) throw new Error(unsupported)
  }
  if (expected.size) throw new Error(unsupported)

  // Keep unrelated dirty files and staged changes intact. A hidden change in
  // a skip-worktree or assume-unchanged file must not bypass the status check.
  const tracked = await runGitBytes(root, ['ls-files', '-v', '-z', '--', ...paths], 128_000)
  const listing = decodeUtf8(tracked.out)
  if (!tracked.ok || tracked.cut || listing == null || listing.split('\0').some(line => line && !line.startsWith('H '))) throw new Error(conflicts)
  const review = await destinationReview(root, git, workerRevision)
  if (review.applyRevision !== revision) throw new Error(changed)
  if (!review.localEdits) await apply(root, git.diff, 'check')
  await apply(root, git.diff, 'apply')
}

// Receipts are held only by the process that applied the patch. A reverse
// check alone can succeed even after a user has edited another hunk.
export async function patchFingerprint(root:string,git:GitInfo) {
  const paths=git.files.map(f=>f.path)
  await checkDestinations(root,paths)
  const staged=await runGitBytes(root,['diff','--cached','--name-only','-z','--',...paths],4096)
  if(!staged.ok||staged.cut||staged.out.length)throw new Error(conflicts)
  return fileFingerprint(root, paths)
}

async function fileFingerprint(root:string,paths:string[],check?:(path:string,bytes:Buffer)=>void) {
  const hash=createHash('sha256')
  for(const path of paths){
    const file=join(root,path)
    const meta=await lstat(file)
    if(!meta.isFile()||meta.size>8_000_000)throw new Error(unsupported)
    const bytes=await readFile(file)
    check?.(path,bytes)
    hash.update(JSON.stringify([path,meta.mode,meta.size])).update(bytes)
  }
  return hash.digest('hex')
}

export async function undoTeamChanges(root:string,id:string,base:string,git:GitInfo,revision:string,fingerprint:string){
  if(reviewRevision(id,base,git)!==revision || await teamBase(root)!==base)throw new Error(changed)
  await apply(root,git.diff,'reverseCheck')
  if(await patchFingerprint(root,git)!==fingerprint)throw new Error(conflicts)
  await apply(root,git.diff,'reverse')
}
