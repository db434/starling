/**
 * Metrics collection and querying — spec §Phase 3a.
 *
 * Computes aggregate statistics from task_logs and tasks tables.
 * All queries are read-only and work on the existing schema.
 */
import Database from "better-sqlite3";

/** Summary metrics for an orchestrator run or set of tasks. */
export interface RunMetrics {
  /** Fraction of tasks that reached 'done'. */
  completion_rate: number;
  /** Total tokens consumed (input + output) across all tasks. */
  total_tokens: number;
  /** Total cost in USD. */
  total_cost_usd: number;
  /** Total wall-clock time across all workers (ms). */
  total_duration_ms: number;
  /** Average cost per task. */
  avg_cost_per_task: number;
  /** Average duration per task (ms). */
  avg_duration_per_task: number;
  /** Fraction of tasks that needed more than 1 attempt. */
  retry_rate: number;
  /** Average attempts per task (including successful first-tries). */
  avg_attempts: number;
  /** Fraction of reviews that passed on first attempt. */
  review_pass_rate: number;
  /** Number of tasks by final status. */
  status_counts: Record<string, number>;
  /** Total tasks. */
  total_tasks: number;
}

/** Per-task detailed metrics. */
export interface TaskMetrics {
  task_id: string;
  title: string;
  status: string;
  priority: string;
  attempts: number;
  cost_usd: number;
  duration_ms: number;
  tokens_used: number;
  /** Number of review rounds for this task. */
  review_rounds: number;
  /** Final review verdict (if any). */
  final_review_verdict: string | null;
  /** Whether the task was escalated (model upgraded on retry). */
  escalated: boolean;
}

/** Compute aggregate metrics for all tasks (or a subset by parent). */
export function computeRunMetrics(
  db: Database.Database,
  parentId?: string,
): RunMetrics {
  const whereClause = parentId ? "WHERE t.parent_id = ?" : "";
  const params = parentId ? [parentId] : [];

  // Status counts
  const statusRows = db
    .prepare(
      `SELECT status, COUNT(*) as count FROM tasks ${parentId ? "WHERE parent_id = ?" : ""} GROUP BY status`,
    )
    .all(...params) as { status: string; count: number }[];

  const statusCounts: Record<string, number> = {};
  let totalTasks = 0;
  let doneTasks = 0;

  for (const row of statusRows) {
    statusCounts[row.status] = row.count;
    totalTasks += row.count;
    if (row.status === "done") doneTasks = row.count;
  }

  // Aggregate numbers
  const agg = db
    .prepare(
      `SELECT
        COALESCE(SUM(t.tokens_used), 0) as total_tokens,
        COALESCE(SUM(t.cost_usd), 0) as total_cost,
        COALESCE(SUM(t.duration_ms), 0) as total_duration,
        COALESCE(AVG(t.cost_usd), 0) as avg_cost,
        COALESCE(AVG(t.duration_ms), 0) as avg_duration,
        COALESCE(AVG(t.attempt_count), 0) as avg_attempts,
        SUM(CASE WHEN t.attempt_count > 1 THEN 1 ELSE 0 END) as retried_tasks
      FROM tasks t ${whereClause}`,
    )
    .get(...params) as any;

  // Review pass rate: fraction of review logs with verdict = 'approve'
  const reviewStats = db
    .prepare(
      `SELECT
        COUNT(*) as total_reviews,
        SUM(CASE WHEN l.verdict = 'approve' THEN 1 ELSE 0 END) as approvals
      FROM task_logs l
      ${parentId ? "JOIN tasks t ON t.id = l.task_id WHERE l.stage = 'review' AND t.parent_id = ?" : "WHERE l.stage = 'review'"}`,
    )
    .get(...(parentId ? [parentId] : [])) as any;

  const totalReviews = reviewStats.total_reviews ?? 0;
  const reviewPassRate = totalReviews > 0 ? (reviewStats.approvals ?? 0) / totalReviews : 1.0;

  return {
    completion_rate: totalTasks > 0 ? doneTasks / totalTasks : 0,
    total_tokens: agg.total_tokens,
    total_cost_usd: agg.total_cost,
    total_duration_ms: agg.total_duration,
    avg_cost_per_task: agg.avg_cost,
    avg_duration_per_task: agg.avg_duration,
    retry_rate: totalTasks > 0 ? (agg.retried_tasks ?? 0) / totalTasks : 0,
    avg_attempts: agg.avg_attempts,
    review_pass_rate: reviewPassRate,
    status_counts: statusCounts,
    total_tasks: totalTasks,
  };
}

/** Get detailed metrics for each task. */
export function getTaskMetrics(
  db: Database.Database,
  parentId?: string,
): TaskMetrics[] {
  const whereClause = parentId ? "WHERE t.parent_id = ?" : "";
  const params = parentId ? [parentId] : [];

  const tasks = db
    .prepare(
      `SELECT t.id, t.title, t.status, t.priority, t.attempt_count, t.cost_usd, t.duration_ms, t.tokens_used
       FROM tasks t ${whereClause}
       ORDER BY t.created_at ASC`,
    )
    .all(...params) as any[];

  return tasks.map((t) => {
    // Count review rounds
    const reviewCount = db
      .prepare("SELECT COUNT(*) as count FROM task_logs WHERE task_id = ? AND stage = 'review'")
      .get(t.id) as any;

    // Final review verdict
    const lastReview = db
      .prepare("SELECT verdict FROM task_logs WHERE task_id = ? AND stage = 'review' ORDER BY created_at DESC LIMIT 1")
      .get(t.id) as any;

    // Check if task was escalated (has logs from different attempts with increasing cost)
    const escalated = t.attempt_count > 1;

    return {
      task_id: t.id,
      title: t.title,
      status: t.status,
      priority: t.priority,
      attempts: t.attempt_count,
      cost_usd: t.cost_usd,
      duration_ms: t.duration_ms,
      tokens_used: t.tokens_used,
      review_rounds: reviewCount?.count ?? 0,
      final_review_verdict: lastReview?.verdict ?? null,
      escalated,
    };
  });
}

/** Format run metrics as a human-readable report. */
export function formatMetricsReport(metrics: RunMetrics): string {
  const lines: string[] = [];

  lines.push("=== Orchestrator Run Metrics ===");
  lines.push("");

  // Completion
  lines.push(`Completion: ${metrics.status_counts["done"] ?? 0}/${metrics.total_tasks} tasks (${(metrics.completion_rate * 100).toFixed(0)}%)`);
  const failed = metrics.status_counts["failed"] ?? 0;
  const blocked = metrics.status_counts["blocked"] ?? 0;
  if (failed > 0) lines.push(`  Failed: ${failed}`);
  if (blocked > 0) lines.push(`  Blocked: ${blocked}`);
  lines.push("");

  // Cost
  lines.push(`Cost: $${metrics.total_cost_usd.toFixed(2)} total, $${metrics.avg_cost_per_task.toFixed(2)} avg/task`);
  lines.push("");

  // Duration
  const totalMin = Math.floor(metrics.total_duration_ms / 60000);
  const avgSec = Math.floor(metrics.avg_duration_per_task / 1000);
  lines.push(`Duration: ${totalMin}m total worker time, ${avgSec}s avg/task`);
  lines.push("");

  // Retries
  lines.push(`Retries: ${(metrics.retry_rate * 100).toFixed(0)}% of tasks retried, ${metrics.avg_attempts.toFixed(1)} avg attempts`);
  lines.push("");

  // Review
  lines.push(`Review: ${(metrics.review_pass_rate * 100).toFixed(0)}% first-pass approval rate`);
  lines.push("");

  return lines.join("\n");
}
