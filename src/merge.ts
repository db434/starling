/**
 * Serialized merge queue.
 *
 * Workers complete in parallel but merge sequentially:
 * 1. Rebase worker branch on latest main
 * 2. Re-run fast verification
 * 3. Squash merge to main
 * 4. Clean up worktree and branch
 *
 * Only one merge proceeds at a time (mutex).
 */
import { execFile } from "child_process";
import { promisify } from "util";
import Database from "better-sqlite3";
import { removeWorktree } from "./worktree.js";
import { runVerification, formatVerificationFeedback } from "./verification.js";
import { detectVerificationCommands } from "./context-builder.js";
import { spawnConflictResolver } from "./conflict-resolver.js";
import type { VerificationResult } from "./verification.js";

const execFileAsync = promisify(execFile);

export type MergeOutcome =
  | { ok: true }
  | { ok: false; reason: "rebase_conflict" | "verification_failed" | "merge_failed"; details: string };

/** Acquire the merge lock. Returns a release function, or null if already locked. */
export function acquireMergeLock(db: Database.Database): (() => void) | null {
  // Use a simple SQLite-based lock via a table row
  db.exec(`
    CREATE TABLE IF NOT EXISTS merge_lock (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      locked_at DATETIME,
      locked_by TEXT
    )
  `);

  const tryLock = db.transaction(() => {
    const row = db.prepare("SELECT * FROM merge_lock WHERE id = 1").get() as any;
    if (row) return false; // already locked
    db.prepare(
      "INSERT INTO merge_lock (id, locked_at, locked_by) VALUES (1, CURRENT_TIMESTAMP, ?)",
    ).run("conductor");
    return true;
  });

  if (!tryLock()) return null;

  return () => {
    db.prepare("DELETE FROM merge_lock WHERE id = 1").run();
  };
}

/** Get the name of the main branch (main or master). */
async function getMainBranch(repoPath: string): Promise<string> {
  try {
    const { stdout } = await execFileAsync(
      "git",
      ["symbolic-ref", "refs/remotes/origin/HEAD"],
      { cwd: repoPath, timeout: 5000 },
    );
    const ref = stdout.trim();
    return ref.replace("refs/remotes/origin/", "");
  } catch {
    // Fallback: check if 'main' exists, otherwise use 'master'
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
}

/** Rebase the worker branch on the latest main. */
async function rebaseOnMain(
  repoPath: string,
  worktreePath: string,
  mainBranch: string,
  abortOnFailure: boolean = true,
): Promise<{ ok: true } | { ok: false; details: string }> {
  try {
    // Fetch latest main and determine the rebase target.
    // Prefer origin/mainBranch (freshly fetched) over the local branch,
    // which may be stale if other merges advanced main since this worktree was created.
    let rebaseTarget = mainBranch;
    try {
      await execFileAsync("git", ["fetch", "origin", mainBranch], {
        cwd: repoPath,
        timeout: 30000,
      });
      rebaseTarget = `origin/${mainBranch}`;
    } catch {
      // May not have a remote — fall back to local main branch
    }

    // Rebase in the worktree
    await execFileAsync(
      "git",
      ["rebase", rebaseTarget],
      { cwd: worktreePath, timeout: 60000 },
    );
    return { ok: true };
  } catch (err: any) {
    if (abortOnFailure) {
      try {
        await execFileAsync("git", ["rebase", "--abort"], {
          cwd: worktreePath,
          timeout: 10000,
        });
      } catch {
        // Already aborted or not in rebase state
      }
    }
    return {
      ok: false,
      details: err.stderr || err.message || String(err),
    };
  }
}

/** Abort an in-progress rebase. */
async function abortRebase(worktreePath: string): Promise<void> {
  try {
    await execFileAsync("git", ["rebase", "--abort"], {
      cwd: worktreePath,
      timeout: 10000,
    });
  } catch {
    // Not in rebase state or already aborted
  }
}

/** Squash merge a branch into main. */
async function squashMerge(
  repoPath: string,
  branchName: string,
  commitMessage: string,
  mainBranch: string,
): Promise<{ ok: true } | { ok: false; details: string }> {
  try {
    // Checkout main
    await execFileAsync("git", ["checkout", mainBranch], {
      cwd: repoPath,
      timeout: 10000,
    });

    // Squash merge
    await execFileAsync("git", ["merge", "--squash", branchName], {
      cwd: repoPath,
      timeout: 30000,
    });

    // Commit the squash
    await execFileAsync("git", ["commit", "-m", commitMessage], {
      cwd: repoPath,
      timeout: 10000,
    });

    return { ok: true };
  } catch (err: any) {
    // Abort merge if in progress
    try {
      await execFileAsync("git", ["merge", "--abort"], {
        cwd: repoPath,
        timeout: 10000,
      });
    } catch {
      // Not in merge state
    }
    // Restore main to clean state
    try {
      await execFileAsync("git", ["checkout", mainBranch], {
        cwd: repoPath,
        timeout: 10000,
      });
      await execFileAsync("git", ["reset", "--hard", "HEAD"], {
        cwd: repoPath,
        timeout: 10000,
      });
    } catch {
      // Best effort
    }
    return {
      ok: false,
      details: err.stderr || err.message || String(err),
    };
  }
}

export interface MergeConfig {
  /** Model to use for conflict resolution agent. */
  model?: string;
  /** Whether to attempt automated conflict resolution. Defaults to true. */
  resolveConflicts?: boolean;
}

/**
 * Process a merge: rebase, re-verify, squash merge, cleanup.
 *
 * If rebase fails and resolveConflicts is enabled, spawns a
 * conflict-resolution agent to attempt automatic resolution (spec §4.2).
 *
 * Must be called while holding the merge lock.
 */
export async function processMerge(
  repoPath: string,
  worktreePath: string,
  branchName: string,
  taskTitle: string,
  config?: MergeConfig,
): Promise<MergeOutcome> {
  const mainBranch = await getMainBranch(repoPath);
  const resolveConflicts = config?.resolveConflicts ?? true;

  // 1. Rebase on latest main
  // Don't auto-abort if we want to attempt conflict resolution —
  // the resolver agent needs the in-progress rebase state with conflict markers.
  const rebaseResult = await rebaseOnMain(
    repoPath, worktreePath, mainBranch,
    /* abortOnFailure */ !resolveConflicts,
  );
  if (!rebaseResult.ok) {
    if (resolveConflicts) {
      // Spawn conflict-resolution agent (spec §4.2).
      // The agent resolves conflicts in-place and runs `git rebase --continue`.
      const resolution = await spawnConflictResolver({
        cwd: worktreePath,
        model: config?.model,
        taskTitle,
        branchName,
        targetBranch: mainBranch,
        conflictDetails: rebaseResult.details,
      });

      if (!resolution.success) {
        // Agent couldn't resolve — abort the stalled rebase
        await abortRebase(worktreePath);
        return {
          ok: false,
          reason: "rebase_conflict",
          details: `Conflict resolution failed: ${resolution.output?.error_message ?? resolution.raw_result ?? rebaseResult.details}`,
        };
      }
      // Conflict resolver succeeded — continue with verification
    } else {
      return { ok: false, reason: "rebase_conflict", details: rebaseResult.details };
    }
  }

  // 2. Re-run fast verification in the worktree
  const verifyCommands = detectVerificationCommands(worktreePath);
  if (verifyCommands.length > 0) {
    const verification = await runVerification(verifyCommands, worktreePath);
    if (!verification.passed) {
      return {
        ok: false,
        reason: "verification_failed",
        details: formatVerificationFeedback(verification),
      };
    }
  }

  // 3. Squash merge to main
  const commitMessage = `${taskTitle}\n\nMerged by Conductor`;
  const mergeResult = await squashMerge(repoPath, branchName, commitMessage, mainBranch);
  if (!mergeResult.ok) {
    return { ok: false, reason: "merge_failed", details: mergeResult.details };
  }

  // 4. Clean up worktree and branch
  await removeWorktree(repoPath, worktreePath, branchName);

  return { ok: true };
}
