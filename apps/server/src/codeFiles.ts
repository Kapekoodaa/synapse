import { decodeUtf8, gitWorkTreeRoot, runGitBytes as runGit } from "./gitEnv";
import { permitsSourcePath } from "../../../packages/shared/src/sourcePath";

const LIST_CAP = 2_000_000;
const MAX_LISTED = 2_000;
const MAX_FILE = 1024 * 1024;
const STATUS_CAP = 8192;
const OID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const STAGE_LINE = /^([0-7]{6}) ((?:[0-9a-f]{40}|[0-9a-f]{64})) ([0-3])\t(.+)$/;
const REGULAR_MODE = /^(?:100644|100755)$/;
type IndexFile = { path: string; oid: string };

function fail(message: string): never {
  throw new Error(message);
}

function allowedSource(path: string): boolean {
  return permitsSourcePath(path, process.platform === "win32");
}

function completeRecords(buf: Buffer, cut: boolean): Buffer {
  if (buf.length === 0) return buf;
  const last = buf.lastIndexOf(0);
  if (last < 0) return Buffer.alloc(0);
  if (!cut && last === buf.length - 1) return buf;
  return buf.subarray(0, last + 1);
}

function parseIndex(buf: Buffer, cut: boolean): { files: IndexFile[]; incomplete: boolean } {
  const complete = completeRecords(buf, cut);
  const files: IndexFile[] = [];
  const seen = new Set<string>();
  let offset = 0;
  while (offset < complete.length) {
    const end = complete.indexOf(0, offset);
    if (end < 0) break;
    const raw = complete.subarray(offset, end);
    offset = end + 1;
    if (raw.length === 0) continue;
    const line = decodeUtf8(raw);
    if (line === null) continue;
    const match = STAGE_LINE.exec(line);
    if (!match) continue;
    const mode = match[1];
    const oid = match[2];
    const stage = match[3];
    const path = match[4];
    if (mode === undefined || oid === undefined || stage === undefined || path === undefined) continue;
    if (stage !== "0" || !REGULAR_MODE.test(mode) || !OID.test(oid) || !allowedSource(path)) continue;
    if (seen.has(path)) continue;
    seen.add(path);
    files.push({ path, oid });
  }
  return { files, incomplete: cut || complete.length !== buf.length };
}

async function repoRoot(root: string): Promise<string> {
  const resolved = await gitWorkTreeRoot(root);
  if (!resolved) fail("This folder is not a Git repository root.");
  return resolved;
}

async function readIndex(root: string): Promise<{ files: IndexFile[]; incomplete: boolean }> {
  const listed = await runGit(root, ["ls-files", "--stage", "-z"], LIST_CAP);
  if (!listed.ok && !listed.cut) fail("Source files could not be listed.");
  return parseIndex(listed.out, listed.cut || !listed.ok);
}

async function readIndexPath(root: string, path: string): Promise<IndexFile> {
  const listed = await runGit(root, ["ls-files", "--stage", "-z", "--", path], LIST_CAP);
  if (listed.cut || !listed.ok) fail("This file cannot be read.");
  const parsed = parseIndex(listed.out, false);
  if (parsed.incomplete || parsed.files.length !== 1) fail("This file cannot be read.");
  const entry = parsed.files[0];
  if (!entry || entry.path !== path) fail("This file cannot be read.");
  return entry;
}

function firstStatus(buf: Buffer): { status: string; path: string } | null {
  if (buf.length === 0) return null;
  const complete = completeRecords(buf, false);
  if (complete.length === 0) return null;
  const end = complete.indexOf(0);
  if (end < 4) return null;
  const raw = complete.subarray(0, end);
  const line = decodeUtf8(raw);
  if (line === null || line.length < 4) return null;
  return { status: line.slice(0, 2), path: line.slice(3) };
}

async function rejectUnreadableIndexState(root: string, path: string): Promise<void> {
  const status = await runGit(root, ["status", "--porcelain=v1", "-z", "--", path], STATUS_CAP);
  if (status.cut || !status.ok) fail("This file cannot be read.");
  const entry = firstStatus(status.out);
  if (!entry) return;
  if (entry.path !== path) fail("This file cannot be read.");
  if (entry.status === " A") fail("This file cannot be read.");
  if (entry.status.includes("U") || entry.status === "AA" || entry.status === "DD") {
    fail("This file cannot be read.");
  }
}

function readBlob(root: string, oid: string): Promise<Buffer> {
  if (!OID.test(oid)) fail("This file cannot be read.");
  return runGit(root, ["cat-file", "blob", oid], MAX_FILE).then((blob) => {
    if (blob.cut) fail("This file is too large to read.");
    if (!blob.ok) fail("This file cannot be read.");
    if (blob.out.length > MAX_FILE) fail("This file is too large to read.");
    return blob.out;
  });
}

export async function listCodeFiles(root: string): Promise<{ files: string[]; truncated: boolean }> {
  const repo = await repoRoot(root);
  const index = await readIndex(repo);
  const files = index.files.map((file) => file.path);
  files.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const truncated = index.incomplete || files.length > MAX_LISTED;
  return { files: truncated && files.length > MAX_LISTED ? files.slice(0, MAX_LISTED) : files, truncated };
}

export async function readCodeFile(
  root: string,
  path: string,
): Promise<{ path: string; text: string }> {
  if (!allowedSource(path)) fail("This file cannot be read.");
  const repo = await repoRoot(root);
  const entry = await readIndexPath(repo, path);
  await rejectUnreadableIndexState(repo, path);
  const blob = await readBlob(repo, entry.oid);
  if (blob.includes(0)) fail("This file cannot be read.");
  const text = decodeUtf8(blob);
  if (text === null) fail("This file cannot be read.");
  return { path: entry.path, text };
}
