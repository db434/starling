import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "fs";
import path from "path";
import os from "os";
import { execFileSync } from "child_process";
import Database from "better-sqlite3";
import { openMemoryDatabase } from "../db/schema.js";
import { createTask, updateTaskStatus, updateTaskMetrics, getTask } from "../tasks.js";
import { recoverStalledTasks } from "../recovery.js";
import { createWorktree } from "../worktree.js";

let repoDir: string;
let db: Database.Database;

beforeEach(() => {
  db = openMemoryDatabase();

  repoDir = fs.mkdtempSync(path.join(os.tmpdir(), "conductor-recovery-"));
  execFileSync("git", ["init"], { cwd: repoDir });
  execFileSync("git", ["config", "user.email", "test@test.com"], { cwd: repoDir });
  execFileSync("git", ["config", "user.name", "Test"], { cwd: repoDir });
  fs.writeFileSync(path.join(repoDir, "README.md"), "# Test\n");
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

describe("recoverStalledTasks", () => {
  it("marks in_progress tasks without work as failed", async () => {
    const task = createTask(db, { title: "Stalled" });
    updateTaskStatus(db, task.id, "ready");
    updateTaskStatus(db, task.id, "in_progress");

    // Create worktree but make NO commits
    const wt = await createWorktree(repoDir, task.id, "conductor/stalled");
    updateTaskMetrics(db, task.id, {
      worktree_path: wt.path,
      branch_name: "conductor/stalled",
    });

    const result = await recoverStalledTasks(db, repoDir);
    expect(result.failed).toBe(1);

    const recovered = getTask(db, task.id)!;
    expect(recovered.status).toBe("failed");
    expect(recovered.error_summary).toContain("before committing work");
  });

  it("advances in_progress tasks with committed work to in_review", async () => {
    const task = createTask(db, { title: "Has work" });
    updateTaskStatus(db, task.id, "ready");
    updateTaskStatus(db, task.id, "in_progress");

    // Create worktree and commit work
    const wt = await createWorktree(repoDir, task.id, "conductor/has-work");
    fs.writeFileSync(path.join(wt.path, "feature.ts"), "export {};\n");
    execFileSync("git", ["add", "feature.ts"], { cwd: wt.path });
    execFileSync("git", ["commit", "-m", "add feature"], { cwd: wt.path });

    updateTaskMetrics(db, task.id, {
      worktree_path: wt.path,
      branch_name: "conductor/has-work",
    });

    const result = await recoverStalledTasks(db, repoDir);
    expect(result.recovered).toBe(1);

    const recovered = getTask(db, task.id)!;
    expect(recovered.status).toBe("in_review");
  });

  it("marks in_merge_queue tasks as done if branch is merged", async () => {
    const task = createTask(db, { title: "Merged" });
    updateTaskStatus(db, task.id, "ready");
    updateTaskStatus(db, task.id, "in_progress");
    updateTaskStatus(db, task.id, "in_review");
    updateTaskStatus(db, task.id, "in_merge_queue");

    // Simulate a merged branch: create branch, merge it to main
    execFileSync("git", ["checkout", "-b", "conductor/merged-task"], { cwd: repoDir });
    fs.writeFileSync(path.join(repoDir, "done.ts"), "export {};\n");
    execFileSync("git", ["add", "done.ts"], { cwd: repoDir });
    execFileSync("git", ["commit", "-m", "done"], { cwd: repoDir });
    execFileSync("git", ["checkout", "main"], { cwd: repoDir });
    execFileSync("git", ["merge", "conductor/merged-task"], { cwd: repoDir });

    updateTaskMetrics(db, task.id, { branch_name: "conductor/merged-task" });

    const result = await recoverStalledTasks(db, repoDir);
    expect(result.recovered).toBe(1);

    const recovered = getTask(db, task.id)!;
    expect(recovered.status).toBe("done");
  });

  it("returns in_merge_queue tasks to in_progress if not merged", async () => {
    const task = createTask(db, { title: "Not merged" });
    updateTaskStatus(db, task.id, "ready");
    updateTaskStatus(db, task.id, "in_progress");
    updateTaskStatus(db, task.id, "in_review");
    updateTaskStatus(db, task.id, "in_merge_queue");

    // Create unmerged branch with a commit NOT on main
    execFileSync("git", ["checkout", "-b", "conductor/unmerged"], { cwd: repoDir });
    fs.writeFileSync(path.join(repoDir, "pending.ts"), "export {};\n");
    execFileSync("git", ["add", "pending.ts"], { cwd: repoDir });
    execFileSync("git", ["commit", "-m", "pending work"], { cwd: repoDir });
    execFileSync("git", ["checkout", "main"], { cwd: repoDir });
    updateTaskMetrics(db, task.id, { branch_name: "conductor/unmerged" });

    const result = await recoverStalledTasks(db, repoDir);
    expect(result.recovered).toBe(1);

    const recovered = getTask(db, task.id)!;
    expect(recovered.status).toBe("in_progress");
  });

  it("does not touch completed tasks", async () => {
    const task = createTask(db, { title: "Done" });
    updateTaskStatus(db, task.id, "ready");
    updateTaskStatus(db, task.id, "in_progress");
    updateTaskStatus(db, task.id, "in_review");
    updateTaskStatus(db, task.id, "in_merge_queue");
    updateTaskStatus(db, task.id, "done");

    const result = await recoverStalledTasks(db, repoDir);
    expect(result.recovered).toBe(0);
    expect(result.failed).toBe(0);
  });
});
