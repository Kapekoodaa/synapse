import { spawn } from "node:child_process";
import { mkdir } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { sanitizedGitEnv } from "../apps/server/src/gitEnv";
import { inspectDetached } from "../apps/server/src/teamWorktrees";
import { inspectTeamChanges as readChanges } from "../apps/server/src/teamReview";

// Review fixtures create detached Git worktrees without a Synapse profile.
export async function inspectTeamChanges(root: string, base: string) {
  return readChanges(await inspectDetached(root, base));
}

const GIT_MS = 30_000;
const HOOKS_OFF = process.platform === "win32" ? "NUL" : "/dev/null";
const EMPTY_CONFIG = process.platform === "win32" ? "NUL" : "/dev/null";

export function isolatedGitEnv(): NodeJS.ProcessEnv {
  return {
    ...sanitizedGitEnv(),
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: EMPTY_CONFIG,
  };
}

function gitArgs(args: readonly string[]): string[] {
  return [
    "-c", `core.hooksPath=${HOOKS_OFF}`, "-c", "commit.gpgsign=false",
    "-c", "user.email=test@example.com", "-c", "user.name=Test", ...args,
  ];
}

function assertGitCwd(cwd: string): void {
  if (!isAbsolute(cwd)) throw new Error("git cwd must be an absolute temporary path");
}

export function gitOut(cwd: string, args: string[], trim = true, input?: string): Promise<string> {
  assertGitCwd(cwd);
  return new Promise((resolve, reject) => {
    const child = spawn("git", gitArgs(args), {
      cwd,
      stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"],
      windowsHide: true,
      timeout: GIT_MS,
      env: isolatedGitEnv(),
    });
    let out = "", err = "";
    child.stdout?.setEncoding("utf8").on("data", chunk => { out += chunk; });
    child.stderr?.setEncoding("utf8").on("data", chunk => { err += chunk; });
    child.on("error", reject);
    child.on("close", code => {
      if (code === 0) resolve(trim ? out.trim() : out.replace(/\r\n/g, "\n"));
      else reject(new Error(`git ${args[0]} exited ${String(code)}: ${err.trim().slice(0, 500)}`));
    });
    if (input !== undefined) {
      child.stdin?.on("error", reject);
      child.stdin?.end(input);
    }
  });
}

export async function runGit(cwd: string, args: string[], input?: string): Promise<void> {
  await gitOut(cwd, args, true, input);
}

export async function commitAll(dir: string, message: string): Promise<void> {
  await runGit(dir, ["add", "-A"]);
  await runGit(dir, ["commit", "-q", "-m", message]);
}

export async function initRepo(parent: string, name: string): Promise<string> {
  const dir = join(parent, name);
  await mkdir(dir, { recursive: true });
  await runGit(dir, ["init", "-q", "--template="]);
  await runGit(dir, ["config", "core.quotepath", "false"]);
  await runGit(dir, ["config", "core.autocrlf", "false"]);
  await runGit(dir, ["config", "commit.gpgsign", "false"]);
  return dir;
}
