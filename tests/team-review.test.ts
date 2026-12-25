import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { inspectGit } from "../apps/server/src/git";
import { createDirectoryLink, createFileSymlink, dirSymlinksSupported, fileSymlinksSupported } from "./fixture-links";
import { commitAll, gitOut, initRepo, inspectTeamChanges, runGit as run } from "./git-fixture";

const temps: string[] = [];

async function tempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  temps.push(dir);
  return dir;
}

async function indexHash(root: string): Promise<string> {
  const gitPath = await gitOut(root, ["rev-parse", "--git-path", "index"]);
  const buf = await readFile(gitPath.startsWith("/") || /^[A-Za-z]:[\\/]/.test(gitPath) ? gitPath : join(root, gitPath));
  return createHash("sha256").update(buf).digest("hex");
}

async function layout(): Promise<{ home: string; root: string; worktree: string; base: string }> {
  const home = await tempDir("synapse review 项目-");
  const root = await initRepo(home, "repo space");
  await writeFile(join(root, "tracked.txt"), "committed\n");
  await writeFile(join(root, "notes 笔记.txt"), "unicode\n");
  await commitAll(root, "init");
  const base = await gitOut(root, ["rev-parse", "HEAD"]);
  const worktree = join(home, "worker space");
  await run(root, ["worktree", "add", "--detach", worktree, base]);
  return { home, root, worktree, base };
}

async function applyCheck(home: string, root: string, base: string, patch: string): Promise<void> {
  const applyRoot = join(home, "apply space");
  await run(root, ["worktree", "add", "--detach", applyRoot, base]);
  const patchFile = join(home, "review.patch");
  await writeFile(patchFile, patch.endsWith("\n") || patch.length === 0 ? patch : `${patch}\n`);
  await run(applyRoot, ["apply", "--check", patchFile]);
  await run(applyRoot, ["apply", patchFile]);
}

afterEach(async () => {
  await Promise.all(temps.splice(0).map((dir) => rm(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 75 })));
}, 30_000);

describe("inspectTeamChanges", { timeout: 30_000 }, () => {
  it("reports a staged change even if the working file is back at the original base", async () => {
    const {worktree, base} = await layout();
    await writeFile(join(worktree, "tracked.txt"), "staged edit\n");
    await run(worktree, ["add", "tracked.txt"]);
    await writeFile(join(worktree, "tracked.txt"), "committed\n");
    const result = await inspectTeamChanges(worktree, base);
    expect(result.files).toEqual([{path:"tracked.txt", status:"MM"}]);
    expect(result.truncated).toBe(true);
    expect(result.diff).toBe("");
  });

  it("returns an empty review for a clean detached worktree", async () => {
    const { worktree, base } = await layout();
    const info = await inspectTeamChanges(worktree, base);
    expect(info.files).toEqual([]);
    expect(info.diff).toBe("");
    expect(info.truncated).toBe(false);
    expect(info.branch.length).toBeGreaterThan(0);
  });

  it("includes staged and unstaged tracked changes against the original base", async () => {
    const { worktree, base } = await layout();
    await writeFile(join(worktree, "tracked.txt"), "unstaged\n");
    await writeFile(join(worktree, "staged.ts"), "export const staged = 1\n");
    await run(worktree, ["add", "staged.ts"]);
    await writeFile(join(worktree, "notes 笔记.txt"), "staged-unicode\n");
    await run(worktree, ["add", "notes 笔记.txt"]);
    await writeFile(join(worktree, "notes 笔记.txt"), "unstaged-unicode\n");

    const info = await inspectTeamChanges(worktree, base);
    expect(info.files).toEqual(
      expect.arrayContaining([
        { path: "tracked.txt", status: " M" },
        { path: "staged.ts", status: "A " },
        { path: "notes 笔记.txt", status: " M" },
      ]),
    );
    expect(info.diff).toContain("--- a/tracked.txt");
    expect(info.diff).toContain("+unstaged");
    expect(info.diff).toContain("+++ b/staged.ts");
    expect(info.diff).toContain("+export const staged = 1");
    expect(info.diff).toContain("+unstaged-unicode");
    expect(info.truncated).toBe(false);

    const current = await inspectGit(worktree);
    expect(current?.diff).toContain("+unstaged");
    expect(info.diff.replace(/\r\n/g, "\n").startsWith((current?.diff ?? "missing").replace(/\r\n/g, "\n"))).toBe(true);
  });

  it("adds a/b patches for common untracked text sources and round-trips through git apply", async () => {
    const { home, root, worktree, base } = await layout();
    await writeFile(join(worktree, "tracked.txt"), "changed\n");
    await mkdir(join(worktree, "src", "nested"), { recursive: true });
    await writeFile(join(worktree, "fresh.ts"), "export const n = 1\n");
    await writeFile(join(worktree, "sp ace.ts"), "spaced\n");
    await writeFile(join(worktree, "src", "nested", "deep.ts"), "deep\n");
    await writeFile(join(worktree, "empty.ts"), "");
    await writeFile(join(worktree, "nonl.ts"), "no-nl");
    await writeFile(join(worktree, "日本語.ts"), "uni\n");

    const before = {
      head: await gitOut(worktree, ["rev-parse", "HEAD"]),
      index: await indexHash(worktree),
      tracked: await readFile(join(worktree, "tracked.txt"), "utf8"),
      sourceHead: await gitOut(root, ["rev-parse", "HEAD"]),
      sourceIndex: await indexHash(root),
      sourceTracked: await readFile(join(root, "tracked.txt"), "utf8"),
    };

    const info = await inspectTeamChanges(worktree, base);
    expect(info.files).toEqual(
      expect.arrayContaining([
        { path: "tracked.txt", status: " M" },
        { path: "fresh.ts", status: "??" },
        { path: "sp ace.ts", status: "??" },
        { path: "src/nested/deep.ts", status: "??" },
        { path: "empty.ts", status: "??" },
        { path: "nonl.ts", status: "??" },
        { path: "日本語.ts", status: "??" },
      ]),
    );
    expect(info.diff).toContain("diff --git a/fresh.ts b/fresh.ts");
    expect(info.diff).toContain("--- /dev/null");
    expect(info.diff).toContain("+++ b/fresh.ts");
    expect(info.diff).toContain("+export const n = 1");
    expect(info.diff).toContain("+++ b/sp ace.ts\t");
    expect(info.diff).toContain("+spaced");
    expect(info.diff).toContain("+++ b/src/nested/deep.ts");
    expect(info.diff).toContain("diff --git a/empty.ts b/empty.ts");
    expect(info.diff).toContain("\\ No newline at end of file");
    expect(info.diff).toContain("+++ b/日本語.ts");
    expect(info.truncated).toBe(false);

    await applyCheck(home, root, base, info.diff);
    const applied = join(home, "apply space");
    expect(await readFile(join(applied, "tracked.txt"), "utf8")).toBe("changed\n");
    expect(await readFile(join(applied, "fresh.ts"), "utf8")).toBe("export const n = 1\n");
    expect(await readFile(join(applied, "sp ace.ts"), "utf8")).toBe("spaced\n");
    expect(await readFile(join(applied, "src", "nested", "deep.ts"), "utf8")).toBe("deep\n");
    expect(await readFile(join(applied, "empty.ts"), "utf8")).toBe("");
    expect(await readFile(join(applied, "nonl.ts"), "utf8")).toBe("no-nl");
    expect(await readFile(join(applied, "日本語.ts"), "utf8")).toBe("uni\n");

    expect(await gitOut(worktree, ["rev-parse", "HEAD"])).toBe(before.head);
    expect(await indexHash(worktree)).toBe(before.index);
    expect(await readFile(join(worktree, "tracked.txt"), "utf8")).toBe(before.tracked);
    expect(await gitOut(root, ["rev-parse", "HEAD"])).toBe(before.sourceHead);
    expect(await indexHash(root)).toBe(before.sourceIndex);
    expect(await readFile(join(root, "tracked.txt"), "utf8")).toBe(before.sourceTracked);
  });

  it("reviews committed worker changes against the original base", async () => {
    const { home, root, worktree, base } = await layout();
    await writeFile(join(worktree, "tracked.txt"), "committed worker\n");
    await writeFile(join(worktree, "added.ts"), "export const added = true\n");
    await commitAll(worktree, "worker");
    await writeFile(join(worktree, "later.ts"), "export const later = true\n");

    const info = await inspectTeamChanges(worktree, base);
    expect(await gitOut(worktree, ["rev-parse", "HEAD"])).not.toBe(base);
    expect(info.files).toEqual(
      expect.arrayContaining([
        { path: "tracked.txt", status: " M" },
        { path: "added.ts", status: "A " },
        { path: "later.ts", status: "??" },
      ]),
    );
    expect(info.diff).toContain("+committed worker");
    expect(info.diff).toContain("+export const added = true");
    expect(info.diff).toContain("+export const later = true");
    expect(info.truncated).toBe(false);
    await applyCheck(home, root, base, info.diff);
    expect(await readFile(join(home, "apply space", "added.ts"), "utf8")).toBe("export const added = true\n");
    expect(await readFile(join(home, "apply space", "later.ts"), "utf8")).toBe("export const later = true\n");
  });

  it("lists skipped untracked files without leaking secrets, binaries, or ignored contents", async () => {
    const { worktree, base } = await layout();
    await writeFile(join(worktree, ".gitignore"), "ignored-secret.txt\n");
    await commitAll(worktree, "ignore");
    const nextBase = await gitOut(worktree, ["rev-parse", "HEAD"]);
    await writeFile(join(worktree, ".env"), "SECRET_VALUE=do-not-leak\n");
    await writeFile(join(worktree, "id_rsa"), "-----BEGIN KEY-----\nPRIVATE\n");
    await writeFile(join(worktree, "credentials.json"), '{"token":"abc"}\n');
    await writeFile(join(worktree, "blob.bin"), Buffer.from([0, 1, 2, 3, 4]));
    await writeFile(join(worktree, "photo.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    await writeFile(join(worktree, "huge.ts"), `${"x".repeat(90_001)}\n`);
    await writeFile(join(worktree, "ignored-secret.txt"), "IGNORED_SECRET\n");
    await writeFile(join(worktree, "ok.ts"), "export const ok = true\n");

    const info = await inspectTeamChanges(worktree, nextBase);
    expect(info.files).toEqual(
      expect.arrayContaining([
        { path: ".env", status: "??" },
        { path: "id_rsa", status: "??" },
        { path: "credentials.json", status: "??" },
        { path: "blob.bin", status: "??" },
        { path: "photo.png", status: "??" },
        { path: "huge.ts", status: "??" },
        { path: "ok.ts", status: "??" },
      ]),
    );
    expect(info.files.some((file) => file.path === "ignored-secret.txt")).toBe(false);
    expect(info.diff).toContain("+export const ok = true");
    expect(info.diff).not.toContain("SECRET_VALUE");
    expect(info.diff).not.toContain("BEGIN KEY");
    expect(info.diff).not.toContain("token");
    expect(info.diff).not.toContain("IGNORED_SECRET");
    expect(info.diff).not.toContain("blob.bin");
    expect(info.diff).not.toContain("huge.ts");
    expect(info.truncated).toBe(true);
  });

  it("does not follow junctions or symlinks when reading untracked paths", async () => {
    const { home, worktree, base } = await layout();
    const outside = join(home, "outside");
    await mkdir(outside);
    await writeFile(join(outside, "secret.ts"), "JUNCTION_SECRET\n");
    let linked = false;
    try {
      createDirectoryLink(outside, join(worktree, "escape"));
      linked = true;
    } catch {
      linked = false;
    }
    if (fileSymlinksSupported()) {
      createFileSymlink(join(outside, "secret.ts"), join(worktree, "alias.ts"));
      linked = true;
    } else if (!linked && (dirSymlinksSupported() || process.platform === "win32")) {
      return;
    }
    if (!linked) return;

    const info = await inspectTeamChanges(worktree, base);
    expect(info.diff).not.toContain("JUNCTION_SECRET");
    expect(info.truncated).toBe(true);
    if (info.files.some((file) => file.path === "escape/secret.ts" || file.path === "alias.ts" || file.path === "escape")) {
      expect(info.files.some((file) => file.status === "??")).toBe(true);
    }
  });

  it("fails closed for a moved unrelated HEAD, attached checkout, nested root, and short hash", async () => {
    const { home, root, worktree, base } = await layout();
    await expect(inspectTeamChanges(worktree, base.slice(0, 12))).rejects.toThrow("The approved commit is invalid.");
    await expect(inspectTeamChanges(join(worktree, "missing"), base)).rejects.toThrow(
      "The project folder is not a verified Git checkout root.",
    );
    await mkdir(join(worktree, "pkg"));
    await expect(inspectTeamChanges(join(worktree, "pkg"), base)).rejects.toThrow(
      "The project folder is not a verified Git checkout root.",
    );
    await expect(inspectTeamChanges(root, base)).rejects.toThrow("The team worktree could not be verified.");
    await run(worktree, ["checkout", "-q", "-b", "worker-branch"]);
    await expect(inspectTeamChanges(worktree, base)).rejects.toThrow("The team worktree could not be verified.");

    const other = await initRepo(home, "other");
    await writeFile(join(other, "other.txt"), "other\n");
    await commitAll(other, "other");
    const detached = join(home, "other-worker");
    const otherBase = await gitOut(other, ["rev-parse", "HEAD"]);
    await run(other, ["worktree", "add", "--detach", detached, otherBase]);
    await run(detached, ["checkout", "-q", "--orphan", "unrelated"]);
    await writeFile(join(detached, "other.txt"), "unrelated\n");
    await commitAll(detached, "unrelated");
    const foreign = await gitOut(detached, ["rev-parse", "HEAD"]);
    await run(detached, ["checkout", "-q", "--detach", foreign]);
    await expect(inspectTeamChanges(detached, otherBase)).rejects.toThrow("The team worktree could not be verified.");
  });

  it("rejects a linked worktree root and ignores inherited Git directory redirects", async () => {
    const { home, worktree, base } = await layout();
    await writeFile(join(worktree, "tracked.txt"), "changed\n");
    const linked = join(home, "linked-worker");
    try {
      createDirectoryLink(worktree, linked);
      await expect(inspectTeamChanges(linked, base)).rejects.toThrow("The project folder is not a verified Git checkout root.");
    } catch (err) {
      if (!(err instanceof Error) || !err.message.includes("verified Git checkout root")) {
        // Link creation is optional on this platform.
      } else {
        throw err;
      }
    }

    const previousDir = process.env.GIT_DIR;
    const previousTree = process.env.GIT_WORK_TREE;
    try {
      process.env.GIT_DIR = join(home, "repo space", ".git");
      process.env.GIT_WORK_TREE = join(home, "repo space");
      const info = await inspectTeamChanges(worktree, base);
      expect(info.diff).toContain("+changed");
      expect(info.files).toEqual(expect.arrayContaining([{ path: "tracked.txt", status: " M" }]));
    } finally {
      if (previousDir === undefined) delete process.env.GIT_DIR;
      else process.env.GIT_DIR = previousDir;
      if (previousTree === undefined) delete process.env.GIT_WORK_TREE;
      else process.env.GIT_WORK_TREE = previousTree;
    }
  });

  it("marks the review truncated when the file list exceeds the existing bound", async () => {
    const { worktree, base } = await layout();
    for (let i = 0; i < 151; i++) {
      await writeFile(join(worktree, `extra-${String(i).padStart(3, "0")}.ts`), `export const n = ${i}\n`);
    }
    const info = await inspectTeamChanges(worktree, base);
    expect(info.files.length).toBe(150);
    expect(info.truncated).toBe(true);
  });

  it("keeps text edits reviewable when they mention GIT binary patch", async () => {
    const { worktree, base } = await layout();
    await writeFile(
      join(worktree, "tracked.txt"),
      "committed\nSee GIT binary patch in the Git documentation.\nGIT binary patch\nBinary files a/x and b/x differ\n",
    );
    const info = await inspectTeamChanges(worktree, base);
    expect(info.files).toEqual([{ path: "tracked.txt", status: " M" }]);
    expect(info.diff).toContain("+See GIT binary patch in the Git documentation.");
    expect(info.diff).toContain("+GIT binary patch");
    expect(info.diff).toContain("+Binary files a/x and b/x differ");
    expect(info.truncated).toBe(false);
  });

  it("marks the review truncated when a tracked file is binary", async () => {
    const { worktree, base } = await layout();
    await writeFile(join(worktree, "tracked.txt"), Buffer.from([0, 1, 2, 3, 9]));
    const info = await inspectTeamChanges(worktree, base);
    expect(info.files).toEqual([{ path: "tracked.txt", status: " M" }]);
    expect(info.diff).toMatch(/Binary files .*tracked\.txt.* differ/);
    expect(info.truncated).toBe(true);
  });
});
