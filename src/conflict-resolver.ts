/**
 * Conflict-resolution agent.
 *
 * Spawned when rebase fails during merge. A fresh agent each time
 * (no context rot risk) that resolves git merge conflicts and commits
 * the resolution. Reads CLAUDE.md for project conventions.
 *
 * See spec §4.2: "If rebase conflicts: spawn conflict-resolution agent."
 */
import { query } from "@anthropic-ai/claude-agent-sdk";
import type {
  SDKMessage,
  SDKResultMessage,
  SDKResultSuccess,
  SDKResultError,
  HookInput,
  HookJSONOutput,
  HookCallbackMatcher,
  PreToolUseHookSpecificOutput,
  Options,
} from "@anthropic-ai/claude-agent-sdk";
import fs from "fs";
import path from "path";

export const CONFLICT_OUTPUT_SCHEMA = {
  type: "object" as const,
  properties: {
    status: {
      type: "string" as const,
      enum: ["resolved", "failed"],
    },
    summary: {
      type: "string" as const,
      description: "Description of how conflicts were resolved",
    },
    files_resolved: {
      type: "array" as const,
      items: { type: "string" as const },
      description: "Files where conflicts were resolved",
    },
    error_message: {
      type: ["string", "null"] as const,
      description: "If status is failed, explanation of why",
    },
  },
  required: ["status", "summary", "files_resolved"],
  additionalProperties: false,
};

export interface ConflictOutput {
  status: "resolved" | "failed";
  summary: string;
  files_resolved: string[];
  error_message: string | null;
}

export interface ConflictResult {
  success: boolean;
  output: ConflictOutput | null;
  raw_result: string | null;
  cost_usd: number;
  duration_ms: number;
}

export interface ConflictResolverConfig {
  /** Worktree path where the rebase conflict exists. */
  cwd: string;
  /** Model to use. Defaults to sonnet. */
  model?: string;
  /** Max budget. */
  maxBudgetUsd?: number;
  /** Max turns. */
  maxTurns?: number;
  /** The task title (for context). */
  taskTitle: string;
  /** The branch being rebased. */
  branchName: string;
  /** The target branch (main). */
  targetBranch: string;
  /** Rebase error details from the failed attempt. */
  conflictDetails: string;
}

/** Build the prompt for the conflict resolver agent. */
export function buildConflictPrompt(config: ConflictResolverConfig): string {
  const sections: string[] = [];

  sections.push("# Git Conflict Resolution");
  sections.push(
    `A rebase of branch \`${config.branchName}\` onto \`${config.targetBranch}\` has failed with merge conflicts.`,
  );
  sections.push(`This branch implements: **${config.taskTitle}**`);

  sections.push("## Conflict Details");
  sections.push("```");
  sections.push(config.conflictDetails.slice(0, 2000));
  sections.push("```");

  // Read CLAUDE.md if it exists for project conventions
  const claudeMdPath = path.join(config.cwd, "CLAUDE.md");
  try {
    const conventions = fs.readFileSync(claudeMdPath, "utf8");
    if (conventions.trim()) {
      sections.push("## Project Conventions");
      sections.push(conventions.slice(0, 3000));
    }
  } catch {
    // No CLAUDE.md — that's fine
  }

  sections.push("## Instructions");
  sections.push(
    "1. Run `git status` to see which files have conflicts.",
    "2. Read each conflicting file and understand both sides of the conflict.",
    "3. Resolve each conflict, preserving the intent of BOTH the branch changes and the target branch changes.",
    "4. When in doubt, prefer the branch's implementation (the feature being merged) but ensure it works with the target branch's changes.",
    "5. After resolving all conflicts, stage the resolved files with `git add`.",
    "6. Continue the rebase with `git rebase --continue`.",
    "7. If the conflicts are truly irreconcilable (e.g., both sides fundamentally redesigned the same system in incompatible ways), report status: failed.",
  );

  sections.push("## Rules");
  sections.push(
    "- DO NOT delete code from either side unless it's genuinely duplicated or superseded.",
    "- DO NOT introduce new features — only resolve conflicts.",
    "- DO NOT modify files that don't have conflicts.",
    "- Ensure the code compiles and makes logical sense after resolution.",
  );

  return sections.join("\n\n");
}

function buildAutoApproveHook(tools: string[]): HookCallbackMatcher {
  return {
    matcher: tools.join("|"),
    hooks: [
      async (_input: HookInput): Promise<HookJSONOutput> => {
        return {
          hookSpecificOutput: {
            hookEventName: "PreToolUse" as const,
            permissionDecision: "allow" as const,
          } satisfies PreToolUseHookSpecificOutput,
        };
      },
    ],
  };
}

/**
 * Spawn a conflict-resolution agent to resolve rebase conflicts.
 *
 * The agent is ephemeral — fresh context each time, no persistence.
 * It reads the codebase conventions and resolves conflicts in the worktree.
 */
export async function spawnConflictResolver(
  config: ConflictResolverConfig,
): Promise<ConflictResult> {
  const prompt = buildConflictPrompt(config);
  const model = config.model ?? "claude-sonnet-4-6";
  const maxBudgetUsd = config.maxBudgetUsd ?? 2.0;
  const maxTurns = config.maxTurns ?? 30;

  const allowedTools = ["Read", "Edit", "Write", "Glob", "Grep", "Bash"];

  const hooks: Options["hooks"] = {
    PreToolUse: [buildAutoApproveHook(allowedTools)],
  };

  const options: Options = {
    cwd: config.cwd,
    model,
    maxBudgetUsd,
    maxTurns,
    persistSession: false,
    permissionMode: "acceptEdits",
    allowedTools,
    outputFormat: {
      type: "json_schema",
      schema: CONFLICT_OUTPUT_SCHEMA,
    },
    hooks,
  };

  let resultMessage: SDKResultMessage | null = null;

  try {
    const stream = query({ prompt, options });
    for await (const message of stream) {
      if (message.type === "result") {
        resultMessage = message as SDKResultMessage;
      }
    }
  } catch (err: any) {
    return {
      success: false,
      output: null,
      raw_result: err.message ?? String(err),
      cost_usd: 0,
      duration_ms: 0,
    };
  }

  if (!resultMessage) {
    return {
      success: false,
      output: null,
      raw_result: null,
      cost_usd: 0,
      duration_ms: 0,
    };
  }

  if (resultMessage.subtype === "success") {
    const successResult = resultMessage as SDKResultSuccess;

    if (successResult.is_error) {
      return {
        success: false,
        output: null,
        raw_result: successResult.result,
        cost_usd: successResult.total_cost_usd,
        duration_ms: successResult.duration_ms,
      };
    }

    let output: ConflictOutput | null = null;
    if (successResult.structured_output) {
      output = successResult.structured_output as ConflictOutput;
    } else if (successResult.result) {
      try {
        output = JSON.parse(successResult.result) as ConflictOutput;
      } catch {
        // Not structured JSON
      }
    }

    return {
      success: output?.status === "resolved",
      output,
      raw_result: successResult.result,
      cost_usd: successResult.total_cost_usd,
      duration_ms: successResult.duration_ms,
    };
  }

  const errorResult = resultMessage as SDKResultError;
  return {
    success: false,
    output: null,
    raw_result: null,
    cost_usd: errorResult.total_cost_usd,
    duration_ms: errorResult.duration_ms,
  };
}
