import { createHash } from "node:crypto";
import { open } from "node:fs/promises";
import { join } from "node:path";
import { permitsSourcePath } from "../../../packages/shared/src/sourcePath";
import { parseStatus, type GitFile, type GitInfo } from "./git";
import { decodeUtf8 } from "./gitEnv";
import { inspectDetached, lstatOrNull, runGit, type DetachedWorktree } from "./teamWorktrees";

const CAP = 90_000;
const MAX_FILES = 150;
const STATUS_CAP = 512_000;
const DIFF_FLAGS = ["--no-ext-diff", "--no-textconv", "--no-color", "--src-prefix=a/", "--dst-prefix=b/"];
function fail(message: string): never {
  throw new Error(message);
}

function completeRecords(raw: string, cut: boolean): string {
  if (!raw || !cut) return raw;
  const end = raw.lastIndexOf("\0");
  return end < 0 ? "" : raw.slice(0, end + 1);
}

function parseNameStatus(raw: string): GitFile[] {
  const files: GitFile[] = [];
  const parts = raw.split("\0");
  for (let i = 0; i < parts.length; i++) {
    const status = parts[i];
    if (!status) continue;
    const code = status[0] ?? "";
    if (code === "R" || code === "C") {
      const from = parts[++i];
      const path = parts[++i];
      if (!path) continue;
      const file: GitFile = { path, status: `${code} ` };
      if (from) file.from = from;
      files.push(file);
      continue;
    }
    const path = parts[++i];
    if (!path) continue;
    if (code === "A") files.push({ path, status: "A " });
    else if (code === "D") files.push({ path, status: " D" });
    else if (code === "T") files.push({ path, status: " T" });
    else files.push({ path, status: " M" });
  }
  return files;
}

function binaryDiff(diff: string): boolean {
  for (const raw of diff.split(/\r?\n/)) {
    if (raw === "GIT binary patch" || raw.startsWith("Binary files ")) return true;
  }
  return false;
}

function needsQuote(path: string): boolean {
  for (let i = 0; i < path.length; i++) {
    const code = path.charCodeAt(i);
    if (code < 32 || code === 127 || path[i] === '"' || path[i] === "\\") return true;
  }
  return false;
}

function gitQuote(value: string): string {
  let out = '"';
  for (const byte of Buffer.from(value, "utf8")) {
    if (byte === 34) out += '\\"';
    else if (byte === 92) out += "\\\\";
    else if (byte === 9) out += "\\t";
    else if (byte === 10) out += "\\n";
    else if (byte === 13) out += "\\r";
    else if (byte < 32 || byte === 127 || byte >= 128) out += `\\${byte.toString(8).padStart(3, "0")}`;
    else out += String.fromCharCode(byte);
  }
  return `${out}"`;
}

function diffSide(prefix: "a" | "b", path: string): string {
  const value = `${prefix}/${path}`;
  return needsQuote(path) ? gitQuote(value) : value;
}

function markerPath(prefix: "a" | "b", path: string): string {
  const side = diffSide(prefix, path);
  return !needsQuote(path) && path.includes(" ") ? `${side}\t` : side;
}

function blobOid(buf: Buffer, format: "sha1" | "sha256"): string {
  return createHash(format).update(`blob ${buf.length}\0`).update(buf).digest("hex");
}

function newFilePatch(path: string, text: string, buf: Buffer, mode: string, format: "sha1" | "sha256"): string {
  const oid = blobOid(buf, format).slice(0, 7);
  const header = [
    `diff --git ${diffSide("a", path)} ${diffSide("b", path)}`,
    `new file mode ${mode}`,
    `index 0000000..${oid}`,
  ];
  if (text.length === 0) return `${header.join("\n")}\n`;
  const newline = text.endsWith("\n");
  const body = newline ? text.slice(0, -1) : text;
  const lines = body.split("\n");
  const hunk = lines.length === 1 ? "@@ -0,0 +1 @@" : `@@ -0,0 +1,${lines.length} @@`;
  const rows = [header.join("\n"), "--- /dev/null", `+++ ${markerPath("b", path)}`, hunk];
  for (const line of lines) rows.push(`+${line}`);
  if (!newline) rows.push("\\ No newline at end of file");
  return `${rows.join("\n")}\n`;
}

function diskPath(root: string, rel: string): string {
  return join(root, ...rel.split("/"));
}

async function safeRegularFile(
  root: string,
  rel: string,
): Promise<{ size: number; mode: number } | null> {
  if (!rel || rel.includes("\0") || rel.startsWith("/") || rel.split("/").some((part) => !part || part === "." || part === "..")) {
    return null;
  }
  if (process.platform === "win32" && (rel.includes("\\") || rel.includes(":"))) return null;
  let current = root;
  const parts = rel.split("/");
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    if (!part) return null;
    current = join(current, part);
    const stat = await lstatOrNull(current);
    if (stat === null || stat.isSymbolicLink()) return null;
    if (i < parts.length - 1) {
      if (!stat.isDirectory()) return null;
      continue;
    }
    if (!stat.isFile()) return null;
    return { size: Number(stat.size), mode: Number(stat.mode) };
  }
  return null;
}

async function readVerifiedFile(root: string, rel: string, expectedSize: number): Promise<Buffer | null> {
  const full = diskPath(root, rel);
  let handle: Awaited<ReturnType<typeof open>> | undefined;
  try {
    handle = await open(full, "r");
    const stat = await handle.stat();
    if (!stat.isFile() || stat.isSymbolicLink() || Number(stat.size) !== expectedSize) return null;
    const buf = Buffer.alloc(expectedSize);
    const { bytesRead } = await handle.read(buf, 0, expectedSize, 0);
    if (bytesRead !== expectedSize) return null;
    const again = await lstatOrNull(full);
    if (again === null || again.isSymbolicLink() || !again.isFile() || Number(again.size) !== expectedSize) return null;
    return buf;
  } catch {
    return null;
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

function fileMode(mode: number): string {
  if (process.platform !== "win32" && (mode & 0o111) !== 0) return "100755";
  return "100644";
}

function appendPatch(diff: string, patch: string): { diff: string; appended: boolean } {
  const next = diff && !diff.endsWith("\n") ? `${diff}\n${patch}` : `${diff}${patch}`;
  if (next.length > CAP) return { diff, appended: false };
  return { diff: next, appended: true };
}

async function listChanges(checkout: string, approved: string) {
  const [statusRun, namesRun] = await Promise.all([
    runGit(checkout, ["status", "--porcelain=v1", "-z", "-uall"], STATUS_CAP),
    runGit(checkout, ["diff", "--name-status", "-z", "--no-ext-diff", "--no-textconv", approved], STATUS_CAP),
  ]);
  if ((!statusRun.ok && !statusRun.cut) || (!namesRun.ok && !namesRun.cut)) {
    fail("The team worktree could not be inspected.");
  }
  const status = parseStatus(completeRecords(statusRun.out, statusRun.cut));
  const tracked = parseNameStatus(completeRecords(namesRun.out, namesRun.cut));
  const listed = new Set(tracked.map((file) => file.path));
  const files: GitFile[] = [];
  let more = status.more || namesRun.cut || statusRun.cut || !statusRun.ok || !namesRun.ok;
  for (const file of tracked) {
    if (files.length < MAX_FILES) files.push(file);
    else more = true;
  }
  const fresh: string[] = [];
  for (const entry of status.files) {
    const {path} = entry;
    if (entry.status !== "??") {
      // Restoring a staged file's working copy to the base can leave a dirty
      // index and no base diff. Never present that as a clean checkout.
      if (!listed.has(path)) {
        if (files.length < MAX_FILES) files.push(entry);
        listed.add(path);
        more = true;
      }
      continue;
    }
    // A staged deletion or rename with an untracked replacement cannot be
    // represented by the tracked diff alone. Keep the review read-only.
    if (listed.has(path) || files.length >= MAX_FILES) {
      more = true;
      continue;
    }
    fresh.push(path);
    listed.add(path);
    files.push({ path, status: "??" });
  }
  return { files, fresh, more };
}

export async function teamFileNames({ checkout, approved }: DetachedWorktree): Promise<string[]> {
  const { files } = await listChanges(checkout, approved);
  return files.map(file => file.path).filter(path => permitsSourcePath(path, process.platform === "win32"));
}

export async function inspectTeamChanges({ checkout, approved, head }: DetachedWorktree): Promise<GitInfo> {
  const { files, fresh, more } = await listChanges(checkout, approved);
  const diffRun = await runGit(checkout, ["diff", approved, ...DIFF_FLAGS], CAP);
  if (!diffRun.ok && !diffRun.cut) fail("The team worktree could not be inspected.");
  let diff = diffRun.out;
  if (diff.length > CAP) diff = diff.slice(0, CAP);
  let truncated = more || diffRun.cut || !diffRun.ok || diff.length >= CAP || binaryDiff(diff);

  const format = approved.length === 64 ? "sha256" : "sha1";
  const windows = process.platform === "win32";

  for (const path of fresh) {
    if (!permitsSourcePath(path, windows)) {
      truncated = true;
      continue;
    }
    const safe = await safeRegularFile(checkout, path);
    if (safe === null || safe.size > CAP) {
      truncated = true;
      continue;
    }
    const buf = await readVerifiedFile(checkout, path, safe.size);
    if (buf === null || buf.includes(0)) {
      truncated = true;
      continue;
    }
    const text = decodeUtf8(buf);
    if (text === null) {
      truncated = true;
      continue;
    }
    const patch = newFilePatch(path, text, buf, fileMode(safe.mode), format);
    const appended = appendPatch(diff, patch);
    if (!appended.appended) {
      truncated = true;
      continue;
    }
    diff = appended.diff;
  }

  const after = await inspectDetached(checkout, approved);
  if (after.checkout !== checkout || after.head !== head) fail("The team worktree could not be verified.");
  return { branch: head.slice(0, 8), files, diff, truncated };
}
