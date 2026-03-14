/**
 * Git worktree management for worker isolation.
 * Extracted and adapted from aviary's worktree.ts.
 */
import { execFile } from "child_process";
import { promisify } from "util";
import path from "path";
import fs from "fs";

const execFileAsync = promisify(execFile);

export interface WorktreeInfo {
  path: string;
  branch: string;
}

const WORKTREE_DIR = ".conductor-worktrees";

/** Create a git worktree for a task. */
export async function createWorktree(
  repoPath: string,
  taskId: string,
  branchName: string,
): Promise<WorktreeInfo> {
  const worktreeDir = path.join(repoPath, WORKTREE_DIR);
  fs.mkdirSync(worktreeDir, { recursive: true });

  // Use a short hash of the taskId as directory name to avoid path length issues
  const dirName = taskId.slice(0, 8);
  const worktreePath = path.join(worktreeDir, dirName);

  // Clean up stale worktree at this path if it exists
  if (fs.existsSync(worktreePath)) {
    try {
      await execFileAsync(
        "git",
        ["worktree", "remove", "--force", worktreePath],
        { cwd: repoPath, timeout: 15000 },
      );
    } catch {
      fs.rmSync(worktreePath, { recursive: true, force: true });
    }
  }

  await execFileAsync("git", ["worktree", "prune"], {
    cwd: repoPath,
    timeout: 10000,
  });

  // Check if branch already exists (e.g. from a previous failed attempt)
  let branchExists = false;
  try {
    await execFileAsync("git", ["rev-parse", "--verify", branchName], {
      cwd: repoPath,
      timeout: 5000,
    });
    branchExists = true;
  } catch {
    // Branch doesn't exist
  }

  if (branchExists) {
    await execFileAsync(
      "git",
      ["worktree", "add", worktreePath, branchName],
      { cwd: repoPath, timeout: 30000 },
    );
  } else {
    await execFileAsync(
      "git",
      ["worktree", "add", worktreePath, "-b", branchName],
      { cwd: repoPath, timeout: 30000 },
    );
  }

  if (!fs.existsSync(worktreePath)) {
    throw new Error(
      `Worktree creation failed: path does not exist: ${worktreePath}`,
    );
  }

  return { path: worktreePath, branch: branchName };
}

/** Remove a git worktree and optionally its branch. */
export async function removeWorktree(
  repoPath: string,
  worktreePath: string,
  deleteBranch?: string,
): Promise<void> {
  try {
    await execFileAsync(
      "git",
      ["worktree", "remove", "--force", worktreePath],
      { cwd: repoPath, timeout: 15000 },
    );
  } catch {
    // If git worktree remove fails, force-remove the directory
    if (fs.existsSync(worktreePath)) {
      fs.rmSync(worktreePath, { recursive: true, force: true });
    }
  }

  if (deleteBranch) {
    try {
      await execFileAsync("git", ["branch", "-D", deleteBranch], {
        cwd: repoPath,
        timeout: 10000,
      });
    } catch {
      // Branch may not exist or may be checked out elsewhere
    }
  }
}

/** List all git worktrees for this repo. */
export async function listWorktrees(
  repoPath: string,
): Promise<WorktreeInfo[]> {
  const { stdout } = await execFileAsync(
    "git",
    ["worktree", "list", "--porcelain"],
    { cwd: repoPath, timeout: 10000 },
  );

  const worktrees: WorktreeInfo[] = [];
  let currentPath = "";
  let currentBranch = "";

  for (const line of stdout.split("\n")) {
    if (line.startsWith("worktree ")) {
      currentPath = line.slice("worktree ".length);
    } else if (line.startsWith("branch ")) {
      currentBranch = line.slice("branch refs/heads/".length);
    } else if (line === "") {
      if (currentPath && currentBranch) {
        worktrees.push({ path: currentPath, branch: currentBranch });
      }
      currentPath = "";
      currentBranch = "";
    }
  }

  return worktrees;
}

/**
 * Clean up orphaned worktrees that aren't tracked by active tasks.
 * Returns the list of cleaned up paths.
 */
export async function cleanupOrphanedWorktrees(
  repoPath: string,
  activeWorktreePaths: Set<string>,
): Promise<string[]> {
  const worktreeDir = path.join(repoPath, WORKTREE_DIR);
  if (!fs.existsSync(worktreeDir)) return [];

  const cleaned: string[] = [];
  const entries = fs.readdirSync(worktreeDir);

  for (const entry of entries) {
    const wtPath = path.join(worktreeDir, entry);
    if (!activeWorktreePaths.has(wtPath)) {
      try {
        await removeWorktree(repoPath, wtPath);
        cleaned.push(wtPath);
      } catch {
        // Non-fatal
      }
    }
  }

  // Prune any remaining stale worktree references
  try {
    await execFileAsync("git", ["worktree", "prune"], {
      cwd: repoPath,
      timeout: 10000,
    });
  } catch {
    // Non-fatal
  }

  return cleaned;
}

/** Generate a branch name for a task. */
export function taskBranchName(taskId: string, taskTitle: string): string {
  const slug = taskTitle
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 40);
  return `conductor/${slug}-${taskId.slice(0, 8)}`;
}
