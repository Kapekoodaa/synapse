import { spawn } from "node:child_process";
import { realpath } from "node:fs/promises";

export type GitInfo = {
  branch: string;
  files: { path: string; status: string }[];
  diff: string;
  truncated: boolean;
};

const CAP = 90_000;
const MAX_FILES = 150;
const DIFF_FLAGS = ["--no-ext-diff", "--no-textconv", "--no-color"];

function runGit(
  cwd: string,
  args: string[],
  cap: number,
): Promise<{ ok: boolean; out: string; cut: boolean }> {
  return new Promise((resolve) => {
    const child = spawn(
      "git",
      ["--no-pager", "-c", "core.pager=cat", "-c", "diff.external=", "-c", "color.ui=never", ...args],
      {
        cwd,
        shell: false,
        timeout: 10_000,
        stdio: ["ignore", "pipe", "pipe"],
        env: { ...process.env, GIT_PAGER: "cat", GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0" },
      },
    );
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

function parseStatus(raw: string): { files: GitInfo["files"]; more: boolean } {
  const files: GitInfo["files"] = [];
  let more = false;
  const parts = raw.split("\0");
  for (let i = 0; i < parts.length; i++) {
    const entry = parts[i];
    if (!entry || entry.length < 4) continue;
    const status = entry.slice(0, 2);
    let path = entry.slice(3);
    if (status.includes("R") || status.includes("C")) {
      path = `${path} -> ${parts[++i] ?? ""}`;
    }
    if (files.length < MAX_FILES) files.push({ path, status });
    else more = true;
  }
  return { files, more };
}

export async function inspectGit(cwd: string): Promise<GitInfo | null> {
  try {
    const top = await runGit(cwd, ["rev-parse", "--show-toplevel"], 4096);
    if (!top.ok || !top.out.trim()) return null;
    if ((await realpath(cwd)) !== (await realpath(top.out.trim()))) return null;

    const branchRun = await runGit(cwd, ["branch", "--show-current"], 512);
    let branch = branchRun.out.trim();
    if (!branch) {
      branch = (await runGit(cwd, ["rev-parse", "--short", "HEAD"], 128)).out.trim() || "HEAD";
    }

    const status = await runGit(cwd, ["status", "--porcelain=v1", "-z", "-uall"], 512_000);
    const { files, more } = parseStatus(status.out);

    const head = await runGit(cwd, ["rev-parse", "--verify", "HEAD"], 128);
    let diff = "";
    let cut = false;
    if (head.ok) {
      const d = await runGit(cwd, ["diff", "HEAD", ...DIFF_FLAGS], CAP);
      diff = d.out;
      cut = d.cut || !d.ok;
    } else {
      const staged = await runGit(cwd, ["diff", "--cached", ...DIFF_FLAGS], CAP);
      diff = staged.out;
      cut = staged.cut || !staged.ok;
      if (!cut && diff.length < CAP) {
        const unstaged = await runGit(cwd, ["diff", ...DIFF_FLAGS], CAP - diff.length);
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
