import { spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { inspectGit } from "../apps/server/src/git";
import { serve } from "../apps/server/src/server";
import { Store } from "../apps/server/src/store";
import type { Project } from "../packages/shared/src/model";

const FILE_MARK = "BRANCH-ENDPOINT-FILE-BYTES";
const FILE_NAME = "secret-branch.txt";

type Live = Awaited<ReturnType<typeof serve>>;
type CallResult = { status: number; data: unknown };

const temps: string[] = [];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function runGit(cwd: string, args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn("git", args, {
      cwd,
      stdio: "ignore",
      windowsHide: true,
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0" },
    });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`git ${args.join(" ")} exited ${String(code)}`));
    });
  });
}

function gitOut(cwd: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn("git", args, {
      cwd,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0" },
    });
    let out = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      out += chunk;
    });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) resolve(out);
      else reject(new Error(`git ${args.join(" ")} exited ${String(code)}`));
    });
  });
}

async function tempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  temps.push(dir);
  return dir;
}

async function initRepo(): Promise<string> {
  const dir = await tempDir("synapse-git-branch-repo-");
  await runGit(dir, ["init", "-q"]);
  await runGit(dir, ["config", "core.quotepath", "false"]);
  await writeFile(join(dir, FILE_NAME), FILE_MARK + "\n");
  await runGit(dir, ["add", "-A"]);
  await runGit(dir, [
    "-c",
    "user.email=test@example.com",
    "-c",
    "user.name=Test",
    "-c",
    "commit.gpgsign=false",
    "commit",
    "-q",
    "-m",
    "init",
  ]);
  return dir;
}

async function snapshotTree(root: string): Promise<{ file: string; index: Buffer }> {
  return {
    file: await readFile(join(root, FILE_NAME), "utf8"),
    index: await readFile(join(root, ".git", "index")),
  };
}

afterEach(async () => {
  await Promise.all(temps.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("GET /api/git/:id/branch", () => {
  let home = "";
  let repo = "";
  let live: Live | undefined;
  let project: Project | undefined;

  async function addProjects(
    extras: Array<Omit<Project, "id">> = [],
  ): Promise<Project[]> {
    const store = new Store(home);
    try {
      const created: Project[] = [];
      if (!store.projects().some((item) => item.id === project?.id)) {
        const vault = join(home, "vault");
        await mkdir(vault, { recursive: true });
        project = store.addProject({
          name: "Branch",
          description: "",
          root: repo,
          vault,
          remote: "",
          remotePath: "",
        });
      }
      for (const extra of extras) created.push(store.addProject(extra));
      return created;
    } finally {
      store.db.close();
    }
  }

  async function start(extras: Array<Omit<Project, "id">> = []): Promise<Project[]> {
    home = await tempDir("synapse-git-branch-home-");
    repo = await initRepo();
    const created = await addProjects(extras);
    live = await serve(home, "", 0);
    return created;
  }

  async function restart(extras: Array<Omit<Project, "id">>): Promise<Project[]> {
    await stop();
    const created = await addProjects(extras);
    live = await serve(home, "", 0);
    return created;
  }

  async function stop(): Promise<void> {
    const current = live;
    live = undefined;
    if (current) await current.close();
  }

  function server(): Live {
    if (!live) throw new Error("server closed");
    return live;
  }

  async function call(path: string, token?: string, origin?: string): Promise<CallResult> {
    const current = server();
    const res = await fetch(current.origin + path, {
      method: "GET",
      headers: {
        ...(token === "" ? {} : { authorization: "Bearer " + (token ?? current.token) }),
        ...(origin ? { origin } : {}),
      },
    });
    return { status: res.status, data: (await res.json()) as unknown };
  }

  function branchPath(id = project?.id): string {
    if (!id) throw new Error("project missing");
    return "/api/git/" + encodeURIComponent(id) + "/branch";
  }

  function expectBranch(data: unknown, branch: string | null): void {
    expect(isRecord(data)).toBe(true);
    if (!isRecord(data)) return;
    expect(Object.keys(data)).toEqual(["branch"]);
    expect(data.branch).toBe(branch);
    const blob = JSON.stringify(data);
    expect(blob).not.toContain(FILE_MARK);
    expect(blob).not.toContain(FILE_NAME);
    expect(blob).not.toContain("files");
    expect(blob).not.toContain("diff");
    expect(blob).not.toContain("truncated");
  }

  it("returns the current local branch without file data", async () => {
    await start();
    try {
      const before = await snapshotTree(repo);
      const indexStat = await stat(join(repo, ".git", "index"));
      const expected = (await inspectGit(repo))?.branch ?? null;
      expect(expected).toBeTruthy();
      const result = await call(branchPath());
      expect(result.status).toBe(200);
      expectBranch(result.data, expected);
      expect(await snapshotTree(repo)).toEqual(before);
      expect((await stat(join(repo, ".git", "index"))).mtimeMs).toBe(indexStat.mtimeMs);
    } finally {
      await stop();
    }
  });

  it("follows a branch change on the same project", async () => {
    await start();
    try {
      await runGit(repo, ["checkout", "-q", "-b", "feature-branch"]);
      const expected = (await inspectGit(repo))?.branch ?? null;
      expect(expected).toBe("feature-branch");
      const result = await call(branchPath());
      expect(result.status).toBe(200);
      expectBranch(result.data, "feature-branch");
    } finally {
      await stop();
    }
  });

  it("uses the same detached short HEAD label as inspectGit", async () => {
    await start();
    try {
      await runGit(repo, ["checkout", "-q", "--detach", "HEAD"]);
      const short = (await gitOut(repo, ["rev-parse", "--short", "HEAD"])).trim();
      const expected = (await inspectGit(repo))?.branch ?? null;
      expect(expected).toBe(short);
      const result = await call(branchPath());
      expect(result.status).toBe(200);
      expectBranch(result.data, short);
    } finally {
      await stop();
    }
  });

  it("returns null when Git is missing or the project root is not the work tree root", async () => {
    await start();
    try {
      const plain = await tempDir("synapse-git-branch-plain-");
      const nested = join(repo, "pkg");
      await mkdir(nested, { recursive: true });
      await writeFile(join(nested, "mod.ts"), "export {}\n");
      const plainVault = join(home, "plain-vault");
      const nestedVault = join(home, "nested-vault");
      await mkdir(plainVault, { recursive: true });
      await mkdir(nestedVault, { recursive: true });
      const [plainProject, nestedProject] = await restart([
        {
          name: "Plain",
          description: "",
          root: plain,
          vault: plainVault,
          remote: "",
          remotePath: "",
        },
        {
          name: "Nested",
          description: "",
          root: nested,
          vault: nestedVault,
          remote: "",
          remotePath: "",
        },
      ]);
      if (!plainProject || !nestedProject) throw new Error("projects missing");
      const missing = await call(branchPath(plainProject.id));
      expect(missing.status).toBe(200);
      expectBranch(missing.data, null);
      const nonRoot = await call(branchPath(nestedProject.id));
      expect(nonRoot.status).toBe(200);
      expectBranch(nonRoot.data, null);
      expect(await inspectGit(nested)).toBeNull();
    } finally {
      await stop();
    }
  });

  it("returns null for a remote OpenCode project without exposing remote data", async () => {
    await start();
    try {
      const vault = join(home, "remote-vault");
      await mkdir(vault, { recursive: true });
      const [remote] = await restart([
        {
          name: "Remote",
          description: "",
          root: repo,
          vault,
          remote: "user@host",
          remotePath: "/srv/demo",
        },
      ]);
      if (!remote) throw new Error("remote project missing");
      const result = await call(branchPath(remote.id));
      expect(result.status).toBe(200);
      expectBranch(result.data, null);
      const blob = JSON.stringify(result.data);
      expect(blob).not.toContain("user@host");
      expect(blob).not.toContain("/srv/demo");
      expect(blob).not.toContain(repo);
    } finally {
      await stop();
    }
  });

  it("requires auth and uses existing not-found handling for an unknown project", async () => {
    await start();
    try {
      const denied = await call(branchPath(), "");
      expect(denied.status).toBe(401);
      expect(JSON.stringify(denied.data)).not.toContain(server().token);
      expect(JSON.stringify(denied.data)).not.toContain(FILE_MARK);

      const foreign = await call(branchPath(), server().token, "http://evil.test");
      expect(foreign.status).toBe(403);

      const missing = await call("/api/git/missing-project/branch");
      expect(missing.status).toBe(400);
      expect(isRecord(missing.data) && missing.data.error).toBe("Unknown project");
      expect(JSON.stringify(missing.data)).not.toContain(FILE_MARK);
      expect(JSON.stringify(missing.data)).not.toContain(repo);

      const asPath = await call("/api/git/" + encodeURIComponent(repo) + "/branch");
      expect(asPath.status).toBe(400);
      expect(isRecord(asPath.data) && asPath.data.error).toBe("Unknown project");
    } finally {
      await stop();
    }
  });
});
