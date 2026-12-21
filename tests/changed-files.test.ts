import { spawn } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { inspectGit } from "../apps/server/src/git";

const temps: string[] = [];

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "changed-files-"));
  temps.push(dir);
  return dir;
}

function run(cwd: string, args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn("git", args, {
      cwd,
      stdio: "ignore",
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0" },
    });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`git ${args.join(" ")} exited ${String(code)}`));
    });
  });
}

async function initRepo(): Promise<string> {
  const dir = await tempDir();
  await run(dir, ["init", "-q"]);
  await run(dir, ["config", "status.renames", "true"]);
  return dir;
}

async function commitAll(dir: string, message: string): Promise<void> {
  await run(dir, ["add", "-A"]);
  await run(dir, [
    "-c", "user.email=test@example.com", "-c", "user.name=Test",
    "-c", "commit.gpgsign=false", "commit", "-q", "-m", message,
  ]);
}

afterEach(async () => {
  await Promise.all(temps.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("inspectGit changed files", () => {
  it("lists nested and top-level untracked files", async () => {
    const dir = await initRepo();
    await writeFile(join(dir, "tracked.txt"), "base\n");
    await commitAll(dir, "init");
    await mkdir(join(dir, "nested", "deep"), { recursive: true });
    await writeFile(join(dir, "loose.txt"), "loose\n");
    await writeFile(join(dir, "nested", "deep", "fresh.txt"), "new\n");

    const info = await inspectGit(dir);
    expect(info?.files).toEqual(expect.arrayContaining([
      { path: "loose.txt", status: "??" },
      { path: "nested/deep/fresh.txt", status: "??" },
    ]));
    expect(info?.truncated).toBe(false);
  });

  it("keeps Unicode paths unquoted in status", async () => {
    const dir = await initRepo();
    const tracked = "café-文件.txt";
    const untracked = "日本語-α.txt";
    await writeFile(join(dir, tracked), "one\n");
    await commitAll(dir, "init");
    await writeFile(join(dir, tracked), "two\n");
    await writeFile(join(dir, untracked), "fresh\n");

    const info = await inspectGit(dir);
    expect(info?.files).toEqual(expect.arrayContaining([
      { path: tracked, status: " M" },
      { path: untracked, status: "??" },
    ]));
    expect(info?.diff).toContain("-one");
    expect(info?.diff).toContain("+two");
  });

  it("reports a staged rename with old and new paths", async () => {
    const dir = await initRepo();
    await writeFile(join(dir, "old-name.txt"), "keep\n");
    await commitAll(dir, "init");
    await run(dir, ["mv", "old-name.txt", "new-name.txt"]);

    const info = await inspectGit(dir);
    const renamed = info?.files.find((file) => file.status.includes("R"));
    expect(renamed?.path).toContain("old-name.txt");
    expect(renamed?.path).toContain("new-name.txt");
    expect(info?.diff).toContain("new-name.txt");
  });

  it("reports a Unicode rename without quoting", async () => {
    const dir = await initRepo();
    await writeFile(join(dir, "旧名.txt"), "内容\n");
    await commitAll(dir, "init");
    await run(dir, ["mv", "旧名.txt", "新名.txt"]);

    const info = await inspectGit(dir);
    const renamed = info?.files.find((file) => file.status.includes("R"));
    expect(renamed?.path).toContain("旧名.txt");
    expect(renamed?.path).toContain("新名.txt");
  });
});
