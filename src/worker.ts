import { query } from "@anthropic-ai/claude-agent-sdk";
import type {
  SDKMessage,
  SDKResultMessage,
  SDKResultSuccess,
  SDKResultError,
  HookInput,
  HookJSONOutput,
  PreToolUseHookSpecificOutput,
  HookCallbackMatcher,
  Options,
} from "@anthropic-ai/claude-agent-sdk";
import path from "path";
import type { TaskContext } from "./context-builder.js";

/** Structured output schema for worker results. */
export const WORKER_OUTPUT_SCHEMA = {
  type: "object" as const,
  properties: {
    status: {
      type: "string" as const,
      enum: ["completed", "blocked", "failed"],
    },
    summary: {
      type: "string" as const,
      description: "Brief description of what was done",
    },
    files_changed: {
      type: "array" as const,
      items: { type: "string" as const },
      description: "List of files modified",
    },
    tests_added: {
      type: "array" as const,
      items: { type: "string" as const },
      description: "List of test files added or modified",
    },
    blocked_reason: {
      type: ["string", "null"] as const,
      description: "If status is blocked, explain why",
    },
    error_message: {
      type: ["string", "null"] as const,
      description: "If status is failed, the error details",
    },
  },
  required: ["status", "summary", "files_changed", "tests_added"],
  additionalProperties: false,
};

/** Parsed worker output. */
export interface WorkerOutput {
  status: "completed" | "blocked" | "failed";
  summary: string;
  files_changed: string[];
  tests_added: string[];
  blocked_reason: string | null;
  error_message: string | null;
}

/** Result from spawning a worker. */
export interface WorkerResult {
  /** Whether the worker completed successfully with structured output. */
  success: boolean;
  /** Parsed structured output, if available. */
  output: WorkerOutput | null;
  /** Raw result text from the worker. */
  raw_result: string | null;
  /** Total cost in USD for this worker run. */
  cost_usd: number;
  /** Duration in milliseconds. */
  duration_ms: number;
  /** Total input tokens consumed. */
  input_tokens: number;
  /** Total output tokens consumed. */
  output_tokens: number;
  /** Session ID for potential resume. */
  session_id: string | null;
  /** Error subtype if the worker failed. */
  error_subtype: string | null;
}

/** Configuration for spawning a worker. */
export interface WorkerConfig {
  /** Working directory (repo root or worktree). */
  cwd: string;
  /** Model to use. Defaults to sonnet. */
  model?: string;
  /** Maximum budget in USD. */
  maxBudgetUsd?: number;
  /** Maximum number of turns. */
  maxTurns?: number;
  /** Whether to enforce scope via PreToolUse hooks. */
  enforceScope?: boolean;
  /** Don't persist session to disk. */
  ephemeral?: boolean;
  /** Called for each SDK message (for progress logging). */
  onMessage?: (message: SDKMessage) => void;
}

const DEFAULT_WORKER_CONFIG: Required<Omit<WorkerConfig, "cwd" | "onMessage">> = {
  model: "claude-sonnet-4-6",
  maxBudgetUsd: 5.0,
  maxTurns: 100,
  enforceScope: true,
  ephemeral: true,
};

/** Build the prompt sent to the worker from task context. */
export function buildWorkerPrompt(ctx: TaskContext): string {
  const sections: string[] = [];

  // Task details
  sections.push(`# Task: ${ctx.task.title}`);
  if (ctx.task.description) {
    sections.push(ctx.task.description);
  }

  // Acceptance criteria
  if (ctx.task.acceptance_criteria && ctx.task.acceptance_criteria.length > 0) {
    sections.push("## Acceptance Criteria");
    for (const criterion of ctx.task.acceptance_criteria) {
      sections.push(`- ${criterion}`);
    }
  }

  // Scope
  if (ctx.scope.allowed_paths && ctx.scope.allowed_paths.length > 0) {
    sections.push("## Scope");
    sections.push(
      `You may only modify files within: ${ctx.scope.allowed_paths.join(", ")}`,
    );
  }
  if (ctx.scope.relevant_files.length > 0) {
    sections.push("## Relevant Files");
    for (const f of ctx.scope.relevant_files) {
      sections.push(`- ${f}`);
    }
  }
  if (ctx.scope.relevant_test_files.length > 0) {
    sections.push("## Relevant Test Files");
    for (const f of ctx.scope.relevant_test_files) {
      sections.push(`- ${f}`);
    }
  }

  // Constraints
  sections.push("## Constraints");
  for (const constraint of ctx.constraints.must_not) {
    sections.push(`- DO NOT: ${constraint}`);
  }

  // Verification
  if (ctx.constraints.verification_commands.length > 0) {
    sections.push("## Verification");
    sections.push(
      "Run these commands to verify your work before finishing:",
    );
    for (const cmd of ctx.constraints.verification_commands) {
      sections.push(`- ${cmd.name}: \`${cmd.command} ${cmd.args.join(" ")}\``);
    }
  }

  // Repo map — high-level file tree for architectural context
  if (ctx.context.repo_map) {
    sections.push("## Repository Structure");
    sections.push("```");
    sections.push(ctx.context.repo_map);
    sections.push("```");
  }

  // Prior feedback
  if (ctx.context.prior_feedback) {
    sections.push("## Feedback from Previous Attempt");
    sections.push(ctx.context.prior_feedback);
  }

  // Instructions
  sections.push("## Instructions");
  sections.push(
    "1. Read and understand the relevant files.",
    "2. Implement the changes to satisfy the acceptance criteria.",
    "3. Write meaningful tests — not just happy-path. Test edge cases, error conditions, and boundary values.",
    "4. Run the verification commands to ensure everything passes.",
    "5. If the task is infeasible or the spec is unclear, report status: blocked with a clear reason. Do NOT guess at ambiguous requirements — push back.",
    "6. Commit your changes with a descriptive message.",
  );

  // Assertiveness
  sections.push("## Approach");
  sections.push(
    "Be thorough and assertive:",
    "- If the spec is ambiguous or contradictory, report blocked rather than guessing.",
    "- If prior feedback from a reviewer seems wrong, explain why in your summary. You may disagree with review comments if you have good technical reasons.",
    "- Write tests that actually verify behavior, not tests that just confirm the code runs. Vacuous tests (e.g., `expect(fn()).toBeDefined()`) are worse than no tests.",
    "- Prefer simple, correct implementations over clever ones.",
  );

  return sections.join("\n\n");
}

/**
 * Create a PreToolUse hook that auto-approves all tools the worker is
 * allowed to use. Without this, non-interactive SDK sessions hang
 * waiting for permission prompts (especially for Bash).
 */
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
 * Create a PreToolUse hook that enforces scope — denies Edit/Write
 * calls targeting files outside allowed_paths. This runs before the
 * auto-approve hook so denials take precedence.
 */
function buildScopeEnforcementHook(
  allowedPaths: string[] | null,
): HookCallbackMatcher | null {
  if (!allowedPaths || allowedPaths.length === 0) return null;

  return {
    matcher: "Edit|Write",
    hooks: [
      async (input: HookInput): Promise<HookJSONOutput> => {
        const toolInput = (input as any).tool_input as Record<string, unknown>;
        const filePath = (toolInput.file_path ?? toolInput.path ?? "") as string;

        // Normalize and check if the file path falls within any allowed path
        const normalizedFile = path.normalize(filePath);
        const isAllowed = allowedPaths.some((allowed) => {
          const normalizedAllowed = path.normalize(allowed);
          if (normalizedFile === normalizedAllowed) return true;
          const relative = path.relative(normalizedAllowed, normalizedFile);
          // If relative path doesn't start with '..', the file is within the allowed dir
          return relative.length > 0 && !relative.startsWith("..");
        });

        if (!isAllowed) {
          return {
            hookSpecificOutput: {
              hookEventName: "PreToolUse" as const,
              permissionDecision: "deny" as const,
              permissionDecisionReason: `File ${filePath} is outside the allowed scope: ${allowedPaths.join(", ")}`,
            } satisfies PreToolUseHookSpecificOutput,
          };
        }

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
 * Spawn a worker to execute a task.
 *
 * The worker is a Claude Code session configured with:
 * - Structured JSON output for machine-readable results
 * - Scope enforcement via PreToolUse hooks
 * - Cost/turn limits
 * - Ephemeral sessions (no persistence)
 */
export async function spawnWorker(
  ctx: TaskContext,
  config: WorkerConfig,
): Promise<WorkerResult> {
  const cfg = { ...DEFAULT_WORKER_CONFIG, ...config };
  const prompt = buildWorkerPrompt(ctx);

  // Build hooks: scope enforcement (deny) runs before auto-approve (allow)
  const allowedTools = ["Read", "Edit", "Write", "Glob", "Grep", "Bash"];
  const preToolUseHooks: HookCallbackMatcher[] = [];

  if (cfg.enforceScope) {
    const scopeHook = buildScopeEnforcementHook(ctx.scope.allowed_paths);
    if (scopeHook) {
      preToolUseHooks.push(scopeHook);
    }
  }

  // Auto-approve all allowed tools so the non-interactive SDK session
  // doesn't hang waiting for permission prompts.
  preToolUseHooks.push(buildAutoApproveHook(allowedTools));

  const hooks: Options["hooks"] = {
    PreToolUse: preToolUseHooks,
  };

  const options: Options = {
    cwd: cfg.cwd,
    model: cfg.model,
    maxBudgetUsd: cfg.maxBudgetUsd,
    maxTurns: cfg.maxTurns,
    persistSession: !cfg.ephemeral,
    permissionMode: "acceptEdits",
    allowedTools,
    outputFormat: {
      type: "json_schema",
      schema: WORKER_OUTPUT_SCHEMA,
    },
    hooks,
  };

  let resultMessage: SDKResultMessage | null = null;

  // Consume the async generator to get the result.
  // The SDK may throw if the worker process exits with an error
  // (e.g., rate limits, crashes). We catch and return a structured failure.
  try {
    const stream = query({ prompt, options });
    for await (const message of stream) {
      cfg.onMessage?.(message);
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
      input_tokens: 0,
      output_tokens: 0,
      session_id: null,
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
      input_tokens: 0,
      output_tokens: 0,
      session_id: null,
      error_subtype: "no_result",
    };
  }

  if (resultMessage.subtype === "success") {
    const successResult = resultMessage as SDKResultSuccess;

    // SDK returns is_error=true for rate limits and other non-exception errors
    if (successResult.is_error) {
      return {
        success: false,
        output: null,
        raw_result: successResult.result,
        cost_usd: successResult.total_cost_usd,
        duration_ms: successResult.duration_ms,
        input_tokens: successResult.usage.input_tokens,
        output_tokens: successResult.usage.output_tokens,
        session_id: successResult.session_id,
        error_subtype: "sdk_error",
      };
    }

    let output: WorkerOutput | null = null;

    if (successResult.structured_output) {
      output = successResult.structured_output as WorkerOutput;
    } else if (successResult.result) {
      // Try to parse JSON from the result text
      try {
        output = JSON.parse(successResult.result) as WorkerOutput;
      } catch {
        // Worker returned text, not structured JSON
      }
    }

    return {
      success: true,
      output,
      raw_result: successResult.result,
      cost_usd: successResult.total_cost_usd,
      duration_ms: successResult.duration_ms,
      input_tokens: successResult.usage.input_tokens,
      output_tokens: successResult.usage.output_tokens,
      session_id: successResult.session_id,
      error_subtype: null,
    };
  }

  // Error result
  const errorResult = resultMessage as SDKResultError;
  return {
    success: false,
    output: null,
    raw_result: null,
    cost_usd: errorResult.total_cost_usd,
    duration_ms: errorResult.duration_ms,
    input_tokens: errorResult.usage.input_tokens,
    output_tokens: errorResult.usage.output_tokens,
    session_id: errorResult.session_id,
    error_subtype: errorResult.subtype,
  };
}
