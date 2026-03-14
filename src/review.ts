/**
 * Review subagent — LLM-based diff review.
 *
 * Spawns a read-only Claude session that reviews the worker's diff
 * against the task spec and acceptance criteria, returning a structured
 * verdict (approve/request_changes/reject).
 */
import { query } from "@anthropic-ai/claude-agent-sdk";
import type {
  SDKResultMessage,
  SDKResultSuccess,
  SDKResultError,
  HookInput,
  HookJSONOutput,
  HookCallbackMatcher,
  PreToolUseHookSpecificOutput,
  Options,
} from "@anthropic-ai/claude-agent-sdk";
import type { TaskContext } from "./context-builder.js";

/** Structured output schema for review verdicts. */
export const REVIEW_OUTPUT_SCHEMA = {
  type: "object" as const,
  properties: {
    verdict: {
      type: "string" as const,
      enum: ["approve", "request_changes", "reject"],
      description: "approve: ready to merge. request_changes: fixable issues. reject: fundamental problems.",
    },
    summary: {
      type: "string" as const,
      description: "One-paragraph summary of the review",
    },
    issues: {
      type: "array" as const,
      items: {
        type: "object" as const,
        properties: {
          severity: {
            type: "string" as const,
            enum: ["critical", "major", "minor", "nit"],
          },
          file: { type: "string" as const },
          line: { type: ["number", "null"] as const },
          description: { type: "string" as const },
        },
        required: ["severity", "description"],
        additionalProperties: false,
      },
      description: "Specific issues found in the diff",
    },
    tests_assessment: {
      type: "string" as const,
      enum: ["adequate", "insufficient", "vacuous"],
      description: "Are the worker-written tests meaningful and sufficient?",
    },
    acceptance_criteria_met: {
      type: "boolean" as const,
      description: "Whether the diff satisfies all acceptance criteria",
    },
  },
  required: ["verdict", "summary", "issues", "tests_assessment", "acceptance_criteria_met"],
  additionalProperties: false,
};

/** Parsed review output. */
export interface ReviewOutput {
  verdict: "approve" | "request_changes" | "reject";
  summary: string;
  issues: ReviewIssue[];
  tests_assessment: "adequate" | "insufficient" | "vacuous";
  acceptance_criteria_met: boolean;
}

export interface ReviewIssue {
  severity: "critical" | "major" | "minor" | "nit";
  file?: string;
  line?: number | null;
  description: string;
}

/** Result from the review subagent. */
export interface ReviewResult {
  success: boolean;
  output: ReviewOutput | null;
  raw_result: string | null;
  cost_usd: number;
  duration_ms: number;
  error_subtype: string | null;
}

/** Configuration for the review subagent. */
export interface ReviewConfig {
  /** Working directory (worktree with the changes). */
  cwd: string;
  /** Model to use. Defaults to sonnet (cheaper than worker). */
  model?: string;
  /** Max budget in USD. */
  maxBudgetUsd?: number;
  /** Max turns. */
  maxTurns?: number;
}

const DEFAULT_REVIEW_CONFIG = {
  model: "claude-sonnet-4-6",
  maxBudgetUsd: 1.0,
  maxTurns: 20,
};

/** Build the prompt for the review subagent. */
export function buildReviewPrompt(ctx: TaskContext, diff: string): string {
  const sections: string[] = [];

  sections.push("# Code Review");
  sections.push(
    "You are a critical code reviewer. Your job is to find real problems, not to rubber-stamp.",
    "Be assertive: if something is wrong, say so directly. Do not soften your language or hedge.",
    "Focus on correctness, security, and whether the acceptance criteria are actually met.",
    "Do NOT approve code that merely appears to work — verify it logically.",
  );

  sections.push("## Task");
  sections.push(`**${ctx.task.title}**`);
  if (ctx.task.description) {
    sections.push(ctx.task.description);
  }

  if (ctx.task.acceptance_criteria && ctx.task.acceptance_criteria.length > 0) {
    sections.push("## Acceptance Criteria");
    for (const c of ctx.task.acceptance_criteria) {
      sections.push(`- ${c}`);
    }
  }

  if (ctx.scope.allowed_paths && ctx.scope.allowed_paths.length > 0) {
    sections.push("## Allowed Scope");
    sections.push(`Files should only be modified within: ${ctx.scope.allowed_paths.join(", ")}`);
  }

  sections.push("## Diff to Review");
  sections.push("```diff");
  sections.push(diff);
  sections.push("```");

  sections.push("## Review Checklist");
  sections.push(
    "1. Does the diff address the task spec and all acceptance criteria?",
    "2. Are there any bugs, logic errors, or security issues?",
    "3. Are the tests meaningful (not vacuous)? Do they test real behavior?",
    "4. Are there any out-of-scope modifications?",
    "5. Is the implementation approach reasonable?",
  );

  sections.push("## Instructions");
  sections.push(
    "- Use the Read and Grep tools to examine affected files for context if needed. Don't review the diff in isolation — check how it interacts with existing code.",
    "- Return your verdict as structured JSON.",
    "- Be direct and specific. Don't hedge with phrases like 'might be an issue' — state clearly whether it IS an issue.",
    "- Mark severity accurately: critical = blocks merge, major = should fix, minor = nice to fix, nit = style preference.",
    "- Pay special attention to tests: vacuous tests (that don't test real behavior) should be flagged as major issues.",
    "- If the diff is correct and meets all acceptance criteria with meaningful tests, approve it. Being critical doesn't mean being obstructive.",
  );

  return sections.join("\n\n");
}

/** Build a hook that auto-approves read-only tools for the review subagent. */
function buildReadOnlyApproveHook(): HookCallbackMatcher {
  return {
    matcher: "Read|Glob|Grep|Bash",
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

/** Build a hook that denies write operations for the review subagent. */
function buildDenyWritesHook(): HookCallbackMatcher {
  return {
    matcher: "Edit|Write|NotebookEdit",
    hooks: [
      async (_input: HookInput): Promise<HookJSONOutput> => {
        return {
          hookSpecificOutput: {
            hookEventName: "PreToolUse" as const,
            permissionDecision: "deny" as const,
            permissionDecisionReason: "Review subagent is read-only — write operations are not permitted.",
          } satisfies PreToolUseHookSpecificOutput,
        };
      },
    ],
  };
}

/**
 * Spawn a review subagent to review the worker's diff.
 *
 * The reviewer runs with:
 * - Read-only tools (Read, Glob, Grep, Bash for read commands)
 * - PreToolUse hooks that deny writes
 * - Structured JSON output for verdict parsing
 * - Lower budget/turns than workers (review is cheaper)
 */
export async function spawnReviewer(
  ctx: TaskContext,
  diff: string,
  config: ReviewConfig,
): Promise<ReviewResult> {
  const cfg = { ...DEFAULT_REVIEW_CONFIG, ...config };
  const prompt = buildReviewPrompt(ctx, diff);

  const hooks: Options["hooks"] = {
    PreToolUse: [
      buildDenyWritesHook(),
      buildReadOnlyApproveHook(),
    ],
  };

  const options: Options = {
    cwd: cfg.cwd,
    model: cfg.model,
    maxBudgetUsd: cfg.maxBudgetUsd,
    maxTurns: cfg.maxTurns,
    persistSession: false,
    permissionMode: "acceptEdits",
    allowedTools: ["Read", "Glob", "Grep", "Bash"],
    outputFormat: {
      type: "json_schema",
      schema: REVIEW_OUTPUT_SCHEMA,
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
      error_subtype: "sdk_exception",
    };
  }

  if (!resultMessage) {
    return {
      success: false,
      output: null,
      raw_result: null,
      cost_usd: 0,
      duration_ms: 0,
      error_subtype: "no_result",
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
        error_subtype: "sdk_error",
      };
    }

    let output: ReviewOutput | null = null;

    if (successResult.structured_output) {
      output = successResult.structured_output as ReviewOutput;
    } else if (successResult.result) {
      try {
        output = JSON.parse(successResult.result) as ReviewOutput;
      } catch {
        // Not structured JSON
      }
    }

    return {
      success: true,
      output,
      raw_result: successResult.result,
      cost_usd: successResult.total_cost_usd,
      duration_ms: successResult.duration_ms,
      error_subtype: null,
    };
  }

  const errorResult = resultMessage as SDKResultError;
  return {
    success: false,
    output: null,
    raw_result: null,
    cost_usd: errorResult.total_cost_usd,
    duration_ms: errorResult.duration_ms,
    error_subtype: errorResult.subtype,
  };
}

/** Format review issues into concise feedback for the worker on retry. */
export function formatReviewFeedback(review: ReviewOutput): string {
  const lines: string[] = [];
  lines.push(`Review verdict: ${review.verdict}`);
  lines.push(review.summary);

  if (review.issues.length > 0) {
    lines.push("");
    lines.push("Issues:");
    for (const issue of review.issues) {
      const loc = issue.file ? ` (${issue.file}${issue.line ? `:${issue.line}` : ""})` : "";
      lines.push(`- [${issue.severity}]${loc} ${issue.description}`);
    }
  }

  if (!review.acceptance_criteria_met) {
    lines.push("");
    lines.push("NOTE: Not all acceptance criteria are met.");
  }

  if (review.tests_assessment !== "adequate") {
    lines.push("");
    lines.push(`Tests assessment: ${review.tests_assessment}. Improve test coverage.`);
  }

  return lines.join("\n");
}
