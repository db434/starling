/**
 * Crash recovery: reconcile task store with git/process state on startup.
 *
 * Adapted from aviary's recovery.ts. Simplified because we use the SDK
 * (no PID-based process detection needed — SDK sessions are ephemeral).
 *
 * On startup:
 * 1. Find tasks in non-terminal active states (in_progress, in_review, in_merge_queue)
 * 2. For in_progress tasks: check if worktree has committed work
 *    - If yes: advance to in_review
 *    - If no: mark as failed
 * 3. For in_merge_queue tasks: check if branch was merged to main
 *    - If yes: mark as done
 *    - If no: return to in_progress for full reprocessing
 * 4. Clean up orphaned worktrees
 */
import { execFile } from "child_process";
import { promisify } from "util";
import Database from "better-sqlite3";
import { getTask, updateTaskStatus, updateTaskMetrics } from "./tasks.js";
import { cleanupOrphanedWorktrees } from "./worktree.js";
import type { Task } from "./types.js";

const execFileAsync = promisify(execFile);

export interface RecoveryResult {
  recovered: number;
  failed: number;
  cleaned_worktrees: number;
}

/** Check if a branch has commits ahead of main. */
async function branchHasWork(
  repoPath: string,
  branchName: string,
  mainBranch: string,
): Promise<boolean> {
  try {
    const { stdout } = await execFileAsync(
      "git",
      ["rev-list", "--count", `${mainBranch}..${branchName}`],
      { cwd: repoPath, timeout: 10000 },
    );
    return parseInt(stdout.trim(), 10) > 0;
  } catch {
    return false;
  }
}

/** Check if a branch has been merged into main. */
async function branchIsMerged(
  repoPath: string,
  branchName: string,
  mainBranch: string,
): Promise<boolean> {
  try {
    const { stdout } = await execFileAsync(
      "git",
      ["branch", "--merged", mainBranch],
      { cwd: repoPath, timeout: 10000 },
    );
    return stdout.split("\n").some((line) => line.trim() === branchName);
  } catch {
    return false;
  }
}

/** Detect the main branch name. */
async function detectMainBranch(repoPath: string): Promise<string> {
  try {
    await execFileAsync("git", ["rev-parse", "--verify", "main"], {
      cwd: repoPath,
      timeout: 5000,
    });
    return "main";
  } catch {
    return "master";
  }
}

/**
 * Recover stalled tasks after a crash.
 *
 * Call this on orchestrator startup before entering the main loop.
 */
export async function recoverStalledTasks(
  db: Database.Database,
  repoPath: string,
): Promise<RecoveryResult> {
  const result: RecoveryResult = { recovered: 0, failed: 0, cleaned_worktrees: 0 };
  const mainBranch = await detectMainBranch(repoPath);

  // Find active tasks that may have been interrupted
  const activeTasks = db
    .prepare(
      "SELECT * FROM tasks WHERE status IN ('in_progress', 'in_review', 'in_merge_queue')",
    )
    .all() as any[];

  const activeWorktreePaths = new Set<string>();

  for (const row of activeTasks) {
    const task = getTask(db, row.id);
    if (!task) continue;

    switch (task.status) {
      case "in_progress": {
        if (task.branch_name && task.worktree_path) {
          const hasWork = await branchHasWork(repoPath, task.branch_name, mainBranch);
          if (hasWork) {
            // Worker made progress — needs review
            // Transition: in_progress -> in_review
            updateTaskStatus(db, task.id, "in_review");
            activeWorktreePaths.add(task.worktree_path);
            result.recovered++;
          } else {
            // No work committed — mark as failed for retry
            updateTaskStatus(db, task.id, "failed");
            updateTaskMetrics(db, task.id, {
              error_summary: "Worker process died before committing work",
            });
            result.failed++;
          }
        } else {
          // No branch/worktree info — can't recover
          updateTaskStatus(db, task.id, "failed");
          updateTaskMetrics(db, task.id, {
            error_summary: "Crashed before worktree was created",
          });
          result.failed++;
        }
        break;
      }

      case "in_review": {
        // Review was interrupted. Check if worktree still exists —
        // if not, reset to ready so the task reruns from scratch.
        if (task.worktree_path) {
          try {
            const { statSync } = await import("fs");
            statSync(task.worktree_path);
            // Worktree exists — requeue for review by moving back to in_progress
            // (processTask will detect existing committed work and skip to review)
            activeWorktreePaths.add(task.worktree_path);
            result.recovered++;
          } catch {
            // Worktree gone — full reset: in_review -> in_progress -> failed -> pending
            updateTaskStatus(db, task.id, "in_progress");
            updateTaskStatus(db, task.id, "failed");
            updateTaskStatus(db, task.id, "pending");
            db.prepare("UPDATE tasks SET worktree_path = NULL, branch_name = NULL WHERE id = ?").run(task.id);
            result.recovered++;
          }
        } else {
          // No worktree recorded — reset to pending
          updateTaskStatus(db, task.id, "in_progress");
          updateTaskStatus(db, task.id, "failed");
          updateTaskStatus(db, task.id, "pending");
          result.recovered++;
        }
        break;
      }

      case "in_merge_queue": {
        if (task.branch_name) {
          const merged = await branchIsMerged(repoPath, task.branch_name, mainBranch);
          if (merged) {
            // Merge completed — mark as done
            updateTaskStatus(db, task.id, "done");
            result.recovered++;
          } else {
            // Merge didn't complete — return to in_progress for full reprocessing
            updateTaskStatus(db, task.id, "in_progress");
            if (task.worktree_path) {
              activeWorktreePaths.add(task.worktree_path);
            }
            result.recovered++;
          }
        } else {
          updateTaskStatus(db, task.id, "failed");
          updateTaskMetrics(db, task.id, {
            error_summary: "In merge queue but no branch name recorded",
          });
          result.failed++;
        }
        break;
      }
    }
  }

  // Clean up orphaned worktrees
  const cleaned = await cleanupOrphanedWorktrees(repoPath, activeWorktreePaths);
  result.cleaned_worktrees = cleaned.length;

  return result;
}
