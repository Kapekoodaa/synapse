import { spawn } from "node:child_process";
import { copyFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { inspectGit } from "../apps/server/src/git";
import { diffChunks, selectDiff } from "../apps/web/src/diffChunks";

const temps: string[] = [];

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "git-selection-"));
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

function gitOut(cwd: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn("git", args, {
      cwd,
      stdio: ["ignore", "pipe", "pipe"],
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

async function initRepo(quotepath: "true" | "false" = "false"): Promise<string> {
  const dir = await tempDir();
  await run(dir, ["init", "-q"]);
  await run(dir, ["config", "status.renames", "copies"]);
  await run(dir, ["config", "diff.renames", "copies"]);
  await run(dir, ["config", "core.quotepath", quotepath]);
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

function similarBody(tag: string): string {
  return Array.from({ length: 16 }, (_, i) => `${tag} line ${i}`).join("\n") + "\n";
}

afterEach(async () => {
  await Promise.all(temps.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("diff selection", () => {
  it("keeps the correct path for header-like content and custom Git prefixes", async () => {
    const dir = await initRepo();
    await writeFile(join(dir, "note.txt"), "old\n");
    await writeFile(join(dir, "gone.txt"), "-- deleted SQL comment\n");
    await writeFile(join(dir, "blob.bin"), Buffer.from([0, 1]));
    await commitAll(dir, "initial");
    await writeFile(join(dir, "note.txt"), "++ b/other.txt\n");
    await rm(join(dir, "gone.txt"));
    await writeFile(join(dir, "blob.bin"), Buffer.from([0, 2]));
    for (const config of ["diff.mnemonicPrefix", "diff.noPrefix"]) {
      await run(dir, ["config", config, "true"]);
      const chunks = diffChunks((await inspectGit(dir))?.diff ?? "");
      expect(chunks?.get("note.txt")).toContain("+++ b/other.txt");
      expect(chunks?.has("other.txt")).toBe(false);
      expect(chunks?.get("gone.txt")).toContain("--- deleted SQL comment");
      expect(chunks?.get("blob.bin")).toContain("Binary files");
    }
  });

  it("shows both staged and unstaged changes before the first commit", async () => {
    const dir = await initRepo();
    await writeFile(join(dir, "first.md"), "staged\n");
    await run(dir, ["add", "first.md"]);
    await writeFile(join(dir, "first.md"), "unstaged\n");
    const selected = selectDiff((await inspectGit(dir))?.diff ?? "", "first.md");
    expect(selected).toContain("+staged");
    expect(selected).toContain("+unstaged");
  });

  it("selects a modified file by exact path", async () => {
    const dir = await initRepo();
    await writeFile(join(dir, "app.ts"), "one\n");
    await writeFile(join(dir, "app.ts.bak"), "bak\n");
    await commitAll(dir, "init");
    await writeFile(join(dir, "app.ts"), "two\n");
    await writeFile(join(dir, "app.ts.bak"), "changed\n");

    const info = await inspectGit(dir);
    expect(info).not.toBeNull();
    const selected = selectDiff(info?.diff ?? "", "app.ts");
    expect(selected).toContain("+two");
    expect(selected).not.toContain("app.ts.bak");
    expect(selectDiff(info?.diff ?? "", "app.ts.bak")).toContain("+changed");
  });

  it("selects a rename by destination path", async () => {
    const dir = await initRepo();
    await writeFile(join(dir, "old-name.txt"), similarBody("rename"));
    await commitAll(dir, "init");
    await run(dir, ["mv", "old-name.txt", "new-name.txt"]);
    await writeFile(join(dir, "new-name.txt"), similarBody("rename").replace("rename line 2", "RENAME"));
    await run(dir, ["add", "new-name.txt"]);

    const info = await inspectGit(dir);
    const renamed = info?.files.find((file) => file.status.includes("R"));
    expect(renamed?.path).toBe("new-name.txt");
    expect(renamed?.from).toBe("old-name.txt");
    const selected = selectDiff(info?.diff ?? "", "new-name.txt");
    expect(selected).toContain("rename to new-name.txt");
    expect(selected).toContain("+RENAME");
    expect(selectDiff(info?.diff ?? "", "old-name.txt")).toBeUndefined();
  });

  it("selects a copy by destination path", async () => {
    const dir = await initRepo();
    const body = similarBody("copy");
    await writeFile(join(dir, "copy-src.txt"), body);
    await commitAll(dir, "init");
    await copyFile(join(dir, "copy-src.txt"), join(dir, "copy-dst.txt"));
    await writeFile(join(dir, "copy-src.txt"), body.replace("copy line 1", "copy SRC"));
    await run(dir, ["add", "-A"]);

    const diff = (await inspectGit(dir))?.diff ?? "";
    const selected = selectDiff(diff, "copy-dst.txt");
    expect(selected).toContain("copy to copy-dst.txt");
    expect(selected).not.toContain("+copy SRC");
    expect(selectDiff(diff, "copy-src.txt")).toContain("+copy SRC");
  });

  it("selects spaced and nested paths, including directories named with ' b'", async () => {
    const dir = await initRepo();
    await mkdir(join(dir, "foo b"), { recursive: true });
    await writeFile(join(dir, "foo b", "bar.txt"), "one\n");
    await writeFile(join(dir, "old name.txt"), similarBody("space"));
    await commitAll(dir, "init");
    await writeFile(join(dir, "foo b", "bar.txt"), "two\n");
    await run(dir, ["mv", "old name.txt", "new name.txt"]);

    const diff = await gitOut(dir, ["diff", "HEAD", "--no-ext-diff", "--no-textconv", "--no-color"]);
    expect(selectDiff(diff, "foo b/bar.txt")).toContain("+two");
    expect(selectDiff(diff, "new name.txt")).toContain("rename to new name.txt");
    expect(selectDiff(diff, "bar.txt")).toBeUndefined();
  });

  it("selects quoted Unicode rename destinations", async () => {
    const dir = await initRepo("true");
    await writeFile(join(dir, "日本語.txt"), similarBody("uni"));
    await commitAll(dir, "init");
    await run(dir, ["mv", "日本語.txt", "中文.txt"]);

    const diff = await gitOut(dir, [
      "-c",
      "core.quotepath=true",
      "diff",
      "HEAD",
      "--no-ext-diff",
      "--no-textconv",
      "--no-color",
    ]);
    expect(diff).toContain("\\346\\227\\245");
    const selected = selectDiff(diff, "中文.txt");
    expect(selected).toBeTruthy();
    expect(selected).toContain("diff --git");
    expect(diffChunks(diff)?.has("日本語.txt")).toBe(false);
    expect(diffChunks(diff)?.has("中文.txt")).toBe(true);
  });

  it("selects a deleted file by its former path", async () => {
    const dir = await initRepo();
    await writeFile(join(dir, "gone.txt"), "bye\n");
    await commitAll(dir, "init");
    await rm(join(dir, "gone.txt"));

    const selected = selectDiff((await inspectGit(dir))?.diff ?? "", "gone.txt");
    expect(selected).toContain("-bye");
    expect(selected).toContain("+++ /dev/null");
  });

  it("selects binary rename chunks from the destination header", async () => {
    const dir = await initRepo();
    await writeFile(join(dir, "blob.bin"), Buffer.from([0, 1, 2, 3, 4, 5, 6, 7]));
    await commitAll(dir, "init");
    await run(dir, ["mv", "blob.bin", "blob2.bin"]);

    const selected = selectDiff((await inspectGit(dir))?.diff ?? "", "blob2.bin");
    expect(selected).toContain("rename to blob2.bin");
    expect(selectDiff((await inspectGit(dir))?.diff ?? "", "blob.bin")).toBeUndefined();
  });
});

describe("diffChunks synthetic paths", () => {
  it("decodes literal Unicode mixed with escaped quotes", () => {
    const diff = String.raw`diff --git "a/café \"日本\".txt" "b/café \"日本\".txt"
Binary files differ`;
    expect(selectDiff(diff, 'café "日本".txt')).toContain("Binary files");
  });

  it("keeps filenames that contain ' -> ' intact", () => {
    const diff = [
      "diff --git a/src -> name.txt b/dest -> name.txt",
      "similarity index 100%",
      "rename from src -> name.txt",
      "rename to dest -> name.txt",
      "diff --git a/keep -> me.txt b/keep -> me.txt",
      "index 1111111..2222222 100644",
      "--- a/keep -> me.txt",
      "+++ b/keep -> me.txt",
      "@@ -1 +1 @@",
      "-old",
      "+new",
    ].join("\n");

    const chunks = diffChunks(diff);
    expect(chunks?.get("dest -> name.txt")).toContain("rename from src -> name.txt");
    expect(chunks?.get("keep -> me.txt")).toContain("+new");
    expect(chunks?.has("name.txt")).toBe(false);
    expect(chunks?.has("dest")).toBe(false);
  });

  it("decodes quoted paths with spaces, octal UTF-8, and escaped quotes", () => {
    const diff = [
      'diff --git "a/caf\\303\\251 file.txt" "b/caf\\303\\251 file.txt"',
      "index 1111111..2222222 100644",
      '--- "a/caf\\303\\251 file.txt"',
      '+++ "b/caf\\303\\251 file.txt"',
      "@@ -1 +1 @@",
      "-one",
      "+two",
      'diff --git "a/say \\"hi\\".txt" "b/say \\"yo\\".txt"',
      "similarity index 100%",
      'rename from "say \\"hi\\".txt"',
      'rename to "say \\"yo\\".txt"',
    ].join("\n");

    const chunks = diffChunks(diff);
    expect(chunks?.get("café file.txt")).toContain("+two");
    expect(chunks?.get('say "yo".txt')).toContain('rename from "say \\"hi\\".txt"');
    expect(chunks?.has('say "hi".txt')).toBe(false);
  });

  it("selects a quoted binary chunk from the header when no +++ line exists", () => {
    const diff = [
      'diff --git "a/\\346\\227\\245\\346\\234\\254\\350\\252\\236.bin" "b/\\346\\227\\245\\346\\234\\254\\350\\252\\236.bin"',
      "index 1111111..2222222 100644",
      'Binary files "a/\\346\\227\\245\\346\\234\\254\\350\\252\\236.bin" and "b/\\346\\227\\245\\346\\234\\254\\350\\252\\236.bin" differ',
    ].join("\n");
    expect(selectDiff(diff, "日本語.bin")).toContain("Binary files");
  });

  it("accepts CRLF diffs and +++ lines with a trailing tab", () => {
    const diff = [
      "diff --git a/foo b/bar.txt b/foo b/bar.txt",
      "index 1111111..2222222 100644",
      "--- a/foo b/bar.txt\t",
      "+++ b/foo b/bar.txt\t",
      "@@ -1 +1 @@",
      "-one",
      "+two",
      "",
    ].join("\r\n");
    expect(selectDiff(diff, "foo b/bar.txt")).toContain("+two");
  });

  it("does not treat a shared prefix as the same file", () => {
    const diff = [
      "diff --git a/file b/file",
      "--- a/file",
      "+++ b/file",
      "@@ -1 +1 @@",
      "-a",
      "+b",
      "diff --git a/file2 b/file2",
      "--- a/file2",
      "+++ b/file2",
      "@@ -1 +1 @@",
      "-c",
      "+d",
    ].join("\n");

    expect(selectDiff(diff, "file")).toContain("+b");
    expect(selectDiff(diff, "file")).not.toContain("+d");
    expect(selectDiff(diff, "file2")).toContain("+d");
  });
});
