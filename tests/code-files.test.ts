import { spawn } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { listCodeFiles, readCodeFile } from "../apps/server/src/codeFiles";
import { createFileSymlink, fileSymlinksSupported } from "./fixture-links";

const temps: string[] = [];

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "code-files-"));
  temps.push(dir);
  return dir;
}

function run(cwd: string, args: string[]): Promise<void> {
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

function gitOut(cwd: string, args: string[], input?: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn("git", args, {
      cwd,
      stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"],
      windowsHide: true,
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0" },
    });
    let out = "";
    const stdout = child.stdout;
    if (!stdout) {
      reject(new Error("git stdout missing"));
      return;
    }
    stdout.setEncoding("utf8");
    stdout.on("data", (chunk: string) => {
      out += chunk;
    });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) resolve(out);
      else reject(new Error(`git ${args.join(" ")} exited ${String(code)}`));
    });
    if (input !== undefined) child.stdin?.end(input);
  });
}

async function initRepo(): Promise<string> {
  const dir = await tempDir();
  await run(dir, ["init", "-q"]);
  await run(dir, ["config", "core.quotepath", "false"]);
  await run(dir, ["config", "status.renames", "true"]);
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

async function expectSafeReject(promise: Promise<unknown>, leaked: string[]): Promise<void> {
  try {
    await promise;
    throw new Error("expected rejection");
  } catch (error) {
    expect(error).toBeInstanceOf(Error);
    const message = error instanceof Error ? error.message : String(error);
    expect(message).not.toBe("expected rejection");
    expect(message.toLowerCase()).not.toContain("fatal:");
    expect(message.toLowerCase()).not.toContain("error:");
    expect(message.toLowerCase()).not.toContain("pathspec");
    for (const value of leaked) expect(message).not.toContain(value);
  }
}

afterEach(async () => {
  await Promise.all(temps.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("listCodeFiles and readCodeFile", () => {
  it("reads staged text with spaces and Unicode, including a staged rename", async () => {
    const dir = await initRepo();
    await mkdir(join(dir, "src dir"), { recursive: true });
    await writeFile(join(dir, "src dir", "hello world.ts"), "export const spaced = 1\n");
    await writeFile(join(dir, "src dir", "源.ts"), "export const uni = '内容'\n");
    await writeFile(join(dir, "old-name.ts"), "export const renamed = true\n");
    await commitAll(dir, "init");
    await run(dir, ["mv", "old-name.ts", "new-name.ts"]);

    const listed = await listCodeFiles(dir);
    expect(listed.truncated).toBe(false);
    expect(listed.files).toEqual(["new-name.ts", "src dir/hello world.ts", "src dir/源.ts"]);
    expect(await readCodeFile(dir, "src dir/hello world.ts")).toEqual({
      path: "src dir/hello world.ts",
      text: "export const spaced = 1\n",
    });
    expect(await readCodeFile(dir, "src dir/源.ts")).toEqual({
      path: "src dir/源.ts",
      text: "export const uni = '内容'\n",
    });
    expect(await readCodeFile(dir, "new-name.ts")).toEqual({
      path: "new-name.ts",
      text: "export const renamed = true\n",
    });
    await expectSafeReject(readCodeFile(dir, "old-name.ts"), [dir, "old-name.ts"]);
  });

  it("returns index content after later uncommitted disk edits", async () => {
    const dir = await initRepo();
    await writeFile(join(dir, "app.ts"), "staged\n");
    await run(dir, ["add", "app.ts"]);
    await writeFile(join(dir, "app.ts"), "disk edit\n");

    expect((await listCodeFiles(dir)).files).toEqual(["app.ts"]);
    expect(await readCodeFile(dir, "app.ts")).toEqual({ path: "app.ts", text: "staged\n" });
  });

  it("denies binary, symlink, untracked, hidden, secret, and traversal paths", async () => {
    const dir = await initRepo();
    await writeFile(join(dir, "ok.ts"), "ok\n");
    await writeFile(join(dir, "blob.ts"), Buffer.from([0x61, 0x00, 0x62]));
    await writeFile(join(dir, "latin.ts"), Buffer.from([0xff, 0xfe, 0xfd]));
    await writeFile(join(dir, "photo.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    await writeFile(join(dir, ".hidden.ts"), "secret-hidden\n");
    await mkdir(join(dir, "src", ".priv"), { recursive: true });
    await writeFile(join(dir, "src", ".priv", "nested.ts"), "nope\n");
    await writeFile(join(dir, "credentials.json"), '{"token":"abc"}\n');
    await writeFile(join(dir, "id_rsa"), "-----BEGIN KEY-----\n");
    await writeFile(join(dir, "notes.txt"), "visible\n");
    await run(dir, ["add", "-A"]);
    await writeFile(join(dir, "fresh.ts"), "untracked\n");

    const targetOid = (await gitOut(dir, ["hash-object", "-w", "ok.ts"])).trim();
    await run(dir, ["update-index", "--add", "--cacheinfo", `120000,${targetOid},link.ts`]);
    await run(dir, ["update-index", "--add", "--cacheinfo", `160000,${"a".repeat(40)},vendor`]);

    if (fileSymlinksSupported()) {
      await writeFile(join(dir, "real.ts"), "real\n");
      createFileSymlink(join(dir, "ok.ts"), join(dir, "disk-link.ts"));
    }

    const listed = await listCodeFiles(dir);
    expect(listed.files).toEqual(["blob.ts", "latin.ts", "notes.txt", "ok.ts"]);
    expect(listed.files).not.toContain("fresh.ts");
    expect(listed.files).not.toContain("link.ts");
    expect(listed.files).not.toContain("photo.png");
    expect(listed.files).not.toContain(".hidden.ts");
    expect(listed.files).not.toContain("src/.priv/nested.ts");
    expect(listed.files).not.toContain("credentials.json");
    expect(listed.files).not.toContain("id_rsa");
    expect(listed.files).not.toContain("disk-link.ts");

    await expectSafeReject(readCodeFile(dir, "blob.ts"), [dir, "blob.ts"]);
    await expectSafeReject(readCodeFile(dir, "latin.ts"), [dir, "latin.ts"]);
    await expectSafeReject(readCodeFile(dir, "fresh.ts"), [dir, "fresh.ts"]);
    await expectSafeReject(readCodeFile(dir, "link.ts"), [dir, "link.ts"]);
    await expectSafeReject(readCodeFile(dir, ".hidden.ts"), [dir, ".hidden.ts"]);
    await expectSafeReject(readCodeFile(dir, "credentials.json"), [dir, "credentials.json"]);
    await expectSafeReject(readCodeFile(dir, "../ok.ts"), [dir, "../ok.ts"]);
    await expectSafeReject(readCodeFile(dir, join(dir, "ok.ts")), [dir]);
    await expectSafeReject(readCodeFile(dir, "src\\ok.ts"), [dir]);
  });

  it("rejects oversized staged files", async () => {
    const dir = await initRepo();
    await writeFile(join(dir, "huge.ts"), "a".repeat(1024 * 1024 + 1));
    await run(dir, ["add", "huge.ts"]);
    await expectSafeReject(readCodeFile(dir, "huge.ts"), [dir, "huge.ts"]);
  });

  it("rejects a subdirectory of a parent repository", async () => {
    const dir = await initRepo();
    await mkdir(join(dir, "pkg"), { recursive: true });
    await writeFile(join(dir, "pkg", "mod.ts"), "export {}\n");
    await run(dir, ["add", "pkg/mod.ts"]);

    await expectSafeReject(listCodeFiles(join(dir, "pkg")), [dir, join(dir, "pkg")]);
    await expectSafeReject(readCodeFile(join(dir, "pkg"), "mod.ts"), [dir, "mod.ts"]);
    expect((await listCodeFiles(dir)).files).toEqual(["pkg/mod.ts"]);
  });

  it("ignores inherited GIT_DIR and GIT_WORK_TREE from another repository", async () => {
    const dir = await initRepo();
    await writeFile(join(dir, "app.ts"), "from-this\n");
    await run(dir, ["add", "app.ts"]);
    const other = await initRepo();
    await writeFile(join(other, "secret.ts"), "from-other\n");
    await run(other, ["add", "secret.ts"]);

    const previousDir = process.env.GIT_DIR;
    const previousTree = process.env.GIT_WORK_TREE;
    try {
      process.env.GIT_DIR = join(other, ".git");
      process.env.GIT_WORK_TREE = other;
      expect((await listCodeFiles(dir)).files).toEqual(["app.ts"]);
      expect(await readCodeFile(dir, "app.ts")).toEqual({ path: "app.ts", text: "from-this\n" });
      await expectSafeReject(readCodeFile(dir, "secret.ts"), [dir, other, "secret.ts", "from-other"]);
    } finally {
      if (previousDir === undefined) delete process.env.GIT_DIR;
      else process.env.GIT_DIR = previousDir;
      if (previousTree === undefined) delete process.env.GIT_WORK_TREE;
      else process.env.GIT_WORK_TREE = previousTree;
    }
  });

  it("reads an exact staged path after the listing byte cap and keeps glob names literal", async () => {
    const dir = await initRepo();
    await writeFile(join(dir, "foo.ts"), "exact\n");
    await writeFile(join(dir, "fooX.ts"), "glob-decoy\n");
    if (process.platform !== "win32") {
      await writeFile(join(dir, "foo*.ts"), "literal-star\n");
    }
    await run(dir, ["add", "-A"]);

    const pad = "n".repeat(180);
    const total = 9000;
    const shared = (await gitOut(dir, ["hash-object", "-w", "--stdin"], "export const shared = 1\n")).trim();
    const lastText = `export const n = ${total - 1}\n`;
    const lastOid = (await gitOut(dir, ["hash-object", "-w", "--stdin"], lastText)).trim();
    const last = `f${String(total - 1).padStart(5, "0")}-${pad}.ts`;
    const indexInfo = Array.from({ length: total }, (_, index) => {
      const name = `f${String(index).padStart(5, "0")}-${pad}.ts`;
      const oid = index === total - 1 ? lastOid : shared;
      return `100644 ${oid} 0\t${name}`;
    }).join("\n") + "\n";
    await gitOut(dir, ["update-index", "--index-info"], indexInfo);

    const listing = await gitOut(dir, ["ls-files", "--stage", "-z"]);
    expect(Buffer.byteLength(listing)).toBeGreaterThan(2_000_000);

    const listed = await listCodeFiles(dir);
    expect(listed.truncated).toBe(true);
    expect(listed.files.length).toBeLessThanOrEqual(2000);
    expect(listed.files).not.toContain(last);

    expect(await readCodeFile(dir, last)).toEqual({ path: last, text: lastText });
    expect(await readCodeFile(dir, "foo.ts")).toEqual({ path: "foo.ts", text: "exact\n" });
    expect(await readCodeFile(dir, "fooX.ts")).toEqual({ path: "fooX.ts", text: "glob-decoy\n" });
    if (process.platform === "win32") {
      await expectSafeReject(readCodeFile(dir, "foo*.ts"), [dir, "foo*.ts"]);
    } else {
      expect(await readCodeFile(dir, "foo*.ts")).toEqual({ path: "foo*.ts", text: "literal-star\n" });
    }
  }, 30_000);

  it("reads the index copy of an unstaged delete and rejects conflicts and intent-to-add", async () => {
    const dir = await initRepo();
    await writeFile(join(dir, "gone.ts"), "index-copy\n");
    await writeFile(join(dir, "conflict.ts"), "base\n");
    await commitAll(dir, "init");
    await rm(join(dir, "gone.ts"));
    expect(await readCodeFile(dir, "gone.ts")).toEqual({ path: "gone.ts", text: "index-copy\n" });

    const branch = (await gitOut(dir, ["branch", "--show-current"])).trim();
    await run(dir, ["checkout", "-q", "-b", "other"]);
    await writeFile(join(dir, "conflict.ts"), "other\n");
    await run(dir, ["add", "conflict.ts"]);
    await commitAll(dir, "other");
    await run(dir, ["checkout", "-q", branch]);
    await writeFile(join(dir, "conflict.ts"), "main\n");
    await run(dir, ["add", "conflict.ts"]);
    await commitAll(dir, "main");
    await expect(run(dir, ["merge", "other"])).rejects.toThrow();
    const status = await gitOut(dir, ["status", "--porcelain=v1", "--", "conflict.ts"]);
    expect(status.startsWith("UU")).toBe(true);
    await expectSafeReject(readCodeFile(dir, "conflict.ts"), [dir, "conflict.ts", "main", "other"]);

    await run(dir, ["merge", "--abort"]);
    await writeFile(join(dir, "intent.ts"), "disk-only-intent\n");
    await run(dir, ["add", "-N", "intent.ts"]);
    await expectSafeReject(readCodeFile(dir, "intent.ts"), [dir, "intent.ts", "disk-only-intent"]);
  });

  it("applies Windows reserved-name exclusions only on Windows", async () => {
    const dir = await initRepo();
    if (process.platform === "win32") {
      await expectSafeReject(readCodeFile(dir, "con.ts"), [dir, "con.ts"]);
      await expectSafeReject(readCodeFile(dir, "aux.ts"), [dir, "aux.ts"]);
    } else {
      await writeFile(join(dir, "con.ts"), "linux-ok\n");
      await run(dir, ["add", "con.ts"]);
      expect(await readCodeFile(dir, "con.ts")).toEqual({ path: "con.ts", text: "linux-ok\n" });
    }
  });
});
