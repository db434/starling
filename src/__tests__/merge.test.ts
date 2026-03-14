import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "fs";
import path from "path";
import os from "os";
import { execFileSync } from "child_process";
import Database from "better-sqlite3";
import { openMemoryDatabase } from "../db/schema.js";
import { acquireMergeLock, processMerge } from "../merge.js";
import { createWorktree } from "../worktree.js";

let repoDir: string;
let db: Database.Database;

beforeEach(() => {
  db = openMemoryDatabase();

  // Create a temp git repo with an initial commit and a package.json with test script
  repoDir = fs.mkdtempSync(path.join(os.tmpdir(), "conductor-merge-"));
  execFileSync("git", ["init"], { cwd: repoDir });
  execFileSync("git", ["config", "user.email", "test@test.com"], { cwd: repoDir });
  execFileSync("git", ["config", "user.name", "Test"], { cwd: repoDir });
  fs.writeFileSync(path.join(repoDir, "README.md"), "# Test\n");
  // No build/test scripts => no verification commands to run
  fs.writeFileSync(
    path.join(repoDir, "package.json"),
    JSON.stringify({ name: "test", scripts: {} }),
  );
  execFileSync("git", ["add", "."], { cwd: repoDir });
  execFileSync("git", ["commit", "-m", "init"], { cwd: repoDir });
});

afterEach(() => {
  try {
    execFileSync("git", ["worktree", "prune"], { cwd: repoDir });
  } catch {
    // ignore
  }
  fs.rmSync(repoDir, { recursive: true, force: true });
  db.close();
});

describe("acquireMergeLock", () => {
  it("acquires lock on first call", () => {
    const release = acquireMergeLock(db);
    expect(release).not.toBeNull();
    release!();
  });

  it("returns null when already locked", () => {
    const release1 = acquireMergeLock(db);
    expect(release1).not.toBeNull();

    const release2 = acquireMergeLock(db);
    expect(release2).toBeNull();

    release1!();
  });

  it("allows re-acquisition after release", () => {
    const release1 = acquireMergeLock(db);
    release1!();

    const release2 = acquireMergeLock(db);
    expect(release2).not.toBeNull();
    release2!();
  });
});

describe("processMerge", () => {
  it("merges a branch with changes into main", async () => {
    // Create a worktree and make changes
    const wt = await createWorktree(repoDir, "task-mrg1", "conductor/feature");
    fs.writeFileSync(path.join(wt.path, "new-file.ts"), "export const x = 1;\n");
    execFileSync("git", ["add", "new-file.ts"], { cwd: wt.path });
    execFileSync("git", ["commit", "-m", "add feature"], { cwd: wt.path });

    const result = await processMerge(
      repoDir,
      wt.path,
      "conductor/feature",
      "Add new feature",
    );

    expect(result).toEqual({ ok: true });

    // Verify the file exists on main
    const mainFiles = execFileSync("git", ["ls-files"], {
      cwd: repoDir,
      encoding: "utf-8",
    });
    expect(mainFiles).toContain("new-file.ts");
  });

  it("cleans up worktree and branch after merge", async () => {
    const wt = await createWorktree(repoDir, "task-mrg2", "conductor/cleanup-test");
    fs.writeFileSync(path.join(wt.path, "file.ts"), "export {};\n");
    execFileSync("git", ["add", "file.ts"], { cwd: wt.path });
    execFileSync("git", ["commit", "-m", "add file"], { cwd: wt.path });

    await processMerge(repoDir, wt.path, "conductor/cleanup-test", "Test cleanup");

    // Worktree should be removed
    expect(fs.existsSync(wt.path)).toBe(false);

    // Branch should be deleted
    const branches = execFileSync("git", ["branch"], {
      cwd: repoDir,
      encoding: "utf-8",
    });
    expect(branches).not.toContain("conductor/cleanup-test");
  });
});
