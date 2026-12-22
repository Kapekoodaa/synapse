import { createHash, randomUUID } from "node:crypto";
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  createTeamWorktree,
  removeCleanTeamWorktree,
  teamBase,
  verifyTeamWorktree,
} from "../apps/server/src/teamWorktrees";
import { createDirectoryLink, dirSymlinksSupported } from "./fixture-links";
import { commitAll, gitOut, initRepo, runGit as run } from "./git-fixture";

const temps: string[] = [];

async function tempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  temps.push(dir);
  return dir;
}

function samePath(left: string, right: string): boolean {
  const a = resolve(left);
  const b = resolve(right);
  return process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;
}

async function indexHash(root: string): Promise<string> {
  const buf = await readFile(join(root, ".git", "index"));
  return createHash("sha256").update(buf).digest("hex");
}

async function layout(): Promise<{ home: string; root: string; profile: string }> {
  const home = await tempDir("synapse team 项目-");
  const root = await initRepo(home, "repo space");
  await writeFile(join(root, "tracked.txt"), "committed\n");
  await writeFile(join(root, "notes 笔记.txt"), "unicode\n");
  await commitAll(root, "init");
  const profile = join(home, "profile space");
  await mkdir(profile);
  return { home, root, profile };
}

afterEach(async () => {
  await Promise.all(temps.splice(0).map((dir) => rm(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 75 })));
}, 30_000);

describe("team worktrees", { timeout: 30_000 }, () => {
  it("resolves a spaced Unicode checkout root to the current full commit", async () => {
    const { root } = await layout();
    const sha = await teamBase(root);
    expect(sha).toBe(await gitOut(root, ["rev-parse", "HEAD"]));
    expect(sha).toMatch(/^[0-9a-f]{40}$|^[0-9a-f]{64}$/);
  });

  it("rejects nested roots, relative paths, and missing checkouts", async () => {
    const { home, root } = await layout();
    await mkdir(join(root, "pkg"));
    await writeFile(join(root, "pkg", "mod.ts"), "export {}\n");
    await commitAll(root, "nested");
    await expect(teamBase(join(root, "pkg"))).rejects.toThrow("The project folder is not a verified Git checkout root.");
    await expect(teamBase("repo space")).rejects.toThrow("The path is invalid.");
    await expect(teamBase(join(home, "missing"))).rejects.toThrow("The project folder is not a verified Git checkout root.");
  });

  it("creates a detached worktree at the approved commit without changing source HEAD or index", async () => {
    const { root, profile } = await layout();
    const sessionId = randomUUID();
    const base = await teamBase(root);
    const headBefore = await gitOut(root, ["rev-parse", "HEAD"]);
    const indexBefore = await indexHash(root);
    await writeFile(join(root, "tracked.txt"), "dirty source\n");

    const path = await createTeamWorktree(profile, root, sessionId, base);
    expect(samePath(path, join(await realpath(profile), "worktrees", sessionId))).toBe(true);
    expect(await readFile(join(path, "tracked.txt"), "utf8")).toBe("committed\n");
    expect(await gitOut(path, ["rev-parse", "HEAD"])).toBe(base);
    expect(await gitOut(root, ["rev-parse", "HEAD"])).toBe(headBefore);
    expect(await indexHash(root)).toBe(indexBefore);
    expect(await readFile(join(root, "tracked.txt"), "utf8")).toBe("dirty source\n");
    expect(await verifyTeamWorktree(profile, root, sessionId, base)).toMatchObject({ checkout: path, approved: base });
  });

  it("checks out the approved commit even after the source HEAD moves", async () => {
    const { root, profile } = await layout();
    const approved = await teamBase(root);
    await writeFile(join(root, "tracked.txt"), "later\n");
    await commitAll(root, "later");
    const sessionId = randomUUID();
    const path = await createTeamWorktree(profile, root, sessionId, approved);
    expect(await gitOut(path, ["rev-parse", "HEAD"])).toBe(approved);
    expect(await readFile(join(path, "tracked.txt"), "utf8")).toBe("committed\n");
    expect(await teamBase(root)).not.toBe(approved);
  });

  it("does not run repository hooks while adding a worktree", async () => {
    const { home, root, profile } = await layout();
    const marker = join(home, "hook-ran.txt");
    const hooks = join(root, ".git", "hooks");
    const hook = join(hooks, "post-checkout");
    await mkdir(hooks, { recursive: true });
    await writeFile(hook, `#!/bin/sh\necho hooked > "${marker.replaceAll("\\", "/")}"\n`);
    if (process.platform !== "win32") await chmod(hook, 0o755);
    const sessionId = randomUUID();
    await createTeamWorktree(profile, root, sessionId, await teamBase(root));
    await expect(readFile(marker, "utf8")).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("ignores inherited Git directory redirects", async () => {
    const { home, root, profile } = await layout();
    const other = await initRepo(home, "other repo");
    await writeFile(join(other, "other.txt"), "other\n");
    await commitAll(other, "other");
    const expected = await gitOut(root, ["rev-parse", "--verify", "HEAD"]);
    const previousDir = process.env.GIT_DIR;
    const previousTree = process.env.GIT_WORK_TREE;
    try {
      process.env.GIT_DIR = join(other, ".git");
      process.env.GIT_WORK_TREE = other;
      const base = await teamBase(root);
      expect(base).toBe(expected);
      const path = await createTeamWorktree(profile, root, randomUUID(), base);
      expect(await readFile(join(path, "tracked.txt"), "utf8")).toBe("committed\n");
    } finally {
      if (previousDir === undefined) delete process.env.GIT_DIR;
      else process.env.GIT_DIR = previousDir;
      if (previousTree === undefined) delete process.env.GIT_WORK_TREE;
      else process.env.GIT_WORK_TREE = previousTree;
    }
  });

  it("rejects a profile stored inside the checkout, existing targets, and invalid ids", async () => {
    const { root, profile } = await layout();
    const base = await teamBase(root);
    const nestedProfile = join(root, "private-profile");
    await mkdir(nestedProfile);
    await expect(createTeamWorktree(nestedProfile, root, randomUUID(), base)).rejects.toThrow(
      "The profile folder cannot be stored inside the project checkout.",
    );
    await expect(createTeamWorktree(profile, root, "not-a-uuid", base)).rejects.toThrow("The session id is invalid.");
    await expect(createTeamWorktree(profile, root, randomUUID(), base.slice(0, 12))).rejects.toThrow(
      "The approved commit is invalid.",
    );
    const sessionId = randomUUID();
    await createTeamWorktree(profile, root, sessionId, base);
    await expect(createTeamWorktree(profile, root, sessionId, base)).rejects.toThrow("The team worktree already exists.");
  });

  it("rejects linked roots, profiles, and worktree parents when links are available", async () => {
    if (!dirSymlinksSupported() && process.platform !== "win32") return;
    const { home, root, profile } = await layout();
    const base = await teamBase(root);
    const linkedRoot = join(home, "linked-root");
    const linkedProfile = join(home, "linked-profile");
    try {
      createDirectoryLink(root, linkedRoot);
      createDirectoryLink(profile, linkedProfile);
    } catch {
      return;
    }
    await expect(teamBase(linkedRoot)).rejects.toThrow("The project folder is not a verified Git checkout root.");
    await expect(createTeamWorktree(linkedProfile, root, randomUUID(), base)).rejects.toThrow(
      "The profile folder is not available.",
    );
    await mkdir(join(profile, "worktrees"));
    const sessionId = randomUUID();
    const realTarget = join(home, "escaped-target");
    await mkdir(realTarget);
    try {
      createDirectoryLink(realTarget, join(profile, "worktrees", sessionId));
    } catch {
      return;
    }
    await expect(createTeamWorktree(profile, root, sessionId, base)).rejects.toThrow("The team worktree already exists.");
  });

  it("verifies worker commits and uncommitted edits after restart, and rejects a changed root", async () => {
    const { home, root, profile } = await layout();
    const sessionId = randomUUID();
    const base = await teamBase(root);
    const path = await createTeamWorktree(profile, root, sessionId, base);

    await writeFile(join(path, "tracked.txt"), "worker edit\n");
    expect(await verifyTeamWorktree(profile, root, sessionId, base)).toMatchObject({ checkout: path, approved: base });

    await commitAll(path, "worker commit");
    const workerHead = await gitOut(path, ["rev-parse", "HEAD"]);
    expect(workerHead).not.toBe(base);
    expect(await verifyTeamWorktree(profile, root, sessionId, base)).toMatchObject({ checkout: path, approved: base });

    await mkdir(join(root, "src"));
    await expect(verifyTeamWorktree(profile, join(root, "src"), sessionId, base)).rejects.toThrow(
      "The project folder is not a verified Git checkout root.",
    );
    const other = await initRepo(home, "changed root");
    await writeFile(join(other, "tracked.txt"), "other\n");
    await commitAll(other, "other");
    await expect(verifyTeamWorktree(profile, other, sessionId, base)).rejects.toThrow(
      "The approved commit is not available.",
    );
  });

  it("removes only an untouched worktree and keeps ignored, untracked, edited, or committed data", async () => {
    const { root, profile } = await layout();
    await writeFile(join(root, ".gitignore"), "secret.bin\n");
    await commitAll(root, "ignore");
    const base = await teamBase(root);

    const cleanId = randomUUID();
    const cleanPath = await createTeamWorktree(profile, root, cleanId, base);
    await removeCleanTeamWorktree(profile, root, cleanId, base);
    await expect(readFile(join(cleanPath, "tracked.txt"), "utf8")).rejects.toMatchObject({ code: "ENOENT" });
    expect(await readFile(join(root, "tracked.txt"), "utf8")).toBe("committed\n");

    const editedId = randomUUID();
    const editedPath = await createTeamWorktree(profile, root, editedId, base);
    await writeFile(join(editedPath, "tracked.txt"), "keep edit\n");
    await expect(removeCleanTeamWorktree(profile, root, editedId, base)).rejects.toThrow(
      "The team worktree is not clean enough to remove.",
    );
    expect(await readFile(join(editedPath, "tracked.txt"), "utf8")).toBe("keep edit\n");

    const untrackedId = randomUUID();
    const untrackedPath = await createTeamWorktree(profile, root, untrackedId, base);
    await writeFile(join(untrackedPath, "extra.txt"), "untracked\n");
    await expect(removeCleanTeamWorktree(profile, root, untrackedId, base)).rejects.toThrow(
      "The team worktree is not clean enough to remove.",
    );
    expect(await readFile(join(untrackedPath, "extra.txt"), "utf8")).toBe("untracked\n");

    const ignoredId = randomUUID();
    const ignoredPath = await createTeamWorktree(profile, root, ignoredId, base);
    await writeFile(join(ignoredPath, "secret.bin"), "keep-ignored\n");
    await expect(removeCleanTeamWorktree(profile, root, ignoredId, base)).rejects.toThrow(
      "The team worktree is not clean enough to remove.",
    );
    expect(await readFile(join(ignoredPath, "secret.bin"), "utf8")).toBe("keep-ignored\n");

    const committedId = randomUUID();
    const committedPath = await createTeamWorktree(profile, root, committedId, base);
    await writeFile(join(committedPath, "tracked.txt"), "committed worker\n");
    await commitAll(committedPath, "worker");
    await expect(removeCleanTeamWorktree(profile, root, committedId, base)).rejects.toThrow(
      "The team worktree is not clean enough to remove.",
    );
    expect(await gitOut(committedPath, ["rev-parse", "HEAD"])).not.toBe(base);
  });

  it("cancels create when the abort signal is already aborted", async () => {
    const { root, profile } = await layout();
    await expect(
      createTeamWorktree(profile, root, randomUUID(), await teamBase(root), AbortSignal.abort()),
    ).rejects.toThrow("The team worktree request was cancelled.");
  });
});
