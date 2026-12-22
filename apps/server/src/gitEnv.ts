import { spawn } from "node:child_process";
import { realpath } from "node:fs/promises";

const ROOT_CAP = 4096;

const DROP_ENV = [
  "GIT_DIR",
  "GIT_WORK_TREE",
  "GIT_COMMON_DIR",
  "GIT_INDEX_FILE",
  "GIT_OBJECT_DIRECTORY",
  "GIT_ALTERNATE_OBJECT_DIRECTORIES",
  "GIT_NAMESPACE",
  "GIT_PREFIX",
  "GIT_CEILING_DIRECTORIES",
  "GIT_DISCOVERY_ACROSS_FILESYSTEM",
  "GIT_ASKPASS",
  "SSH_ASKPASS",
  "GIT_EXTERNAL_DIFF",
] as const;

export function sanitizedGitEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    GIT_PAGER: "cat",
    GIT_TERMINAL_PROMPT: "0",
    // The corresponding command-line flag makes pre-2.45 Git reject every request.
    GIT_NO_LAZY_FETCH: "1",
    GIT_NO_REPLACE_OBJECTS: "1",
    GIT_ALLOW_PROTOCOL: "",
    GIT_OPTIONAL_LOCKS: "0",
  };
  for (const key of Object.keys(env)) {
    const name = key.toUpperCase();
    if (DROP_ENV.some(blocked => blocked === name) || name.startsWith("GIT_CONFIG_")) delete env[key];
  }
  return env;
}

export function gitSafeArgs(args: readonly string[]): string[] {
  return [
    "--no-pager",
    "--no-optional-locks",
    "--no-replace-objects",
    "--literal-pathspecs",
    "-c",
    "core.pager=cat",
    "-c",
    "core.fsmonitor=false",
    "-c",
    "core.quotepath=false",
    "-c",
    "diff.external=",
    "-c",
    "color.ui=never",
    ...args,
  ];
}

export function spawnGit(cwd: string, args: readonly string[]) {
  return spawn("git", gitSafeArgs(args), {
    cwd,
    shell: false,
    windowsHide: true,
    timeout: 10_000,
    stdio: ["ignore", "pipe", "pipe"],
    env: sanitizedGitEnv(),
  });
}

export function decodeUtf8(buf: Buffer): string | null {
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(buf);
  } catch {
    return null;
  }
}

export function runGitBytes(
  cwd: string,
  args: readonly string[],
  cap: number,
): Promise<{ ok: boolean; out: Buffer; cut: boolean }> {
  return new Promise((resolve) => {
    const child = spawnGit(cwd, args);
    const chunks: Buffer[] = [];
    let size = 0;
    let cut = false;
    let settled = false;
    const finish = (ok: boolean): void => {
      if (settled) return;
      settled = true;
      resolve({ ok, out: Buffer.concat(chunks, size), cut });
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
    child.on("error", () => finish(false));
    child.on("close", (code) => finish(!cut && code === 0));
  });
}

export async function gitWorkTreeRoot(cwd: string): Promise<string | null> {
  let resolved: string;
  try {
    resolved = await realpath(cwd);
  } catch {
    return null;
  }
  const probe = await runGitBytes(
    resolved,
    ["rev-parse", "--is-inside-work-tree", "--is-bare-repository", "--show-prefix", "--show-toplevel"],
    ROOT_CAP,
  );
  if (!probe.ok || probe.cut) return null;
  const text = decodeUtf8(probe.out);
  if (text === null) return null;
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  if (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
  if (lines.length !== 4) return null;
  const inside = lines[0];
  const bare = lines[1];
  const prefix = lines[2];
  const top = lines[3];
  if (inside !== "true" || bare !== "false" || prefix !== "" || top === undefined || top.length === 0) {
    return null;
  }
  let topReal: string;
  try {
    topReal = await realpath(top);
  } catch {
    return null;
  }
  if (resolved !== topReal) return null;
  return resolved;
}
