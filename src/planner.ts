/**
 * Task planner — decomposes a high-level goal into concrete tasks.
 *
 * Uses an LLM (Opus by default) to analyze the repo and break a goal
 * into a dependency graph of file-level tasks with acceptance criteria.
 */
import { query } from "@anthropic-ai/claude-agent-sdk";
import type {
  SDKResultMessage,
  SDKResultSuccess,
  HookInput,
  HookJSONOutput,
  HookCallbackMatcher,
  PreToolUseHookSpecificOutput,
  Options,
} from "@anthropic-ai/claude-agent-sdk";

/** Schema for the planner's structured output. */
export const PLAN_OUTPUT_SCHEMA = {
  type: "object" as const,
  properties: {
    tasks: {
      type: "array" as const,
      items: {
        type: "object" as const,
        properties: {
          title: { type: "string" as const },
          description: { type: "string" as const },
          acceptance_criteria: {
            type: "array" as const,
            items: { type: "string" as const },
          },
          priority: {
            type: "string" as const,
            enum: ["critical", "important", "nice_to_have"],
          },
          allowed_paths: {
            type: "array" as const,
            items: { type: "string" as const },
          },
          depends_on: {
            type: "array" as const,
            items: { type: "number" as const },
            description: "Indices of tasks in this array that must complete first",
          },
        },
        required: ["title", "description", "acceptance_criteria", "priority", "allowed_paths", "depends_on"],
        additionalProperties: false,
      },
    },
    reasoning: {
      type: "string" as const,
      description: "Brief explanation of the decomposition strategy",
    },
  },
  required: ["tasks", "reasoning"],
  additionalProperties: false,
};

/** A planned task from the decomposition. */
export interface PlannedTask {
  title: string;
  description: string;
  acceptance_criteria: string[];
  priority: "critical" | "important" | "nice_to_have";
  allowed_paths: string[];
  depends_on: number[];
}

/** Result of task decomposition. */
export interface PlanResult {
  success: boolean;
  tasks: PlannedTask[];
  reasoning: string | null;
  raw_result: string | null;
  cost_usd: number;
  duration_ms: number;
}

/** Configuration for the planner. */
export interface PlannerConfig {
  /** Repo path to analyze. */
  cwd: string;
  /** Model to use. Default: opus. */
  model?: string;
  /** Max budget. */
  maxBudgetUsd?: number;
  /** Max turns. */
  maxTurns?: number;
}

const DEFAULT_PLANNER_CONFIG = {
  model: "claude-opus-4-6",
  maxBudgetUsd: 2.0,
  maxTurns: 30,
};

/** Build the prompt for the planner. */
export function buildPlannerPrompt(goal: string, context?: string): string {
  const sections: string[] = [];

  sections.push("# Task Decomposition");
  sections.push(
    "You are a software architect. Your job is to decompose a high-level goal into concrete, implementable tasks.",
    "Each task should be independently implementable and verifiable.",
  );

  sections.push("## Goal");
  sections.push(goal);

  if (context) {
    sections.push("## Additional Context");
    sections.push(context);
  }

  sections.push("## Instructions");
  sections.push(
    "1. Explore the codebase to understand the current architecture, tech stack, and conventions.",
    "2. Break the goal into tasks. Each task should:",
    "   - Modify 1-5 files (ideally)",
    "   - Have clear, testable acceptance criteria",
    "   - Be independently verifiable (build + tests pass after each task)",
    "   - List specific file paths in `allowed_paths`",
    "3. Order tasks with dependencies. A task should depend on another only if it genuinely needs the other's output.",
    "4. Assign priorities:",
    "   - `critical`: Must be done, blocks other work",
    "   - `important`: Should be done, core functionality",
    "   - `nice_to_have`: Can be skipped if budget/time constrained",
    "5. Be specific in descriptions. Don't say 'implement the feature' — say exactly what code to write, which patterns to follow, and which tests to add.",
    "6. Each acceptance criterion must be verifiable by running `npm test`, `npm run build`, or similar. No subjective criteria.",
  );

  sections.push("## Constraints");
  sections.push(
    "- Tasks that would modify > 10 files should be split further.",
    "- Every task must include writing or updating tests.",
    "- Don't create circular dependencies.",
    "- The first task should never depend on anything (provide a clean starting point).",
    "- If the goal is ambiguous, report fewer tasks covering the clear parts rather than guessing at unclear parts.",
  );

  return sections.join("\n\n");
}

/** Build a hook that auto-approves read-only tools for the planner. */
function buildPlannerApproveHook(): HookCallbackMatcher {
  return {
    matcher: "Read|Glob|Grep|Bash|LS",
    hooks: [
      async (_input: HookInput): Promise<HookJSONOutput> => ({
        hookSpecificOutput: {
          hookEventName: "PreToolUse" as const,
          permissionDecision: "allow" as const,
        } satisfies PreToolUseHookSpecificOutput,
      }),
    ],
  };
}

/**
 * Decompose a high-level goal into concrete tasks.
 *
 * The planner explores the codebase (read-only) and returns a task graph.
 */
export async function decompose(
  goal: string,
  config: PlannerConfig,
  context?: string,
): Promise<PlanResult> {
  const cfg = { ...DEFAULT_PLANNER_CONFIG, ...config };
  const prompt = buildPlannerPrompt(goal, context);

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
      schema: PLAN_OUTPUT_SCHEMA,
    },
    hooks: {
      PreToolUse: [buildPlannerApproveHook()],
    },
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
      tasks: [],
      reasoning: null,
      raw_result: err.message ?? String(err),
      cost_usd: 0,
      duration_ms: 0,
    };
  }

  if (!resultMessage) {
    return {
      success: false,
      tasks: [],
      reasoning: null,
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
        tasks: [],
        reasoning: null,
        raw_result: successResult.result,
        cost_usd: successResult.total_cost_usd,
        duration_ms: successResult.duration_ms,
      };
    }

    let tasks: PlannedTask[] = [];
    let reasoning: string | null = null;

    const output = successResult.structured_output as { tasks: PlannedTask[]; reasoning: string } | null;
    if (output) {
      tasks = output.tasks;
      reasoning = output.reasoning;
    } else if (successResult.result) {
      try {
        const parsed = JSON.parse(successResult.result);
        tasks = parsed.tasks;
        reasoning = parsed.reasoning;
      } catch {
        // Not valid JSON
      }
    }

    return {
      success: tasks.length > 0,
      tasks,
      reasoning,
      raw_result: successResult.result,
      cost_usd: successResult.total_cost_usd,
      duration_ms: successResult.duration_ms,
    };
  }

  return {
    success: false,
    tasks: [],
    reasoning: null,
    raw_result: null,
    cost_usd: 0,
    duration_ms: 0,
  };
}
