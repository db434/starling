/**
 * Experiment framework — spec §10.1, Phase 3b.
 *
 * Implements the observe-hypothesize-predict-experiment-measure-decide loop.
 * Uses the experiment_log table (schema in 001_initial.sql).
 */
import Database from "better-sqlite3";

// ─── Types ──────────────────────────────────────────────────────────────────

export type ExperimentOutcome =
  | "pending"
  | "preliminary"
  | "confirmed"
  | "neutral"
  | "regressed"
  | "aborted";

export interface Experiment {
  id: number;
  observation: string;
  hypothesis: string;
  prediction: string;
  change_description: string;
  baseline_metrics: Record<string, number> | null;
  experiment_metrics: Record<string, number> | null;
  outcome: ExperimentOutcome;
  kept: boolean;
  created_at: string;
  completed_at: string | null;
}

export interface CreateExperimentInput {
  observation: string;
  hypothesis: string;
  prediction: string;
  change_description: string;
}

/** Metric keys tracked by the experiment system (spec §10.2). */
export type MetricKey =
  | "completion_rate"
  | "tokens_per_task"
  | "cost_per_task"
  | "duration_per_task"
  | "retry_rate"
  | "review_pass_rate"
  | "escalation_rate"
  | "avg_attempts";

export interface BaselineMetrics {
  completion_rate: number;
  tokens_per_task: number;
  cost_per_task: number;
  duration_per_task: number;
  retry_rate: number;
  review_pass_rate: number;
  escalation_rate: number;
  avg_attempts: number;
  sample_size: number;
}

// ─── CRUD ───────────────────────────────────────────────────────────────────

function rowToExperiment(row: any): Experiment {
  return {
    ...row,
    baseline_metrics: row.baseline_metrics ? JSON.parse(row.baseline_metrics) : null,
    experiment_metrics: row.experiment_metrics ? JSON.parse(row.experiment_metrics) : null,
    kept: !!row.kept,
  };
}

export function createExperiment(
  db: Database.Database,
  input: CreateExperimentInput,
): Experiment {
  const result = db
    .prepare(
      `INSERT INTO experiment_log (observation, hypothesis, prediction, change_description, outcome)
       VALUES (?, ?, ?, ?, 'pending')`,
    )
    .run(input.observation, input.hypothesis, input.prediction, input.change_description);

  return getExperiment(db, result.lastInsertRowid as number)!;
}

export function getExperiment(
  db: Database.Database,
  id: number,
): Experiment | null {
  const row = db
    .prepare("SELECT * FROM experiment_log WHERE id = ?")
    .get(id);
  return row ? rowToExperiment(row) : null;
}

export function listExperiments(
  db: Database.Database,
  limit: number = 50,
): Experiment[] {
  const rows = db
    .prepare("SELECT * FROM experiment_log ORDER BY id DESC LIMIT ?")
    .all(limit);
  return rows.map(rowToExperiment);
}

export function updateExperimentMetrics(
  db: Database.Database,
  id: number,
  baseline: Record<string, number>,
  experiment: Record<string, number>,
): void {
  db.prepare(
    `UPDATE experiment_log
     SET baseline_metrics = ?, experiment_metrics = ?
     WHERE id = ?`,
  ).run(JSON.stringify(baseline), JSON.stringify(experiment), id);
}

export function updateExperimentOutcome(
  db: Database.Database,
  id: number,
  outcome: ExperimentOutcome,
  kept: boolean,
): void {
  db.prepare(
    `UPDATE experiment_log
     SET outcome = ?, kept = ?, completed_at = CURRENT_TIMESTAMP
     WHERE id = ?`,
  ).run(outcome, kept ? 1 : 0, id);
}

// ─── Baseline Computation (Phase 3a) ────────────────────────────────────────

/**
 * Compute baseline metrics from completed tasks.
 * If taskType is provided, filters to tasks whose title matches the pattern.
 * Uses task_logs for review pass rate and escalation rate.
 */
export function computeBaseline(
  db: Database.Database,
  taskType?: string,
): BaselineMetrics {
  const whereClause = taskType
    ? "WHERE t.status IN ('done', 'failed', 'skipped') AND t.title LIKE ?"
    : "WHERE t.status IN ('done', 'failed', 'skipped')";
  const params = taskType ? [`%${taskType}%`] : [];

  const agg = db
    .prepare(
      `SELECT
        COUNT(*) as total,
        SUM(CASE WHEN t.status = 'done' THEN 1 ELSE 0 END) as done,
        COALESCE(AVG(t.tokens_used), 0) as avg_tokens,
        COALESCE(AVG(t.cost_usd), 0) as avg_cost,
        COALESCE(AVG(t.duration_ms), 0) as avg_duration,
        COALESCE(AVG(t.attempt_count), 1) as avg_attempts,
        SUM(CASE WHEN t.attempt_count > 1 THEN 1 ELSE 0 END) as retried
      FROM tasks t ${whereClause}`,
    )
    .get(...params) as any;

  const total = agg.total ?? 0;

  // Review pass rate: first review attempt approved / total first reviews
  const reviewWhere = taskType
    ? "JOIN tasks t ON t.id = l.task_id WHERE l.stage = 'review' AND l.attempt = 1 AND t.title LIKE ?"
    : "WHERE l.stage = 'review' AND l.attempt = 1";
  const reviewParams = taskType ? [`%${taskType}%`] : [];

  const reviewStats = db
    .prepare(
      `SELECT
        COUNT(*) as total_reviews,
        SUM(CASE WHEN l.verdict = 'approve' THEN 1 ELSE 0 END) as approvals
      FROM task_logs l ${reviewWhere}`,
    )
    .get(...reviewParams) as any;

  const totalReviews = reviewStats.total_reviews ?? 0;

  // Escalation rate: fraction of tasks that used more than the initial model
  // Approximated by tasks with attempt_count > 2 (3+ attempts usually trigger escalation)
  const escalationWhere = taskType
    ? "WHERE t.status IN ('done', 'failed', 'skipped') AND t.attempt_count > 2 AND t.title LIKE ?"
    : "WHERE t.status IN ('done', 'failed', 'skipped') AND t.attempt_count > 2";
  const escalationParams = taskType ? [`%${taskType}%`] : [];

  const escalated = db
    .prepare(
      `SELECT COUNT(*) as count FROM tasks t ${escalationWhere}`,
    )
    .get(...escalationParams) as any;

  return {
    completion_rate: total > 0 ? (agg.done ?? 0) / total : 0,
    tokens_per_task: agg.avg_tokens,
    cost_per_task: agg.avg_cost,
    duration_per_task: agg.avg_duration,
    retry_rate: total > 0 ? (agg.retried ?? 0) / total : 0,
    review_pass_rate: totalReviews > 0 ? (reviewStats.approvals ?? 0) / totalReviews : 1.0,
    escalation_rate: total > 0 ? (escalated.count ?? 0) / total : 0,
    avg_attempts: agg.avg_attempts,
    sample_size: total,
  };
}

/**
 * Get baseline for a specific metric.
 * Convenience wrapper around computeBaseline (spec Phase 3a deliverable #3).
 */
export function getBaseline(
  db: Database.Database,
  metric: MetricKey,
  taskType?: string,
): number {
  const baseline = computeBaseline(db, taskType);
  return baseline[metric];
}

// ─── Statistical Comparison ─────────────────────────────────────────────────

/**
 * Compute standard deviation for a set of per-task values.
 * Used for 1-sigma and 2-sigma comparisons.
 */
function stddev(values: number[]): number {
  if (values.length < 2) return 0;
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  const variance = values.reduce((sum, v) => sum + (v - mean) ** 2, 0) / (values.length - 1);
  return Math.sqrt(variance);
}

/**
 * Get per-task metric values for statistical analysis.
 * Returns individual task values for computing variance.
 */
export function getPerTaskMetricValues(
  db: Database.Database,
  metric: MetricKey,
  opts?: { includeIds?: string[]; excludeIds?: string[] },
): number[] {
  let query: string;
  let params: any[] = [];

  switch (metric) {
    case "cost_per_task":
      query = "SELECT cost_usd as value FROM tasks WHERE status = 'done'";
      break;
    case "duration_per_task":
      query = "SELECT duration_ms as value FROM tasks WHERE status = 'done'";
      break;
    case "tokens_per_task":
      query = "SELECT tokens_used as value FROM tasks WHERE status = 'done'";
      break;
    case "avg_attempts":
      query = "SELECT attempt_count as value FROM tasks WHERE status IN ('done', 'failed', 'skipped')";
      break;
    default:
      // For rate metrics, return per-task binary values (0 or 1)
      if (metric === "completion_rate") {
        query = "SELECT CASE WHEN status = 'done' THEN 1.0 ELSE 0.0 END as value FROM tasks WHERE status IN ('done', 'failed', 'skipped')";
      } else if (metric === "retry_rate") {
        query = "SELECT CASE WHEN attempt_count > 1 THEN 1.0 ELSE 0.0 END as value FROM tasks WHERE status IN ('done', 'failed', 'skipped')";
      } else {
        return [];
      }
  }

  if (opts?.includeIds && opts.includeIds.length > 0) {
    const placeholders = opts.includeIds.map(() => "?").join(",");
    query += ` AND id IN (${placeholders})`;
    params.push(...opts.includeIds);
  }
  if (opts?.excludeIds && opts.excludeIds.length > 0) {
    const placeholders = opts.excludeIds.map(() => "?").join(",");
    query += ` AND id NOT IN (${placeholders})`;
    params.push(...opts.excludeIds);
  }

  const rows = db.prepare(query).all(...params) as { value: number }[];
  return rows.map((r) => r.value);
}

export interface ComparisonResult {
  /** Mean of baseline values. */
  baseline_mean: number;
  /** Mean of experiment values. */
  experiment_mean: number;
  /** Standard deviation of baseline values. */
  baseline_stddev: number;
  /** Relative improvement (positive = better). */
  improvement_pct: number;
  /** Number of standard deviations the improvement represents. */
  sigma: number;
  /** Whether the improvement meets 1-sigma threshold (preliminary acceptance). */
  passes_1sigma: boolean;
  /** Whether the improvement meets 2-sigma threshold (full confirmation). */
  passes_2sigma: boolean;
  /** Whether the metric regressed. */
  regressed: boolean;
}

/**
 * Compare baseline and experiment metric values statistically.
 *
 * For "lower is better" metrics (cost, duration, tokens, attempts, retry_rate, escalation_rate),
 * a decrease is an improvement. For "higher is better" metrics (completion_rate, review_pass_rate),
 * an increase is an improvement.
 */
export function compareMetrics(
  baselineValues: number[],
  experimentValues: number[],
  metric: MetricKey,
): ComparisonResult {
  const higherIsBetter = metric === "completion_rate" || metric === "review_pass_rate";

  const baselineMean = baselineValues.length > 0
    ? baselineValues.reduce((a, b) => a + b, 0) / baselineValues.length
    : 0;
  const experimentMean = experimentValues.length > 0
    ? experimentValues.reduce((a, b) => a + b, 0) / experimentValues.length
    : 0;

  const baselineStd = stddev(baselineValues);
  const diff = experimentMean - baselineMean;
  const rawImprovement = higherIsBetter ? diff : -diff;

  // Use || to coerce -0 to 0 for clean output
  const improvementPct = baselineMean !== 0
    ? (rawImprovement / Math.abs(baselineMean)) * 100 || 0
    : 0;

  // When stddev is 0 (all baseline values identical), any nonzero difference
  // is infinitely significant. Use sign to indicate direction.
  const sigma = baselineStd > 0
    ? rawImprovement / baselineStd
    : rawImprovement !== 0
      ? Math.sign(rawImprovement) * Infinity
      : 0;

  return {
    baseline_mean: baselineMean,
    experiment_mean: experimentMean,
    baseline_stddev: baselineStd,
    improvement_pct: improvementPct,
    sigma,
    passes_1sigma: sigma >= 1.0,
    passes_2sigma: sigma >= 2.0,
    regressed: sigma < -1.0,
  };
}

// ─── Experiment Lifecycle ───────────────────────────────────────────────────

/**
 * Evaluate an experiment's results and determine the outcome.
 *
 * Compares experiment metrics against baseline for all tracked metrics.
 * Returns the verdict and whether to keep the change.
 *
 * Decision logic (spec §10.1 step 5-6):
 * - If any metric regressed beyond 1-sigma → "regressed", revert
 * - If primary metric improved at 2-sigma → "confirmed", keep
 * - If primary metric improved at 1-sigma → "preliminary", keep provisionally
 * - Otherwise → "neutral", revert
 */
export function evaluateExperiment(
  db: Database.Database,
  experimentId: number,
  primaryMetric: MetricKey,
  experimentTaskIds: string[],
): { outcome: ExperimentOutcome; kept: boolean; comparisons: Record<string, ComparisonResult> } {
  const experiment = getExperiment(db, experimentId);
  if (!experiment) throw new Error(`Experiment not found: ${experimentId}`);

  const allMetrics: MetricKey[] = [
    "completion_rate", "cost_per_task", "duration_per_task",
    "tokens_per_task", "retry_rate", "review_pass_rate", "avg_attempts",
  ];

  const comparisons: Record<string, ComparisonResult> = {};
  let anyRegressed = false;

  for (const metric of allMetrics) {
    // Exclude experiment tasks from baseline to get a clean comparison
    const baselineValues = getPerTaskMetricValues(db, metric, { excludeIds: experimentTaskIds });
    const experimentValues = getPerTaskMetricValues(db, metric, { includeIds: experimentTaskIds });

    if (baselineValues.length === 0 || experimentValues.length === 0) continue;

    const comparison = compareMetrics(baselineValues, experimentValues, metric);
    comparisons[metric] = comparison;

    if (comparison.regressed) {
      anyRegressed = true;
    }
  }

  // Store metrics on experiment
  const baselineRecord: Record<string, number> = {};
  const experimentRecord: Record<string, number> = {};
  for (const [key, comp] of Object.entries(comparisons)) {
    baselineRecord[key] = comp.baseline_mean;
    experimentRecord[key] = comp.experiment_mean;
  }
  updateExperimentMetrics(db, experimentId, baselineRecord, experimentRecord);

  // Determine outcome
  let outcome: ExperimentOutcome;
  let kept: boolean;

  if (anyRegressed) {
    outcome = "regressed";
    kept = false;
  } else if (comparisons[primaryMetric]?.passes_2sigma) {
    outcome = "confirmed";
    kept = true;
  } else if (comparisons[primaryMetric]?.passes_1sigma) {
    outcome = "preliminary";
    kept = true;
  } else {
    outcome = "neutral";
    kept = false;
  }

  updateExperimentOutcome(db, experimentId, outcome, kept);

  return { outcome, kept, comparisons };
}

// ─── Abort Condition ────────────────────────────────────────────────────────

/** Max consecutive failed experiments before aborting self-improvement (spec §10.4). */
const MAX_CONSECUTIVE_FAILURES = 5;

/**
 * Check if self-improvement should be aborted.
 * Returns true if the last N experiments all failed (neutral/regressed/aborted).
 */
export function shouldAbortSelfImprovement(db: Database.Database): boolean {
  const recent = db
    .prepare(
      `SELECT outcome FROM experiment_log
       WHERE outcome IS NOT NULL AND outcome != 'pending'
       ORDER BY created_at DESC LIMIT ?`,
    )
    .all(MAX_CONSECUTIVE_FAILURES) as { outcome: string }[];

  if (recent.length < MAX_CONSECUTIVE_FAILURES) return false;

  return recent.every(
    (r) => r.outcome === "neutral" || r.outcome === "regressed" || r.outcome === "aborted",
  );
}

/**
 * Get experiment results summary for a specific experiment (spec Phase 3a deliverable #3).
 */
export function getExperimentResults(
  db: Database.Database,
  experimentId: number,
): { experiment: Experiment; comparisons: Record<string, ComparisonResult> } | null {
  const experiment = getExperiment(db, experimentId);
  if (!experiment) return null;

  const comparisons: Record<string, ComparisonResult> = {};

  if (experiment.baseline_metrics && experiment.experiment_metrics) {
    const allMetrics: MetricKey[] = [
      "completion_rate", "cost_per_task", "duration_per_task",
      "tokens_per_task", "retry_rate", "review_pass_rate", "avg_attempts",
    ];

    for (const metric of allMetrics) {
      if (metric in experiment.baseline_metrics && metric in experiment.experiment_metrics) {
        // Reconstruct comparison from stored means (approximate — full values not stored)
        const baselineMean = experiment.baseline_metrics[metric];
        const experimentMean = experiment.experiment_metrics[metric];
        comparisons[metric] = compareMetrics([baselineMean], [experimentMean], metric);
      }
    }
  }

  return { experiment, comparisons };
}
