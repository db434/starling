/**
 * GitHub integration — create PRs and interact with GitHub via gh CLI.
 */
import { execFile } from "child_process";
import { promisify } from "util";

const execFileAsync = promisify(execFile);

export interface PRInfo {
  url: string;
  number: number;
}

/**
 * Check if gh CLI is available and authenticated.
 */
export async function isGhAvailable(): Promise<boolean> {
  try {
    await execFileAsync("gh", ["auth", "status"], { timeout: 10_000 });
    return true;
  } catch {
    return false;
  }
}

/**
 * Check if the repo has a GitHub remote.
 */
export async function hasGitHubRemote(cwd: string): Promise<boolean> {
  try {
    const { stdout } = await execFileAsync("git", ["remote", "get-url", "origin"], { cwd });
    return stdout.includes("github.com");
  } catch {
    return false;
  }
}

/**
 * Push a branch to the remote.
 */
export async function pushBranch(cwd: string, branchName: string): Promise<void> {
  await execFileAsync("git", ["push", "-u", "origin", branchName], {
    cwd,
    timeout: 60_000,
  });
}

/**
 * Create a pull request for a completed task.
 */
export async function createPR(
  cwd: string,
  opts: {
    title: string;
    body: string;
    baseBranch?: string;
    headBranch: string;
    draft?: boolean;
  },
): Promise<PRInfo> {
  const args = [
    "pr", "create",
    "--title", opts.title,
    "--body", opts.body,
    "--head", opts.headBranch,
  ];

  if (opts.baseBranch) {
    args.push("--base", opts.baseBranch);
  }

  if (opts.draft) {
    args.push("--draft");
  }

  const { stdout } = await execFileAsync("gh", args, {
    cwd,
    timeout: 30_000,
  });

  // gh pr create outputs the PR URL
  const url = stdout.trim();
  const match = url.match(/\/pull\/(\d+)/);

  return {
    url,
    number: match ? parseInt(match[1], 10) : 0,
  };
}

/** A GitHub issue as returned by gh CLI. */
export interface GitHubIssue {
  number: number;
  title: string;
  body: string;
  labels: string[];
  state: string;
  url: string;
}

/**
 * List open issues from a GitHub repo.
 *
 * @param cwd - Repo directory (must have a GitHub remote)
 * @param limit - Max issues to fetch (default: 30)
 * @param labels - Filter by labels (optional)
 */
export async function listIssues(
  cwd: string,
  limit: number = 30,
  labels?: string[],
): Promise<GitHubIssue[]> {
  const args = [
    "issue", "list",
    "--state", "open",
    "--limit", String(limit),
    "--json", "number,title,body,labels,state,url",
  ];

  if (labels && labels.length > 0) {
    for (const label of labels) {
      args.push("--label", label);
    }
  }

  const { stdout } = await execFileAsync("gh", args, {
    cwd,
    timeout: 15_000,
  });

  const raw = JSON.parse(stdout) as Array<{
    number: number;
    title: string;
    body: string;
    labels: Array<{ name: string }>;
    state: string;
    url: string;
  }>;

  return raw.map((issue) => ({
    number: issue.number,
    title: issue.title,
    body: issue.body ?? "",
    labels: issue.labels.map((l) => l.name),
    state: issue.state,
    url: issue.url,
  }));
}

/**
 * Get a single issue by number.
 */
export async function getIssue(cwd: string, number: number): Promise<GitHubIssue> {
  const { stdout } = await execFileAsync("gh", [
    "issue", "view", String(number),
    "--json", "number,title,body,labels,state,url",
  ], {
    cwd,
    timeout: 15_000,
  });

  const issue = JSON.parse(stdout);
  return {
    number: issue.number,
    title: issue.title,
    body: issue.body ?? "",
    labels: (issue.labels ?? []).map((l: any) => l.name),
    state: issue.state,
    url: issue.url,
  };
}

/**
 * Convert GitHub issues to task file entries for the conductor.
 *
 * Maps issue title → task title, issue body → task description.
 * Labels with "priority:" prefix map to task priority.
 */
export function issuesToTaskEntries(
  issues: GitHubIssue[],
): Array<{
  title: string;
  description: string;
  priority: "critical" | "important" | "nice_to_have";
}> {
  return issues.map((issue) => {
    let priority: "critical" | "important" | "nice_to_have" = "important";

    for (const label of issue.labels) {
      const lower = label.toLowerCase();
      if (lower === "priority:critical" || lower === "critical" || lower === "p0") {
        priority = "critical";
      } else if (lower === "priority:nice_to_have" || lower === "nice to have" || lower === "p2") {
        priority = "nice_to_have";
      }
    }

    return {
      title: `#${issue.number}: ${issue.title}`,
      description: issue.body.length > 0
        ? `GitHub Issue: ${issue.url}\n\n${issue.body}`
        : `GitHub Issue: ${issue.url}`,
      priority,
    };
  });
}

/**
 * Build a PR body from a list of completed task summaries.
 */
export function buildPRBody(
  tasks: Array<{ title: string; summary?: string; filesChanged?: string[] }>,
): string {
  const lines: string[] = [];

  lines.push("## Summary");
  lines.push("");

  for (const task of tasks) {
    lines.push(`### ${task.title}`);
    if (task.summary) {
      lines.push(task.summary);
    }
    if (task.filesChanged && task.filesChanged.length > 0) {
      lines.push("");
      lines.push("Files changed:");
      for (const f of task.filesChanged) {
        lines.push(`- \`${f}\``);
      }
    }
    lines.push("");
  }

  lines.push("---");
  lines.push("Generated by [Conductor](https://github.com/anthropics/conductor)");

  return lines.join("\n");
}
