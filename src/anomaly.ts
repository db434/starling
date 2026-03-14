/**
 * Anomaly detection — deterministic threshold checks (spec §7.1).
 *
 * These are hard limits checked automatically after each task iteration.
 * They detect known patterns and return actionable alerts.
 */
import Database from "better-sqlite3";
import type { Task, TaskLog } from "./types.js";

export type AnomalyType =
  | "duration_outlier"
  | "no_commits"
  | "file_edit_loop"
  | "repeated_review_issue"
  | "escalation_rate"
  | "deadlock";

export interface Anomaly {
  type: AnomalyType;
  severity: "warning" | "critical";
  message: string;
  taskId?: string;
}

export interface AnomalyConfig {
  /** Duration multiplier for outlier detection. Default: 3x median. */
  durationMultiplier?: number;
  /** Max consecutive attempts without progress before alerting. Default: 3. */
  maxAttemptsWithoutProgress?: number;
  /** Escalation rate threshold (fraction). Default: 0.5. */
  escalationRateThreshold?: number;
}

const DEFAULT_CONFIG: Required<AnomalyConfig> = {
  durationMultiplier: 3,
  maxAttemptsWithoutProgress: 3,
  escalationRateThreshold: 0.5,
};

/**
 * Detect duration outliers — tasks taking significantly longer than the median.
 *
 * Spec §7.1: "Duration > 2x median for task type → Alert orchestrator."
 */
export function detectDurationOutliers(
  tasks: Task[],
  multiplier: number = 3,
): Anomaly[] {
  const anomalies: Anomaly[] = [];

  // Get durations of completed tasks to establish median
  const durations = tasks
    .filter((t) => t.duration_ms > 0 && (t.status === "done" || t.status === "failed"))
    .map((t) => t.duration_ms)
    .sort((a, b) => a - b);

  if (durations.length < 3) return []; // Not enough data for statistical analysis

  const median = durations[Math.floor(durations.length / 2)];
  const threshold = median * multiplier;

  // Check in-progress tasks for outliers
  const inProgress = tasks.filter((t) => t.status === "in_progress" && t.duration_ms > 0);
  for (const task of inProgress) {
    if (task.duration_ms > threshold) {
      anomalies.push({
        type: "duration_outlier",
        severity: "warning",
        message: `Task "${task.title}" duration (${formatMs(task.duration_ms)}) exceeds ${multiplier}x median (${formatMs(median)})`,
        taskId: task.id,
      });
    }
  }

  return anomalies;
}

/**
 * Detect tasks stuck in retry loops without making progress.
 *
 * Spec §7.1: "Same file edited repeatedly → Suggest worker is in a loop."
 */
export function detectRetryLoops(
  db: Database.Database,
  tasks: Task[],
  maxWithoutProgress: number = 3,
): Anomaly[] {
  const anomalies: Anomaly[] = [];

  for (const task of tasks) {
    if (task.attempt_count < maxWithoutProgress) continue;
    if (task.status === "done") continue;

    // Check if recent attempts all failed with similar errors
    const logs = db
      .prepare(
        `SELECT * FROM task_logs
         WHERE task_id = ? AND stage = 'implement'
         ORDER BY attempt DESC
         LIMIT ?`,
      )
      .all(task.id, maxWithoutProgress) as TaskLog[];

    if (logs.length < maxWithoutProgress) continue;

    const allFailed = logs.every((l) => l.verdict !== "completed");
    if (allFailed) {
      // Check for similar error patterns
      const errors = logs.map((l) => l.feedback ?? "").filter(Boolean);
      const hasSimilarErrors = errors.length >= 2 && errors.every(
        (e) => errors[0] && similarStrings(e, errors[0]),
      );

      if (hasSimilarErrors) {
        anomalies.push({
          type: "file_edit_loop",
          severity: "critical",
          message: `Task "${task.title}" has failed ${maxWithoutProgress} consecutive attempts with similar errors — likely stuck in a loop`,
          taskId: task.id,
        });
      } else {
        anomalies.push({
          type: "no_commits",
          severity: "warning",
          message: `Task "${task.title}" has failed ${task.attempt_count} attempts without success`,
          taskId: task.id,
        });
      }
    }
  }

  return anomalies;
}

/**
 * Detect repeated review findings across tasks.
 *
 * Spec §7.1: "Reviewers finding the same issue repeatedly → systemic issue."
 */
export function detectRepeatedReviewIssues(
  db: Database.Database,
): Anomaly[] {
  const anomalies: Anomaly[] = [];

  // Get all review feedback
  const reviewLogs = db
    .prepare(
      `SELECT task_id, feedback FROM task_logs
       WHERE stage = 'review' AND feedback IS NOT NULL
       ORDER BY created_at DESC
       LIMIT 50`,
    )
    .all() as Pick<TaskLog, "task_id" | "feedback">[];

  if (reviewLogs.length < 3) return [];

  // Count similar feedback across different tasks
  const feedbackClusters = new Map<string, Set<string>>();
  for (const log of reviewLogs) {
    if (!log.feedback) continue;
    // Normalize to first 100 chars for grouping
    const key = log.feedback.slice(0, 100).toLowerCase().trim();

    let matched = false;
    for (const [existingKey, tasks] of feedbackClusters) {
      if (similarStrings(key, existingKey)) {
        tasks.add(log.task_id);
        matched = true;
        break;
      }
    }
    if (!matched) {
      feedbackClusters.set(key, new Set([log.task_id]));
    }
  }

  // Flag clusters that span multiple tasks
  for (const [feedback, tasks] of feedbackClusters) {
    if (tasks.size >= 3) {
      anomalies.push({
        type: "repeated_review_issue",
        severity: "critical",
        message: `Same review issue found in ${tasks.size} different tasks: "${feedback.slice(0, 80)}..."`,
      });
    }
  }

  return anomalies;
}

/**
 * Detect high escalation rate.
 *
 * Spec §7.1: "Escalation count / task count → Auto-adjust thresholds or alert human."
 */
export function detectEscalationRate(
  tasks: Task[],
  threshold: number = 0.5,
): Anomaly[] {
  const completed = tasks.filter(
    (t) => t.status === "done" || t.status === "failed",
  );
  if (completed.length < 5) return []; // Need enough data

  const escalated = completed.filter((t) => t.attempt_count > 1);
  const rate = escalated.length / completed.length;

  if (rate > threshold) {
    return [
      {
        type: "escalation_rate",
        severity: rate > 0.75 ? "critical" : "warning",
        message: `High escalation rate: ${(rate * 100).toFixed(0)}% of tasks needed retries (${escalated.length}/${completed.length})`,
      },
    ];
  }

  return [];
}

/**
 * Run all anomaly checks and return combined results.
 */
export function detectAnomalies(
  db: Database.Database,
  tasks: Task[],
  config?: AnomalyConfig,
): Anomaly[] {
  const cfg = { ...DEFAULT_CONFIG, ...config };

  return [
    ...detectDurationOutliers(tasks, cfg.durationMultiplier),
    ...detectRetryLoops(db, tasks, cfg.maxAttemptsWithoutProgress),
    ...detectRepeatedReviewIssues(db),
    ...detectEscalationRate(tasks, cfg.escalationRateThreshold),
  ];
}

/** Simple string similarity check — same first 50% of chars. */
function similarStrings(a: string, b: string): boolean {
  if (a === b) return true;
  const minLen = Math.min(a.length, b.length);
  if (minLen === 0) return false;
  const compareLen = Math.max(Math.floor(minLen * 0.5), 10);
  return a.slice(0, compareLen) === b.slice(0, compareLen);
}

function formatMs(ms: number): string {
  if (ms < 1000) return `${ms}ms`;
  const seconds = Math.floor(ms / 1000);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  return `${minutes}m${seconds % 60}s`;
}
