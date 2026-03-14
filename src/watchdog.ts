/**
 * Watchdog agent — LLM-based anomaly detection (spec §7.2).
 *
 * "It is impossible to enumerate every possible anomaly. The deterministic
 *  checks above catch known patterns, but novel problems require judgment."
 *
 * A lightweight agent spawned periodically (every N tasks) to review
 * recent activity. It reads task_logs and git history, looks for
 * suspicious patterns, and reports findings.
 *
 * The watchdog is a fresh agent each time (no context rot) but reads
 * from persistent logs.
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
import Database from "better-sqlite3";
import { getAllTasks, getTaskLogs } from "./tasks.js";
import { getTaskProgress } from "./tasks.js";
import type { Task, TaskLog } from "./types.js";

export const WATCHDOG_OUTPUT_SCHEMA = {
  type: "object" as const,
  properties: {
    status: {
      type: "string" as const,
      enum: ["healthy", "concerns", "critical"],
    },
    findings: {
      type: "array" as const,
      items: {
        type: "object" as const,
        properties: {
          severity: {
            type: "string" as const,
            enum: ["info", "warning", "critical"],
          },
          description: { type: "string" as const },
          recommendation: { type: "string" as const },
          affected_tasks: {
            type: "array" as const,
            items: { type: "string" as const },
          },
        },
        required: ["severity", "description", "recommendation"],
        additionalProperties: false,
      },
    },
    summary: {
      type: "string" as const,
      description: "One-paragraph health assessment",
    },
  },
  required: ["status", "findings", "summary"],
  additionalProperties: false,
};

export interface WatchdogFinding {
  severity: "info" | "warning" | "critical";
  description: string;
  recommendation: string;
  affected_tasks?: string[];
}

export interface WatchdogOutput {
  status: "healthy" | "concerns" | "critical";
  findings: WatchdogFinding[];
  summary: string;
}

export interface WatchdogResult {
  success: boolean;
  output: WatchdogOutput | null;
  raw_result: string | null;
  cost_usd: number;
  duration_ms: number;
}

export interface WatchdogConfig {
  /** Working directory. */
  cwd: string;
  /** Model to use. Default: claude-haiku-4-5-20251001 (cheap for monitoring). */
  model?: string;
  /** Max budget. Default: $0.50. */
  maxBudgetUsd?: number;
  /** Max turns. Default: 10. */
  maxTurns?: number;
}

/** Build a summary of recent activity for the watchdog to review. */
export function buildWatchdogContext(db: Database.Database): string {
  const sections: string[] = [];
  const tasks = getAllTasks(db);
  const progress = getTaskProgress(db);

  sections.push("# Orchestrator Health Check");
  sections.push("");
  sections.push(`Total tasks: ${progress.total}`);
  sections.push(`Done: ${progress.done}, Failed: ${progress.failed}, In-progress: ${progress.in_progress}, Pending: ${progress.pending}, Blocked: ${progress.blocked}`);
  sections.push("");

  // Task summary
  sections.push("## Task Status");
  for (const task of tasks) {
    const attempts = task.attempt_count > 0 ? ` (${task.attempt_count} attempts)` : "";
    const cost = task.cost_usd > 0 ? ` $${task.cost_usd.toFixed(2)}` : "";
    const error = task.error_summary ? ` — ${task.error_summary.slice(0, 150)}` : "";
    sections.push(`- [${task.status}] ${task.title}${attempts}${cost}${error}`);
  }
  sections.push("");

  // Recent logs (last 30)
  sections.push("## Recent Task Logs");
  const allLogs: (TaskLog & { task_title: string })[] = [];
  for (const task of tasks) {
    const logs = getTaskLogs(db, task.id);
    for (const log of logs) {
      allLogs.push({ ...log, task_title: task.title });
    }
  }

  // Sort by created_at desc and take last 30
  allLogs.sort((a, b) => (b.created_at > a.created_at ? 1 : -1));
  const recentLogs = allLogs.slice(0, 30);

  for (const log of recentLogs) {
    const cost = log.cost_usd ? ` $${log.cost_usd.toFixed(2)}` : "";
    const dur = log.duration_ms ? ` ${log.duration_ms}ms` : "";
    const feedback = log.feedback ? ` — ${log.feedback.slice(0, 200)}` : "";
    sections.push(`- [${log.stage}] ${log.task_title} attempt ${log.attempt}: ${log.verdict ?? "?"}${cost}${dur}${feedback}`);
  }

  return sections.join("\n");
}

/** Build the prompt for the watchdog agent. */
export function buildWatchdogPrompt(activitySummary: string): string {
  const sections: string[] = [];

  sections.push("# Watchdog Review");
  sections.push("");
  sections.push("You are a watchdog agent reviewing the health of an automated coding orchestrator.");
  sections.push("Review the activity log below and look for ANY suspicious patterns. You do NOT have a predefined checklist — use your judgment to spot anything that looks off.");
  sections.push("");
  sections.push("Things to look for (non-exhaustive):");
  sections.push("- Repeated failures with similar error patterns (workers stuck in loops)");
  sections.push("- Token/cost waste spikes (individual tasks costing far more than others)");
  sections.push("- Review comments being ignored across retries");
  sections.push("- Workers producing suspiciously similar code across different tasks");
  sections.push("- Declining first-attempt pass rates over time");
  sections.push("- Tasks blocked with no clear resolution path");
  sections.push("- Signs of specification ambiguity causing multiple task failures");
  sections.push("- Any other concerning pattern you notice");
  sections.push("");
  sections.push("Be concise. Only report findings that are actionable. If everything looks healthy, say so.");
  sections.push("");
  sections.push("---");
  sections.push("");
  sections.push(activitySummary);

  return sections.join("\n");
}

function buildReadOnlyHook(): HookCallbackMatcher {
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

/**
 * Spawn a watchdog agent to review recent activity.
 *
 * The watchdog is read-only — it cannot modify files.
 * It uses a cheap model (Haiku by default) since it's monitoring, not coding.
 */
export async function spawnWatchdog(
  db: Database.Database,
  config: WatchdogConfig,
): Promise<WatchdogResult> {
  const activitySummary = buildWatchdogContext(db);
  const prompt = buildWatchdogPrompt(activitySummary);
  const model = config.model ?? "claude-haiku-4-5-20251001";
  const maxBudgetUsd = config.maxBudgetUsd ?? 0.5;
  const maxTurns = config.maxTurns ?? 10;

  const hooks: Options["hooks"] = {
    PreToolUse: [buildReadOnlyHook()],
  };

  const options: Options = {
    cwd: config.cwd,
    model,
    maxBudgetUsd,
    maxTurns,
    persistSession: false,
    permissionMode: "acceptEdits",
    allowedTools: ["Read", "Glob", "Grep", "Bash"],
    outputFormat: {
      type: "json_schema",
      schema: WATCHDOG_OUTPUT_SCHEMA,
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

    let output: WatchdogOutput | null = null;
    if (successResult.structured_output) {
      output = successResult.structured_output as WatchdogOutput;
    } else if (successResult.result) {
      try {
        output = JSON.parse(successResult.result) as WatchdogOutput;
      } catch {
        // Not JSON
      }
    }

    return {
      success: true,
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
