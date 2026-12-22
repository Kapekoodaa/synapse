import { spawn } from "node:child_process";
import { copyFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { inspectGit, parseStatus } from "../apps/server/src/git";
import { gitSafeArgs, sanitizedGitEnv } from "../apps/server/src/gitEnv";

it("keeps local-only Git operations compatible with releases before Git 2.45", () => {
  const env = sanitizedGitEnv();
  expect(env.GIT_NO_LAZY_FETCH).toBe("1");
  expect(env.GIT_ALLOW_PROTOCOL).toBe("");
  expect(env.GIT_NO_REPLACE_OBJECTS).toBe("1");
  expect(gitSafeArgs(["status"])).not.toContain("--no-lazy-fetch");
});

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

async function initRenameRepo(): Promise<string> {
  const dir = await initRepo();
  await run(dir, ["config", "status.renames", "true"]);
  await run(dir, ["config", "diff.renames", "true"]);
  await run(dir, ["config", "core.quotepath", "false"]);
  return dir;
}

function similarBody(tag: string): string {
  return Array.from({ length: 16 }, (_, i) => `${tag} line ${i}`).join("\n") + "\n";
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

  it("records a staged rename with destination path and source in from", async () => {
    const dir = await initRenameRepo();
    await writeFile(join(dir, "old-name.txt"), "keep\n");
    await commitAll(dir, "init");
    await run(dir, ["mv", "old-name.txt", "new-name.txt"]);

    const info = await inspectGit(dir);
    expect(info?.files).toEqual(
      expect.arrayContaining([{ path: "new-name.txt", status: "R ", from: "old-name.txt" }]),
    );
    expect(info?.files.some((file) => file.path.includes(" -> "))).toBe(false);
    expect(info?.diff).toContain("rename from old-name.txt");
    expect(info?.diff).toContain("rename to new-name.txt");
  });

  it("keeps Unicode and spaced rename paths literal", async () => {
    const dir = await initRenameRepo();
    await writeFile(join(dir, "旧名.txt"), "内容\n");
    await writeFile(join(dir, "old name.txt"), "keep\n");
    await commitAll(dir, "init");
    await run(dir, ["mv", "旧名.txt", "新名.txt"]);
    await run(dir, ["mv", "old name.txt", "new name.txt"]);

    const info = await inspectGit(dir);
    expect(info?.files).toEqual(
      expect.arrayContaining([
        { path: "新名.txt", status: "R ", from: "旧名.txt" },
        { path: "new name.txt", status: "R ", from: "old name.txt" },
      ]),
    );
  });

  it("records a detected copy with destination path and source in from", async () => {
    const dir = await initRenameRepo();
    await run(dir, ["config", "status.renames", "copies"]);
    await run(dir, ["config", "diff.renames", "copies"]);
    const body = similarBody("copy");
    await writeFile(join(dir, "copy-src.txt"), body);
    await commitAll(dir, "init");
    await copyFile(join(dir, "copy-src.txt"), join(dir, "copy-dst.txt"));
    await writeFile(join(dir, "copy-src.txt"), body.replace("copy line 1", "copy SRC"));
    await run(dir, ["add", "-A"]);

    const info = await inspectGit(dir);
    expect(info?.files).toEqual(
      expect.arrayContaining([
        { path: "copy-dst.txt", status: "C ", from: "copy-src.txt" },
        { path: "copy-src.txt", status: "M " },
      ]),
    );
    expect(info?.diff).toContain("copy to copy-dst.txt");
  });

  it("reports nested spaced directories without rewriting separators", async () => {
    const dir = await initRenameRepo();
    await mkdir(join(dir, "foo b"), { recursive: true });
    await writeFile(join(dir, "foo b", "old.txt"), similarBody("nest"));
    await commitAll(dir, "init");
    await run(dir, ["mv", "foo b/old.txt", "foo b/new.txt"]);

    const info = await inspectGit(dir);
    expect(info?.files).toEqual(
      expect.arrayContaining([{ path: "foo b/new.txt", status: "R ", from: "foo b/old.txt" }]),
    );
  });

  it("returns null for a subdirectory of a parent repository", async () => {
    const dir = await initRepo();
    await mkdir(join(dir, "pkg"), { recursive: true });
    await writeFile(join(dir, "pkg", "mod.ts"), "export {}\n");
    await commitAll(dir, "init");
    expect(await inspectGit(join(dir, "pkg"))).toBeNull();
    expect(await inspectGit(dir)).not.toBeNull();
  });

  it("ignores inherited GIT_DIR and GIT_WORK_TREE from another repository", async () => {
    const dir = await initRepo();
    await writeFile(join(dir, "tracked.txt"), "one\n");
    await commitAll(dir, "init");
    await writeFile(join(dir, "tracked.txt"), "two\n");

    const other = await initRepo();
    await writeFile(join(other, "other-only.txt"), "from-other\n");
    await commitAll(other, "other");
    await writeFile(join(other, "other-only.txt"), "changed-other\n");

    const previousDir = process.env.GIT_DIR;
    const previousTree = process.env.GIT_WORK_TREE;
    try {
      process.env.GIT_DIR = join(other, ".git");
      delete process.env.GIT_WORK_TREE;
      const leakedDir = await inspectGit(dir);
      expect(leakedDir).not.toBeNull();
      expect(leakedDir?.files).toEqual(expect.arrayContaining([{ path: "tracked.txt", status: " M" }]));
      expect(leakedDir?.files.some((file) => file.path === "other-only.txt")).toBe(false);
      expect(leakedDir?.diff).toContain("tracked.txt");
      expect(leakedDir?.diff).not.toContain("other-only.txt");

      process.env.GIT_WORK_TREE = other;
      const leakedBoth = await inspectGit(dir);
      expect(leakedBoth).not.toBeNull();
      expect(leakedBoth?.files).toEqual(expect.arrayContaining([{ path: "tracked.txt", status: " M" }]));
      expect(leakedBoth?.files.some((file) => file.path === "other-only.txt")).toBe(false);
      expect(leakedBoth?.diff).not.toContain("other-only.txt");
    } finally {
      if (previousDir === undefined) delete process.env.GIT_DIR;
      else process.env.GIT_DIR = previousDir;
      if (previousTree === undefined) delete process.env.GIT_WORK_TREE;
      else process.env.GIT_WORK_TREE = previousTree;
    }
  });

  it("inspects a linked worktree root without walking to the main checkout", async () => {
    const dir = await initRepo();
    await writeFile(join(dir, "tracked.txt"), "one\n");
    await commitAll(dir, "init");
    const worktree = await tempDir();
    await rm(worktree, { recursive: true, force: true });
    await run(dir, ["worktree", "add", "-q", worktree]);
    try {
      await writeFile(join(worktree, "tracked.txt"), "worktree\n");

      const info = await inspectGit(worktree);
      expect(info).not.toBeNull();
      expect(info?.files).toEqual(expect.arrayContaining([{ path: "tracked.txt", status: " M" }]));
      expect(info?.diff).toContain("+worktree");
      expect((await inspectGit(dir))?.files.some((file) => file.status === " M")).toBe(false);
    } finally {
      await run(dir, ["worktree", "remove", "--force", worktree]);
    }
  });
});

describe("parseStatus", () => {
  it("reads porcelain v1 -z rename and copy records destination first", () => {
    const raw = "R  new-name.txt\0old-name.txt\0C  copy-dst.txt\0copy-src.txt\0 M tracked.txt\0";
    expect(parseStatus(raw)).toEqual({
      files: [
        { path: "new-name.txt", status: "R ", from: "old-name.txt" },
        { path: "copy-dst.txt", status: "C ", from: "copy-src.txt" },
        { path: "tracked.txt", status: " M" },
      ],
      more: false,
    });
  });

  it("preserves paths that contain ' -> ', spaces, and Unicode", () => {
    const raw =
      "R  dest -> name.txt\0src -> name.txt\0R  新名.txt\0旧名.txt\0?? fresh file.txt\0";
    expect(parseStatus(raw).files).toEqual([
      { path: "dest -> name.txt", status: "R ", from: "src -> name.txt" },
      { path: "新名.txt", status: "R ", from: "旧名.txt" },
      { path: "fresh file.txt", status: "??" },
    ]);
  });
});
