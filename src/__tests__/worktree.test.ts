import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "fs";
import path from "path";
import os from "os";
import { execFileSync } from "child_process";
import {
  createWorktree,
  removeWorktree,
  listWorktrees,
  cleanupOrphanedWorktrees,
  taskBranchName,
} from "../worktree.js";

let repoDir: string;

beforeEach(() => {
  // Create a temp git repo with an initial commit
  repoDir = fs.mkdtempSync(path.join(os.tmpdir(), "conductor-wt-"));
  execFileSync("git", ["init"], { cwd: repoDir });
  execFileSync("git", ["config", "user.email", "test@test.com"], { cwd: repoDir });
  execFileSync("git", ["config", "user.name", "Test"], { cwd: repoDir });
  fs.writeFileSync(path.join(repoDir, "README.md"), "# Test\n");
  execFileSync("git", ["add", "."], { cwd: repoDir });
  execFileSync("git", ["commit", "-m", "init"], { cwd: repoDir });
});

afterEach(() => {
  // Clean up all worktrees before removing the directory
  try {
    execFileSync("git", ["worktree", "prune"], { cwd: repoDir });
  } catch {
    // ignore
  }
  fs.rmSync(repoDir, { recursive: true, force: true });
});

describe("createWorktree", () => {
  it("creates a worktree with a new branch", async () => {
    const wt = await createWorktree(repoDir, "task-abc123", "conductor/test-branch");
    expect(fs.existsSync(wt.path)).toBe(true);
    expect(wt.branch).toBe("conductor/test-branch");

    // Verify the worktree has the repo files
    expect(fs.existsSync(path.join(wt.path, "README.md"))).toBe(true);
  });

  it("reuses existing branch", async () => {
    // Create branch first
    execFileSync("git", ["branch", "conductor/existing"], { cwd: repoDir });

    const wt = await createWorktree(repoDir, "task-def456", "conductor/existing");
    expect(fs.existsSync(wt.path)).toBe(true);
    expect(wt.branch).toBe("conductor/existing");
  });

  it("cleans up stale worktree at same path", async () => {
    const wt1 = await createWorktree(repoDir, "task-aaa", "conductor/first");
    // Create another worktree at the same task ID (simulates retry)
    await removeWorktree(repoDir, wt1.path, "conductor/first");
    const wt2 = await createWorktree(repoDir, "task-aaa", "conductor/second");
    expect(fs.existsSync(wt2.path)).toBe(true);
    expect(wt2.branch).toBe("conductor/second");
  });
});

describe("removeWorktree", () => {
  it("removes worktree and optionally deletes branch", async () => {
    const wt = await createWorktree(repoDir, "task-rm1", "conductor/to-remove");
    await removeWorktree(repoDir, wt.path, "conductor/to-remove");
    expect(fs.existsSync(wt.path)).toBe(false);

    // Branch should be deleted
    const branchResult = execFileSync("git", ["branch"], {
      cwd: repoDir,
      encoding: "utf-8",
    });
    expect(branchResult).not.toContain("conductor/to-remove");
  });

  it("handles already-removed worktree gracefully", async () => {
    const wt = await createWorktree(repoDir, "task-rm2", "conductor/gone");
    fs.rmSync(wt.path, { recursive: true, force: true });
    // Should not throw
    await removeWorktree(repoDir, wt.path, "conductor/gone");
  });
});

describe("listWorktrees", () => {
  it("lists all worktrees", async () => {
    await createWorktree(repoDir, "task-ls1", "conductor/list-1");
    await createWorktree(repoDir, "task-ls2", "conductor/list-2");

    const worktrees = await listWorktrees(repoDir);
    // Should include the main worktree + 2 created ones
    expect(worktrees.length).toBeGreaterThanOrEqual(2);
    const branches = worktrees.map((wt) => wt.branch);
    expect(branches).toContain("conductor/list-1");
    expect(branches).toContain("conductor/list-2");
  });
});

describe("cleanupOrphanedWorktrees", () => {
  it("removes worktrees not in active set", async () => {
    const wt1 = await createWorktree(repoDir, "task-cl1", "conductor/active");
    const wt2 = await createWorktree(repoDir, "task-cl2", "conductor/orphan");

    const activeSet = new Set([wt1.path]);
    const cleaned = await cleanupOrphanedWorktrees(repoDir, activeSet);

    expect(cleaned).toContain(wt2.path);
    expect(fs.existsSync(wt2.path)).toBe(false);
    expect(fs.existsSync(wt1.path)).toBe(true);
  });
});

describe("taskBranchName", () => {
  it("generates a slug-based branch name", () => {
    const name = taskBranchName("abc12345-def", "Implement Auth Endpoint");
    expect(name).toBe("conductor/implement-auth-endpoint-abc12345");
  });

  it("handles special characters", () => {
    const name = taskBranchName("xyz", "Fix: bug #123 (critical!)");
    expect(name).toMatch(/^conductor\/fix-bug-123-critical/);
  });

  it("truncates long titles", () => {
    const name = taskBranchName("id", "A".repeat(100));
    expect(name.length).toBeLessThan(60);
  });
});
