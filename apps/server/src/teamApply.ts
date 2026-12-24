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

async function hasChanges(root: string, paths: string[]) {
  const status = await runGitBytes(root, ['status', '--porcelain=v1', '-z', '-uall', '--ignored=matching', '--', ...paths], 4096)
  if (!status.ok || status.cut) throw new Error(conflicts)
  return status.out.length > 0
}

export async function inspectApply(root: string, id: string, base: string, git: GitInfo) {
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
    if (await hasChanges(root, paths)) {
      // Reopening an applied patch should lead back to the project. This
      // read-only probe never reverses or discards an existing change.
      await apply(root, git.diff, 'reverseCheck')
      return {applyRevision: null, applyMessage: 'This patch is already present in the project.', inProject: true}
    }
    return {applyRevision: revision}
  } catch (error) {
    return {applyRevision: null, applyMessage: error instanceof Error ? error.message : unsupported}
  }
}

export async function applyTeamChanges(root: string, id: string, base: string, git: GitInfo, revision: string): Promise<void> {
  if (!revision || reviewRevision(id, base, git) !== revision) throw new Error(changed)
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
  await apply(root, git.diff, 'check')
  if (await hasChanges(root, paths)) throw new Error(conflicts)
  await apply(root, git.diff, 'apply')
}

// Receipts are held only by the process that applied the patch. A reverse
// check alone can succeed even after a user has edited another hunk.
export async function patchFingerprint(root:string,git:GitInfo) {
  const paths=git.files.map(f=>f.path)
  await checkDestinations(root,paths)
  const staged=await runGitBytes(root,['diff','--cached','--name-only','-z','--',...paths],4096)
  if(!staged.ok||staged.cut||staged.out.length)throw new Error(conflicts)
  const hash=createHash('sha256')
  for(const path of paths){
    const file=join(root,path)
    const meta=await lstat(file)
    if(!meta.isFile()||meta.size>8_000_000)throw new Error(unsupported)
    hash.update(JSON.stringify([path,meta.mode,meta.size])).update(await readFile(file))
  }
  return hash.digest('hex')
}

export async function undoTeamChanges(root:string,id:string,base:string,git:GitInfo,revision:string,fingerprint:string){
  if(reviewRevision(id,base,git)!==revision || await teamBase(root)!==base)throw new Error(changed)
  await apply(root,git.diff,'reverseCheck')
  if(await patchFingerprint(root,git)!==fingerprint)throw new Error(conflicts)
  await apply(root,git.diff,'reverse')
}
