import { gitWorkTreeRoot, spawnGit } from "./gitEnv";

export type GitFile = {
  path: string;
  status: string;
  from?: string;
};

export type GitInfo = {
  branch: string;
  files: GitFile[];
  diff: string;
  truncated: boolean;
};

const CAP = 90_000;
const MAX_FILES = 150;
const DIFF_FLAGS = ["--no-ext-diff", "--no-textconv", "--no-color", "--src-prefix=a/", "--dst-prefix=b/"];

function runGit(
  cwd: string,
  args: string[],
  cap: number,
): Promise<{ ok: boolean; out: string; cut: boolean }> {
  return new Promise((resolve) => {
    const child = spawnGit(cwd, args);
    let out = "";
    let cut = false;
    let settled = false;
    const finish = (ok: boolean): void => {
      if (settled) return;
      settled = true;
      resolve({ ok, out, cut });
    };
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      if (cut) return;
      const room = cap - out.length;
      if (chunk.length <= room) {
        out += chunk;
        return;
      }
      out += chunk.slice(0, Math.max(0, room));
      cut = true;
      child.kill("SIGKILL");
    });
    child.stderr.resume();
    child.on("error", () => finish(false));
    child.on("close", (code) => finish(cut || code === 0));
  });
}

function renameOrCopy(status: string): boolean {
  return status.includes("R") || status.includes("C");
}

export function parseStatus(raw: string): { files: GitInfo["files"]; more: boolean } {
  const files: GitInfo["files"] = [];
  let more = false;
  const parts = raw.split("\0");
  for (let i = 0; i < parts.length; i++) {
    const entry = parts[i];
    if (!entry || entry.length < 4) continue;
    const status = entry.slice(0, 2);
    // porcelain v1 -z prints the destination first, then the source.
    const path = entry.slice(3);
    const file: GitFile = { path, status };
    if (renameOrCopy(status)) {
      const from = parts[++i];
      if (from) file.from = from;
    }
    if (files.length < MAX_FILES) files.push(file);
    else more = true;
  }
  return { files, more };
}

async function currentBranch(root: string): Promise<string> {
  const branchRun = await runGit(root, ["branch", "--show-current"], 512);
  let branch = branchRun.out.trim();
  if (!branch) {
    branch = (await runGit(root, ["rev-parse", "--short", "HEAD"], 128)).out.trim() || "HEAD";
  }
  return branch;
}

export async function inspectGitBranch(cwd: string): Promise<string | null> {
  try {
    const root = await gitWorkTreeRoot(cwd);
    if (!root) return null;
    return await currentBranch(root);
  } catch {
    return null;
  }
}

export async function inspectGit(cwd: string): Promise<GitInfo | null> {
  try {
    const root = await gitWorkTreeRoot(cwd);
    if (!root) return null;

    const branch = await currentBranch(root);

    const status = await runGit(root, ["status", "--porcelain=v1", "-z", "-uall"], 512_000);
    if (!status.ok) return null;
    const complete = status.cut ? status.out.slice(0, status.out.lastIndexOf("\0") + 1) : status.out;
    const { files, more } = parseStatus(complete);

    const head = await runGit(root, ["rev-parse", "--verify", "HEAD"], 128);
    let diff = "";
    let cut = false;
    if (head.ok) {
      const d = await runGit(root, ["diff", "HEAD", ...DIFF_FLAGS], CAP);
      diff = d.out;
      cut = d.cut || !d.ok;
    } else {
      const staged = await runGit(root, ["diff", "--cached", ...DIFF_FLAGS], CAP);
      diff = staged.out;
      cut = staged.cut || !staged.ok;
      if (!cut && diff.length < CAP) {
        const unstaged = await runGit(root, ["diff", ...DIFF_FLAGS], CAP - diff.length);
        diff += unstaged.out;
        cut = unstaged.cut || !unstaged.ok;
      } else if (diff.length >= CAP) {
        cut = true;
      }
    }

    return { branch, files, diff, truncated: more || status.cut || cut };
  } catch {
    return null;
  }
}
