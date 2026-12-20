import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { inspectGit } from "../apps/server/src/git";

const temps: string[] = [];

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "git-test-"));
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
  return dir;
}

async function commitAll(dir: string, message: string): Promise<void> {
  await run(dir, ["add", "-A"]);
  await run(dir, [
    "-c",
    "user.email=test@example.com",
    "-c",
    "user.name=Test",
    "-c",
    "commit.gpgsign=false",
    "commit",
    "-q",
    "-m",
    message,
  ]);
}

afterEach(async () => {
  await Promise.all(temps.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("inspectGit", () => {
  it("returns null outside a git repository", async () => {
    const dir = await tempDir();
    expect(await inspectGit(dir)).toBeNull();
  });

  it("reports modified and untracked files", async () => {
    const dir = await initRepo();
    await writeFile(join(dir, "tracked.txt"), "one\n");
    await commitAll(dir, "init");
    await writeFile(join(dir, "tracked.txt"), "two\n");
    await writeFile(join(dir, "fresh.txt"), "new\n");

    const info = await inspectGit(dir);
    expect(info).not.toBeNull();
    expect(info?.branch.length).toBeGreaterThan(0);
    expect(info?.files).toEqual(
      expect.arrayContaining([
        { path: "tracked.txt", status: " M" },
        { path: "fresh.txt", status: "??" },
      ]),
    );
    expect(info?.diff).toContain("tracked.txt");
    expect(info?.diff).toContain("-one");
    expect(info?.diff).toContain("+two");
    expect(info?.truncated).toBe(false);
  });

  it("includes binary file changes in the diff", async () => {
    const dir = await initRepo();
    await writeFile(join(dir, "blob.bin"), Buffer.from([0, 1, 2, 3]));
    await commitAll(dir, "bin");
    await writeFile(join(dir, "blob.bin"), Buffer.from([0, 9, 8, 7]));

    const info = await inspectGit(dir);
    expect(info?.files).toEqual(expect.arrayContaining([{ path: "blob.bin", status: " M" }]));
    expect(info?.diff).toMatch(/Binary files .*blob\.bin.* differ/);
  });

  it("reports deleted files", async () => {
    const dir = await initRepo();
    await writeFile(join(dir, "gone.txt"), "bye\n");
    await commitAll(dir, "init");
    await rm(join(dir, "gone.txt"));

    const info = await inspectGit(dir);
    expect(info?.files).toEqual(expect.arrayContaining([{ path: "gone.txt", status: " D" }]));
    expect(info?.diff).toContain("gone.txt");
    expect(info?.diff).toContain("-bye");
  });
});
