/**
 * Self-improvement agent — spec §10, Phase 3c.
 *
 * Observes task_logs for patterns, generates hypotheses for improvement,
 * and integrates with the experiment framework to test them.
 *
 * The agent follows the scientific method:
 * 1. OBSERVE: Analyze logs for patterns (high failure rate, token waste, slow tasks)
 * 2. HYPOTHESIZE: Propose a specific, testable change
 * 3. PREDICT: Document expected outcome with measurable metric
 * 4. EXPERIMENT: (Handled by experiment framework)
 * 5. MEASURE: (Handled by experiment framework)
 * 6. DECIDE: (Handled by experiment framework)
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
import { computeBaseline, shouldAbortSelfImprovement, listExperiments } from "./experiments.js";
import type { Task, TaskLog } from "./types.js";
import type { BaselineMetrics, MetricKey } from "./experiments.js";

// ─── Output Schema ──────────────────────────────────────────────────────────

export const OBSERVATION_OUTPUT_SCHEMA = {
  type: "object" as const,
  properties: {
    observations: {
      type: "array" as const,
      items: {
        type: "object" as const,
        properties: {
          pattern: {
            type: "string" as const,
            description: "The pattern or anomaly observed",
          },
          evidence: {
            type: "string" as const,
            description: "Specific data points supporting this observation",
          },
          severity: {
            type: "string" as const,
            enum: ["low", "medium", "high"],
          },
          affected_metric: {
            type: "string" as const,
            enum: [
              "completion_rate", "tokens_per_task", "cost_per_task",
              "duration_per_task", "retry_rate", "review_pass_rate",
              "escalation_rate", "avg_attempts",
            ],
            description: "Which metric this observation primarily affects",
          },
        },
        required: ["pattern", "evidence", "severity", "affected_metric"],
        additionalProperties: false,
      },
    },
    hypotheses: {
      type: "array" as const,
      items: {
        type: "object" as const,
        properties: {
          observation_index: {
            type: "number" as const,
            description: "Index into the observations array this hypothesis addresses",
          },
          hypothesis: {
            type: "string" as const,
            description: "Specific, testable hypothesis (e.g., 'Adding X to context will reduce Y by Z%')",
          },
          change_description: {
            type: "string" as const,
            description: "What specifically needs to change (prompt, config, model routing, etc.)",
          },
          prediction: {
            type: "string" as const,
            description: "Measurable prediction (e.g., 'cost_per_task decreases by 20%')",
          },
          primary_metric: {
            type: "string" as const,
            enum: [
              "completion_rate", "tokens_per_task", "cost_per_task",
              "duration_per_task", "retry_rate", "review_pass_rate",
              "escalation_rate", "avg_attempts",
            ],
          },
          confidence: {
            type: "string" as const,
            enum: ["low", "medium", "high"],
            description: "Confidence that this change will improve the metric",
          },
          risk: {
            type: "string" as const,
            enum: ["low", "medium", "high"],
            description: "Risk of regression in other metrics",
          },
        },
        required: [
          "observation_index", "hypothesis", "change_description",
          "prediction", "primary_metric", "confidence", "risk",
        ],
        additionalProperties: false,
      },
    },
    summary: {
      type: "string" as const,
      description: "Brief summary of the analysis",
    },
  },
  required: ["observations", "hypotheses", "summary"],
  additionalProperties: false,
};

export interface Observation {
  pattern: string;
  evidence: string;
  severity: "low" | "medium" | "high";
  affected_metric: MetricKey;
}

export interface Hypothesis {
  observation_index: number;
  hypothesis: string;
  change_description: string;
  prediction: string;
  primary_metric: MetricKey;
  confidence: "low" | "medium" | "high";
  risk: "low" | "medium" | "high";
}

export interface ObservationOutput {
  observations: Observation[];
  hypotheses: Hypothesis[];
  summary: string;
}

export interface ObservationResult {
  success: boolean;
  output: ObservationOutput | null;
  raw_result: string | null;
  cost_usd: number;
  duration_ms: number;
}

export interface ObserverConfig {
  cwd: string;
  model?: string;
  maxBudgetUsd?: number;
  maxTurns?: number;
}

// ─── Context Building ───────────────────────────────────────────────────────

/**
 * Build context for the observation agent from task history and metrics.
 */
export function buildObservationContext(
  db: Database.Database,
): string {
  const tasks = getAllTasks(db);
  const baseline = computeBaseline(db);
  const recentExperiments = listExperiments(db, 10);

  const sections: string[] = [];

  // Baseline metrics
  sections.push("# Current Baseline Metrics");
  sections.push(`- Completion rate: ${(baseline.completion_rate * 100).toFixed(0)}%`);
  sections.push(`- Avg cost per task: $${baseline.cost_per_task.toFixed(2)}`);
  sections.push(`- Avg duration per task: ${Math.round(baseline.duration_per_task / 1000)}s`);
  sections.push(`- Avg tokens per task: ${Math.round(baseline.tokens_per_task)}`);
  sections.push(`- Retry rate: ${(baseline.retry_rate * 100).toFixed(0)}%`);
  sections.push(`- Review pass rate: ${(baseline.review_pass_rate * 100).toFixed(0)}%`);
  sections.push(`- Escalation rate: ${(baseline.escalation_rate * 100).toFixed(0)}%`);
  sections.push(`- Avg attempts per task: ${baseline.avg_attempts.toFixed(1)}`);
  sections.push(`- Sample size: ${baseline.sample_size} tasks`);

  // Task summary by status
  const statusCounts: Record<string, number> = {};
  for (const t of tasks) {
    statusCounts[t.status] = (statusCounts[t.status] ?? 0) + 1;
  }
  sections.push("");
  sections.push("# Task Status Distribution");
  for (const [status, count] of Object.entries(statusCounts)) {
    sections.push(`- ${status}: ${count}`);
  }

  // Failed/retried task details
  const problemTasks = tasks.filter(
    (t) => t.status === "failed" || t.attempt_count > 1,
  );
  if (problemTasks.length > 0) {
    sections.push("");
    sections.push("# Problem Tasks (failed or retried)");
    for (const t of problemTasks.slice(0, 20)) {
      const logs = getTaskLogs(db, t.id);
      const failLogs = logs.filter((l) => l.verdict === "fail" || l.verdict === "failed" || l.verdict === "reject");
      sections.push(`\n## ${t.title} [${t.id.slice(0, 8)}]`);
      sections.push(`  Status: ${t.status}, Attempts: ${t.attempt_count}/${t.max_attempts}`);
      sections.push(`  Cost: $${t.cost_usd.toFixed(2)}, Duration: ${Math.round(t.duration_ms / 1000)}s`);
      if (t.error_summary) {
        sections.push(`  Error: ${t.error_summary.slice(0, 300)}`);
      }
      for (const log of failLogs.slice(-3)) {
        sections.push(`  [${log.stage}] attempt ${log.attempt}: ${log.verdict}`);
        if (log.feedback) {
          sections.push(`    ${log.feedback.slice(0, 200)}`);
        }
      }
    }
  }

  // High-cost tasks
  const costSorted = [...tasks].filter((t) => t.cost_usd > 0).sort((a, b) => b.cost_usd - a.cost_usd);
  if (costSorted.length > 0) {
    sections.push("");
    sections.push("# Highest Cost Tasks (top 5)");
    for (const t of costSorted.slice(0, 5)) {
      sections.push(`- ${t.title}: $${t.cost_usd.toFixed(2)} (${t.attempt_count} attempts, ${Math.round(t.duration_ms / 1000)}s)`);
    }
  }

  // Recent experiments
  if (recentExperiments.length > 0) {
    sections.push("");
    sections.push("# Recent Experiments");
    for (const exp of recentExperiments) {
      sections.push(`- [${exp.outcome}] ${exp.hypothesis.slice(0, 100)}`);
      if (exp.change_description) {
        sections.push(`  Change: ${exp.change_description.slice(0, 100)}`);
      }
    }
  }

  return sections.join("\n");
}

/**
 * Build the prompt for the observation agent.
 */
export function buildObservationPrompt(context: string): string {
  return `You are a self-improvement agent for a code orchestration system called Conductor.

Your job is to analyze task execution logs and metrics to identify patterns that indicate opportunities for improvement, then propose specific, testable hypotheses.

## Analysis Context

${context}

## Instructions

1. **OBSERVE**: Look for patterns in the data:
   - Tasks with high failure/retry rates — what do they have in common?
   - Tasks that are disproportionately expensive or slow
   - Common error patterns in failure feedback
   - Review rejection patterns
   - Token waste (high token counts with low output)

2. **HYPOTHESIZE**: For each significant observation, propose a specific change:
   - Prompt modifications (adding context, changing instructions)
   - Configuration changes (model routing, budget limits, turn limits)
   - Process changes (verification order, review criteria)

3. **PREDICT**: For each hypothesis, specify:
   - Which metric it will primarily improve
   - By how much (percentage)
   - Your confidence level
   - Risk of regression in other metrics

## Rules

- Be specific. "Improve prompts" is not a hypothesis. "Adding the test file list to the worker prompt will reduce retry rate from 40% to 20% by preventing workers from creating duplicate test files" is.
- Only propose changes that are testable with the existing experiment framework.
- Prioritize high-confidence, low-risk improvements.
- Do NOT propose changes to the experiment framework itself (spec §10.4).
- If the data shows no clear improvement opportunities, say so honestly.
- Limit to 3-5 observations and 1-3 hypotheses (quality over quantity).`;
}

// ─── Agent Spawning ─────────────────────────────────────────────────────────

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

function buildDenyWriteHook(): HookCallbackMatcher {
  return {
    matcher: "Edit|Write|NotebookEdit",
    hooks: [
      async (_input: HookInput): Promise<HookJSONOutput> => {
        return {
          hookSpecificOutput: {
            hookEventName: "PreToolUse" as const,
            permissionDecision: "deny" as const,
            permissionDecisionReason: "Self-improvement agent is read-only",
          } satisfies PreToolUseHookSpecificOutput,
        };
      },
    ],
  };
}

/**
 * Spawn the observation agent to analyze task logs and propose improvements.
 *
 * Returns observations and hypotheses that can be fed into the experiment framework.
 */
export async function spawnObserver(
  db: Database.Database,
  config: ObserverConfig,
): Promise<ObservationResult> {
  // Check abort condition before spawning
  if (shouldAbortSelfImprovement(db)) {
    return {
      success: false,
      output: null,
      raw_result: "Self-improvement aborted: 5 consecutive failed experiments",
      cost_usd: 0,
      duration_ms: 0,
    };
  }

  const context = buildObservationContext(db);
  const prompt = buildObservationPrompt(context);

  const options: Options = {
    cwd: config.cwd,
    model: config.model ?? "claude-sonnet-4-6",
    maxBudgetUsd: config.maxBudgetUsd ?? 1.0,
    maxTurns: config.maxTurns ?? 10,
    persistSession: false,
    permissionMode: "acceptEdits",
    allowedTools: ["Read", "Glob", "Grep", "Bash"],
    outputFormat: {
      type: "json_schema",
      schema: OBSERVATION_OUTPUT_SCHEMA,
    },
    hooks: {
      PreToolUse: [buildDenyWriteHook(), buildReadOnlyHook()],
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

    let output: ObservationOutput | null = null;
    if (successResult.structured_output) {
      output = successResult.structured_output as ObservationOutput;
    } else if (successResult.result) {
      try {
        output = JSON.parse(successResult.result) as ObservationOutput;
      } catch {
        // Non-JSON response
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
