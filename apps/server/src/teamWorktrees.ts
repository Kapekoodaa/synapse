import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { lstat, mkdir, readdir, readFile, realpath, rmdir } from "node:fs/promises";
import { isAbsolute, join, resolve, sep } from "node:path";
import { decodeUtf8, gitSafeArgs, gitWorkTreeRoot, sanitizedGitEnv } from "./gitEnv";

const MAX_PATH = 4096;
const PROBE_MS = 10_000;
const WORKTREE_MS = 60_000;
const TEXT_CAP = 8_192;
const LIST_CAP = 256_000;
const STATUS_CAP = 512_000;
const INDEX_CAP = 32 * 1024 * 1024;
const SHA = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const HOOKS_OFF = process.platform === "win32" ? "NUL" : "/dev/null";

type GitResult = {
  ok: boolean;
  code: number | null;
  out: string;
  cut: boolean;
  timedOut: boolean;
  aborted: boolean;
};

function fail(message: string): never {
  throw new Error(message);
}

function errno(err: unknown): string | undefined {
  if (typeof err === "object" && err !== null && "code" in err) {
    const code = (err as { code: unknown }).code;
    if (typeof code === "string") return code;
  }
  return undefined;
}

function driveOf(path: string): string | null {
  const match = /^([A-Za-z]):/.exec(path);
  return match ? match[1]!.toUpperCase() : null;
}

function localAbsolute(path: string): boolean {
  if (process.platform === "win32") return /^[A-Za-z]:[\\/]/.test(path);
  return path.startsWith("/");
}

function unsupportedPath(path: string): boolean {
  if (path.startsWith("\\\\") || path.startsWith("//") || path.startsWith("\\")) return true;
  if (process.platform !== "win32" && (path === "/dev" || path.startsWith("/dev/"))) return true;
  return false;
}

function acceptedAbsolute(value: string): string {
  if (typeof value !== "string") fail("The path is invalid.");
  if (!value || value.length > MAX_PATH || /[\0-\x1f\x7f]/.test(value)) fail("The path is invalid.");
  if (!localAbsolute(value) || unsupportedPath(value) || !isAbsolute(value)) fail("The path is invalid.");
  const path = resolve(value);
  if (!path || path.length > MAX_PATH || !localAbsolute(path) || unsupportedPath(path)) fail("The path is invalid.");
  return path;
}

function samePath(left: string, right: string): boolean {
  const a = resolve(left);
  const b = resolve(right);
  if (process.platform === "win32") {
    const aDrive = driveOf(a);
    const bDrive = driveOf(b);
    if (aDrive && bDrive && aDrive !== bDrive) return false;
    return a.toLowerCase() === b.toLowerCase();
  }
  return a === b;
}

function isInsideOrEqual(parent: string, child: string): boolean {
  const base = resolve(parent);
  const resolved = resolve(child);
  if (process.platform === "win32") {
    const baseDrive = driveOf(base);
    const childDrive = driveOf(resolved);
    if (baseDrive && childDrive && baseDrive !== childDrive) return false;
  }
  if (samePath(base, resolved)) return true;
  const prefix = base.endsWith(sep) ? base : base + sep;
  if (process.platform === "win32") return resolved.toLowerCase().startsWith(prefix.toLowerCase());
  return resolved.startsWith(prefix);
}

function ownedByCurrentUser(stat: { uid: number | bigint }): boolean {
  if (process.platform === "win32") return true;
  const uid = process.getuid?.();
  return uid !== undefined && Number(stat.uid) === uid;
}

export async function lstatOrNull(path: string): Promise<Awaited<ReturnType<typeof lstat>> | null> {
  try {
    return await lstat(path);
  } catch (err) {
    if (errno(err) === "ENOENT") return null;
    fail("The path could not be inspected.");
  }
}

async function realDirectory(path: string, missingMessage: string): Promise<string> {
  const stat = await lstatOrNull(path);
  if (stat === null || stat.isSymbolicLink() || !stat.isDirectory()) fail(missingMessage);
  if (!ownedByCurrentUser(stat)) fail(missingMessage);
  let real: string;
  try {
    real = await realpath(path);
  } catch {
    fail(missingMessage);
  }
  const realStat = await lstatOrNull(real);
  if (realStat === null || realStat.isSymbolicLink() || !realStat.isDirectory()) fail(missingMessage);
  if (!ownedByCurrentUser(realStat)) fail(missingMessage);
  return real;
}

function sessionFolder(sessionId: string): string {
  if (typeof sessionId !== "string" || !UUID.test(sessionId.toLowerCase())) fail("The session id is invalid.");
  return sessionId.toLowerCase();
}

function approvedCommit(base: string): string {
  if (typeof base !== "string") fail("The approved commit is invalid.");
  const sha = base.toLowerCase();
  if (!SHA.test(sha)) fail("The approved commit is invalid.");
  return sha;
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) fail("The team worktree request was cancelled.");
}

function gitArgs(args: readonly string[]): string[] {
  return gitSafeArgs(["-c", `core.hooksPath=${HOOKS_OFF}`, "-c", "advice.detachedHead=false", ...args]);
}

export function runGit(
  cwd: string,
  args: readonly string[],
  cap: number,
  timeoutMs: number = PROBE_MS,
  signal?: AbortSignal,
): Promise<GitResult> {
  throwIfAborted(signal);
  return new Promise((resolvePromise) => {
    const child = spawn("git", gitArgs(args), {
      cwd,
      shell: false,
      windowsHide: true,
      timeout: timeoutMs,
      stdio: ["ignore", "pipe", "pipe"],
      env: sanitizedGitEnv(),
      ...(signal ? { signal } : {}),
    });
    const chunks: Buffer[] = [];
    let size = 0;
    let cut = false;
    let settled = false;
    let timedOut = false;
    const finish = (code: number | null, aborted: boolean): void => {
      if (settled) return;
      settled = true;
      const text = decodeUtf8(Buffer.concat(chunks, size));
      resolvePromise({
        ok: !cut && !timedOut && !aborted && code === 0 && text !== null,
        code,
        out: text ?? "",
        cut: cut || text === null,
        timedOut,
        aborted,
      });
    };
    child.stdout.on("data", (chunk: Buffer) => {
      if (cut) return;
      const room = cap - size;
      if (chunk.length <= room) {
        chunks.push(chunk);
        size += chunk.length;
        return;
      }
      if (room > 0) {
        chunks.push(chunk.subarray(0, room));
        size += room;
      }
      cut = true;
      child.kill("SIGKILL");
    });
    child.stderr.resume();
    child.on("error", (err: NodeJS.ErrnoException) => {
      // Abort emits an error before the process has necessarily released
      // the worktree directory. Wait for close before running any cleanup.
      if (err.name === "AbortError" || errno(err) === "ABORT_ERR") return;
      if (err.code === "ETIMEDOUT" || err.name === "TimeoutError") timedOut = true;
      finish(null, Boolean(signal?.aborted));
    });
    child.on("close", (code, killedSignal) => {
      if (killedSignal === "SIGTERM" && code === null) timedOut = true;
      finish(code, Boolean(signal?.aborted));
    });
  });
}

function gitFailure(result: GitResult, fallback: string): never {
  if (result.aborted) fail("The team worktree request was cancelled.");
  if (result.timedOut) fail("The Git operation timed out.");
  fail(fallback);
}

async function gitText(
  cwd: string,
  args: readonly string[],
  cap: number,
  timeoutMs: number,
  fallback: string,
  signal?: AbortSignal,
): Promise<string> {
  const result = await runGit(cwd, args, cap, timeoutMs, signal);
  if (!result.ok) gitFailure(result, fallback);
  return result.out.replace(/\r\n/g, "\n");
}

async function gitLine(
  cwd: string,
  args: readonly string[],
  fallback: string,
  signal?: AbortSignal,
): Promise<string> {
  const text = await gitText(cwd, args, TEXT_CAP, PROBE_MS, fallback, signal);
  const lines = text.split("\n");
  if (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
  if (lines.length !== 1 || lines[0] === undefined || lines[0].length === 0) fail(fallback);
  return lines[0];
}

async function verifiedCheckout(root: string): Promise<string> {
  const input = acceptedAbsolute(root);
  const stat = await lstatOrNull(input);
  if (stat === null || stat.isSymbolicLink() || !stat.isDirectory()) {
    fail("The project folder is not a verified Git checkout root.");
  }
  if (!ownedByCurrentUser(stat)) fail("The project folder is not a verified Git checkout root.");
  const top = await gitWorkTreeRoot(input);
  if (!top) fail("The project folder is not a verified Git checkout root.");
  let realInput: string;
  try {
    realInput = await realpath(input);
  } catch {
    fail("The project folder is not a verified Git checkout root.");
  }
  if (!samePath(top, realInput)) fail("The project folder is not a verified Git checkout root.");
  return top;
}

async function verifiedProfile(profile: string): Promise<string> {
  const input = acceptedAbsolute(profile);
  return realDirectory(input, "The profile folder is not available.");
}

async function headCommit(root: string, signal?: AbortSignal): Promise<string> {
  const sha = (await gitLine(root, ["rev-parse", "--verify", "HEAD^{commit}"], "The approved commit is not available.", signal)).toLowerCase();
  if (!SHA.test(sha)) fail("The approved commit is not available.");
  return sha;
}

async function resolveCommit(root: string, base: string, signal?: AbortSignal): Promise<string> {
  const sha = approvedCommit(base);
  const resolved = (
    await gitLine(root, ["rev-parse", "--verify", `${sha}^{commit}`], "The approved commit is not available.", signal)
  ).toLowerCase();
  if (resolved !== sha) fail("The approved commit is not available.");
  return sha;
}

async function gitPath(root: string, spec: string, signal?: AbortSignal): Promise<string> {
  const reported = await gitLine(root, ["rev-parse", spec], "The team worktree could not be verified.", signal);
  const absolute = isAbsolute(reported) ? reported : resolve(root, reported);
  try {
    return await realpath(absolute);
  } catch {
    fail("The team worktree could not be verified.");
  }
}

async function commonDir(root: string, signal?: AbortSignal): Promise<string> {
  return gitPath(root, "--git-common-dir", signal);
}

async function indexFingerprint(root: string, signal?: AbortSignal): Promise<string> {
  const reported = await gitLine(root, ["rev-parse", "--git-path", "index"], "The source checkout could not be inspected.", signal);
  const absolute = isAbsolute(reported) ? reported : resolve(root, reported);
  try {
    const buf = await readFile(absolute);
    if (buf.length > INDEX_CAP) fail("The source checkout could not be inspected.");
    return createHash("sha256").update(buf).digest("hex");
  } catch (err) {
    if (errno(err) === "ENOENT") return "";
    fail("The source checkout could not be inspected.");
  }
}

async function sourceSnapshot(root: string, signal?: AbortSignal): Promise<{ head: string; index: string }> {
  const [head, index] = await Promise.all([headCommit(root, signal), indexFingerprint(root, signal)]);
  return { head, index };
}

function parseWorktreePaths(text: string): string[] {
  const paths: string[] = [];
  for (const line of text.split("\n")) {
    if (line.startsWith("worktree ")) {
      const path = line.slice("worktree ".length);
      if (!path) fail("The Git worktree list is ambiguous.");
      paths.push(path);
    }
  }
  if (paths.length === 0) fail("The Git worktree list is ambiguous.");
  return paths;
}

async function listedWorktrees(root: string, signal?: AbortSignal): Promise<string[]> {
  const text = await gitText(
    root,
    ["worktree", "list", "--porcelain"],
    LIST_CAP,
    PROBE_MS,
    "The Git worktree list is ambiguous.",
    signal,
  );
  const listed = parseWorktreePaths(text.replace(/\r\n/g, "\n"));
  const real: string[] = [];
  const seen = new Set<string>();
  for (const path of listed) {
    let canonical: string;
    try {
      canonical = await realpath(isAbsolute(path) ? path : resolve(root, path));
    } catch {
      continue;
    }
    const key = process.platform === "win32" ? canonical.toLowerCase() : canonical;
    if (seen.has(key)) fail("The Git worktree list is ambiguous.");
    seen.add(key);
    real.push(canonical);
  }
  return real;
}

async function assertListedOnce(root: string, target: string, signal?: AbortSignal): Promise<void> {
  const listed = await listedWorktrees(root, signal);
  const matches = listed.filter((path) => samePath(path, target));
  if (matches.length !== 1) fail("The team worktree could not be verified.");
  if (!listed.some((path) => samePath(path, root))) fail("The Git worktree list is ambiguous.");
}

async function worktreesDirectory(profile: string, create: boolean): Promise<string> {
  const dir = join(profile, "worktrees");
  const existing = await lstatOrNull(dir);
  if (existing === null) {
    if (!create) fail("The team worktree could not be verified.");
    try {
      await mkdir(dir, { mode: 0o700 });
    } catch (err) {
      if (errno(err) !== "EEXIST") fail("The team worktree path is not available.");
    }
  }
  return realDirectory(dir, "The team worktree path is not available.");
}

function trustedTarget(profile: string, sessionId: string): string {
  return join(profile, "worktrees", sessionFolder(sessionId));
}

async function assertDetachedHead(worktree: string, message: string, signal?: AbortSignal): Promise<void> {
  const result = await runGit(worktree, ["symbolic-ref", "-q", "HEAD"], TEXT_CAP, PROBE_MS, signal);
  if (result.aborted) fail("The team worktree request was cancelled.");
  if (result.timedOut) fail("The Git operation timed out.");
  if (result.ok || result.code !== 1) fail(message);
}

async function assertGitFile(worktree: string): Promise<void> {
  const stat = await lstatOrNull(join(worktree, ".git"));
  if (stat === null || stat.isSymbolicLink() || stat.isDirectory() || !stat.isFile()) {
    fail("The team worktree could not be verified.");
  }
}

async function isAncestor(worktree: string, base: string, head: string, signal?: AbortSignal): Promise<boolean> {
  if (base === head) return true;
  const result = await runGit(worktree, ["merge-base", "--is-ancestor", base, head], TEXT_CAP, PROBE_MS, signal);
  if (result.aborted) fail("The team worktree request was cancelled.");
  if (result.timedOut) fail("The Git operation timed out.");
  if (result.cut) fail("The team worktree could not be verified.");
  return result.code === 0;
}

async function statusRecords(worktree: string, signal?: AbortSignal): Promise<string> {
  const result = await runGit(
    worktree,
    ["status", "--porcelain=v1", "-z", "--ignored", "--untracked-files=all"],
    STATUS_CAP,
    PROBE_MS,
    signal,
  );
  if (!result.ok) gitFailure(result, "The team worktree could not be inspected.");
  return result.out;
}

async function reflogCommits(worktree: string, signal?: AbortSignal): Promise<string[]> {
  const text = await gitText(
    worktree,
    ["reflog", "show", "--format=%H", "HEAD"],
    TEXT_CAP,
    PROBE_MS,
    "The team worktree could not be inspected.",
    signal,
  );
  return text
    .split("\n")
    .map((line) => line.trim().toLowerCase())
    .filter((line) => line.length > 0);
}

async function removeEmptyLeftover(target: string): Promise<void> {
  const stat = await lstatOrNull(target);
  if (stat === null || stat.isSymbolicLink() || !stat.isDirectory()) return;
  try {
    const names = await readdir(target);
    if (names.length === 0) await rmdir(target);
  } catch {
    // Leave any leftover data in place.
  }
}

async function trySafeRemove(root: string, target: string, signal?: AbortSignal): Promise<boolean> {
  const result = await runGit(root, ["worktree", "remove", target], TEXT_CAP, WORKTREE_MS, signal);
  if (result.ok) {
    const leftover = await lstatOrNull(target);
    return leftover === null;
  }
  return false;
}

export async function teamBase(root: string): Promise<string> {
  const checkout = await verifiedCheckout(root);
  return headCommit(checkout);
}

export async function createTeamWorktree(
  profile: string,
  root: string,
  sessionId: string,
  base: string,
  signal?: AbortSignal,
): Promise<string> {
  throwIfAborted(signal);
  const folder = sessionFolder(sessionId);
  const checkout = await verifiedCheckout(root);
  const profileReal = await verifiedProfile(profile);
  if (isInsideOrEqual(checkout, profileReal)) fail("The profile folder cannot be stored inside the project checkout.");
  const approved = await resolveCommit(checkout, base, signal);
  const before = await sourceSnapshot(checkout, signal);
  const parent = await worktreesDirectory(profileReal, true);
  if (isInsideOrEqual(checkout, parent)) fail("The profile folder cannot be stored inside the project checkout.");
  const target = join(parent, folder);
  if (!samePath(target, trustedTarget(profileReal, folder))) fail("The team worktree path is not available.");
  if (isInsideOrEqual(checkout, target)) fail("The profile folder cannot be stored inside the project checkout.");
  const existing = await lstatOrNull(target);
  if (existing !== null) fail("The team worktree already exists.");
  const listed = await listedWorktrees(checkout, signal);
  if (listed.some((path) => samePath(path, target))) fail("The team worktree already exists.");
  if (!listed.some((path) => samePath(path, checkout))) fail("The Git worktree list is ambiguous.");

  const added = await runGit(
    checkout,
    ["worktree", "add", "--detach", target, approved],
    TEXT_CAP,
    WORKTREE_MS,
    signal,
  );
  if (!added.ok) {
    // Never remove a checkout just because Git reported a failed add. Another
    // process may have claimed this path after the existence check.
    await removeEmptyLeftover(target);
    gitFailure(added, "The team worktree could not be created.");
  }

  try {
    const created = await verifyTeamWorktree(profileReal, checkout, folder, approved, signal);
    if (created.head !== approved) fail("The team worktree could not be created.");
    const after = await sourceSnapshot(checkout, signal);
    if (after.head !== before.head || after.index !== before.index) {
      fail("The source checkout changed during worktree setup.");
    }
    return created.checkout;
  } catch (err) {
    const current = await lstatOrNull(target);
    if (current !== null && !current.isSymbolicLink() && current.isDirectory()) {
      try {
        const head = await headCommit(target);
        const dirty = await statusRecords(target);
        if (head === approved && dirty.length === 0) await trySafeRemove(checkout, target);
      } catch {
        // Skip cleanup when the leftover worktree is not clearly untouched.
      }
    }
    throw err;
  }
}

export type DetachedWorktree = Readonly<{ checkout: string; approved: string; head: string }>;

// This result is for one operation. Recheck the checkout on every request.
export async function verifyTeamWorktree(
  profile: string,
  root: string,
  sessionId: string,
  base: string,
  signal?: AbortSignal,
): Promise<DetachedWorktree> {
  const folder = sessionFolder(sessionId);
  const checkout = await verifiedCheckout(root);
  const profileReal = await verifiedProfile(profile);
  if (isInsideOrEqual(checkout, profileReal)) fail("The profile folder cannot be stored inside the project checkout.");
  const approved = await resolveCommit(checkout, base, signal);
  const parent = await worktreesDirectory(profileReal, false);
  const target = join(parent, folder);
  if (!samePath(target, trustedTarget(profileReal, folder))) fail("The team worktree could not be verified.");
  const realTarget = await realDirectory(target, "The team worktree could not be verified.");
  if (!samePath(realTarget, target)) fail("The team worktree could not be verified.");
  if (isInsideOrEqual(checkout, realTarget)) fail("The team worktree could not be verified.");
  const verified = await inspectDetached(realTarget, approved, signal);
  if (!samePath(verified.checkout, realTarget)) fail("The team worktree could not be verified.");
  const [sourceCommon, worktreeCommon] = await Promise.all([commonDir(checkout, signal), commonDir(realTarget, signal)]);
  if (!samePath(sourceCommon, worktreeCommon)) fail("The team worktree could not be verified.");
  await assertListedOnce(checkout, realTarget, signal);
  return verified;
}

// The review path and later worker turns must accept the same checkout state.
export async function inspectDetached(root: string, base: string, signal?: AbortSignal): Promise<DetachedWorktree> {
  const approved = approvedCommit(base);
  const checkout = await verifiedCheckout(root);
  await assertGitFile(checkout);
  const [head] = await Promise.all([
    headCommit(checkout, signal),
    assertDetachedHead(checkout, "The team worktree could not be verified.", signal),
  ]);
  if (!(await isAncestor(checkout, approved, head, signal))) fail("The team worktree could not be verified.");
  return { checkout, approved, head };
}

export async function removeCleanTeamWorktree(
  profile: string,
  root: string,
  sessionId: string,
  base: string,
): Promise<void> {
  const approved = approvedCommit(base);
  const checkout = await verifiedCheckout(root);
  const { checkout: path } = await verifyTeamWorktree(profile, root, sessionId, approved);
  const head = await headCommit(path);
  if (head !== approved) fail("The team worktree is not clean enough to remove.");
  await assertDetachedHead(path, "The team worktree is not clean enough to remove.");
  const dirty = await statusRecords(path);
  if (dirty.length > 0) fail("The team worktree is not clean enough to remove.");
  const reflog = await reflogCommits(path);
  if (reflog.some((sha) => sha !== approved)) fail("The team worktree is not clean enough to remove.");
  const removed = await trySafeRemove(checkout, path);
  if (!removed) fail("The team worktree could not be removed.");
}
