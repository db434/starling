/**
 * Main orchestrator loop.
 *
 * Pulls ready tasks → spawns workers → verifies → reviews → merges → repeats.
 */
import { execFile } from "child_process";
import { promisify } from "util";
import Database from "better-sqlite3";

const execFileAsync = promisify(execFile);
import {
  getTask,
  getReadyTasks,
  promotePendingToReady,
  completeParentsWithAllChildrenDone,
  updateTaskStatus,
  updateTaskMetrics,
  incrementAttempt,
  addTaskLog,
  getTaskProgress,
  hasIncompleteTasksWithNoneReady,
  getAllTasks,
  createTask,
} from "./tasks.js";
import { buildTaskContext, filterByTier } from "./context-builder.js";
import { runVerification, formatVerificationFeedback } from "./verification.js";
import { detectVerificationCommands } from "./context-builder.js";
import { spawnWorker } from "./worker.js";
import { detectFlakyTests, isOnlyFlakyFailures } from "./flaky-detect.js";
import {
  createWorktree,
  removeWorktree,
  taskBranchName,
} from "./worktree.js";
import { spawnReviewer, formatReviewFeedback } from "./review.js";
import { acquireMergeLock, processMerge } from "./merge.js";
import { recoverStalledTasks } from "./recovery.js";
import { trackWorker, installShutdownHandlers } from "./shutdown.js";
import { resolveModel } from "./model-router.js";
import { detectAnomalies } from "./anomaly.js";
import { spawnWatchdog } from "./watchdog.js";
import { spawnObserver } from "./self-improvement.js";
import { createExperiment } from "./experiments.js";
import { decompose } from "./planner.js";
import { insertDependency, checkHierarchyDepth } from "./dependencies.js";
import fs from "fs";
import path from "path";
import type { Task } from "./types.js";
import type { WorkerConfig } from "./worker.js";
import type { ReviewConfig } from "./review.js";

export interface OrchestratorConfig {
  /** Path to the target repository. */
  repoPath: string;
  /** Path to the SQLite database. */
  dbPath: string;
  /** Worker model. Default: claude-sonnet-4-6. */
  model?: string;
  /** Max budget per worker in USD. Default: 5.0. */
  maxBudgetPerTask?: number;
  /** Max turns per worker. Default: 100. */
  maxTurnsPerTask?: number;
  /** Max number of orchestrator loop iterations before rotating. Default: 50. */
  maxIterations?: number;
  /** Whether to run crash recovery on startup. Default: true. */
  runRecovery?: boolean;
  /** Whether to enforce scope constraints. Default: true. */
  enforceScope?: boolean;
  /** Whether to run LLM review before merge. Default: true. */
  runReview?: boolean;
  /** Model for review subagent. Default: same as worker model. */
  reviewModel?: string;
  /** Max concurrent workers. Default: 1 (sequential). */
  maxConcurrency?: number;
  /** Run flaky test detection during baseline. Default: false (adds latency). */
  detectFlaky?: boolean;
  /** Max tasks to process before rotation (context recycling). Default: 20. Spec §6.2. */
  maxTasksBeforeRotation?: number;
  /** Max tokens across all workers before rotation. Default: 500000. Spec §6.2. */
  maxTokensBeforeRotation?: number;
  /** Spawn watchdog agent every N tasks. Default: 10. 0 disables. Spec §7.2. */
  watchdogInterval?: number;
  /** Emit progress checkpoint every N tasks. Default: 10. 0 disables. Spec §8.3. */
  checkpointInterval?: number;
  /** Run self-improvement analysis after all tasks complete. Default: true. Spec §10. */
  selfImprovement?: boolean;
}

const DEFAULT_CONFIG = {
  model: "claude-sonnet-4-6",
  maxBudgetPerTask: 5.0,
  maxTurnsPerTask: 100,
  maxIterations: 50,
  runRecovery: true,
  enforceScope: true,
  runReview: true,
  reviewModel: "",
  maxConcurrency: 1,
  detectFlaky: false,
  maxTasksBeforeRotation: 20,
  maxTokensBeforeRotation: 500_000,
  watchdogInterval: 10,
  checkpointInterval: 10,
  selfImprovement: true,
};

export type LogLevel = "info" | "warn" | "error";

export interface ProgressCheckpoint {
  tasksProcessed: number;
  progress: ReturnType<typeof getTaskProgress>;
  totalCost: number;
  anomalyCount: number;
  elapsed_ms: number;
}

export interface OrchestratorCallbacks {
  onLog?: (level: LogLevel, message: string) => void;
  onTaskStart?: (task: Task) => void;
  onTaskComplete?: (task: Task) => void;
  onTaskFail?: (task: Task, reason: string) => void;
  onProgress?: (progress: ReturnType<typeof getTaskProgress>) => void;
  /** Called at checkpoint intervals with a structured summary (spec §8.3). */
  onCheckpoint?: (checkpoint: ProgressCheckpoint) => void;
}

function defaultLog(level: LogLevel, message: string): void {
  const prefix = level === "error" ? "ERROR" : level === "warn" ? "WARN" : "INFO";
  console.log(`[conductor] [${prefix}] ${message}`);
}

/**
 * Check if two sets of allowed_paths overlap.
 * Overlapping scopes mean tasks can't safely run in parallel.
 */
export function pathsOverlap(a: string[] | null, b: string[] | null): boolean {
  // If either has no scope restriction, they potentially overlap everything
  if (!a || a.length === 0 || !b || b.length === 0) return true;

  for (const pa of a) {
    const na = path.normalize(pa);
    for (const pb of b) {
      const nb = path.normalize(pb);
      // Check if one is a prefix of the other
      if (na === nb) return true;
      const rel = path.relative(na, nb);
      if (!rel.startsWith("..")) return true;
      const relReverse = path.relative(nb, na);
      if (!relReverse.startsWith("..")) return true;
    }
  }
  return false;
}

/**
 * Filter a batch of tasks to only include those with non-overlapping scopes.
 * Returns the largest set of tasks that can safely run in parallel.
 */
function filterIndependentBatch(tasks: Task[]): Task[] {
  const batch: Task[] = [];

  for (const task of tasks) {
    const overlaps = batch.some(
      (existing) => pathsOverlap(existing.allowed_paths, task.allowed_paths),
    );
    if (!overlaps) {
      batch.push(task);
    }
  }

  return batch;
}

/** Detect rate limit errors from SDK/worker output. */
function isRateLimitError(message: string): boolean {
  const lower = message.toLowerCase();
  return lower.includes("hit your limit") ||
    lower.includes("rate_limit") ||
    lower.includes("rate limit");
}

function formatDurationShort(ms: number): string {
  if (ms < 1000) return `${ms}ms`;
  const s = Math.floor(ms / 1000);
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m${s % 60}s`;
}

/** Get the diff between the worktree branch and main. */
async function getDiff(worktreePath: string): Promise<string> {
  try {
    const { stdout } = await execFileAsync("git", ["diff", "main...HEAD"], {
      cwd: worktreePath,
      maxBuffer: 10 * 1024 * 1024, // 10MB
    });
    return stdout;
  } catch {
    // Fallback: diff against HEAD~1 if main doesn't exist
    try {
      const { stdout } = await execFileAsync("git", ["diff", "HEAD~1..HEAD"], {
        cwd: worktreePath,
        maxBuffer: 10 * 1024 * 1024,
      });
      return stdout;
    } catch {
      return "";
    }
  }
}

export type OrchestratorExitReason =
  | "all_done"
  | "deadlock"
  | "no_ready_tasks"
  | "max_iterations"
  | "rotation_needed"
  | "rate_limited";

/**
 * Run the main orchestrator loop.
 *
 * Returns when all tasks are complete, no more ready tasks exist,
 * maxIterations is reached, or rotation is needed (spec §6.2).
 */
export async function runOrchestrator(
  db: Database.Database,
  config: OrchestratorConfig,
  callbacks?: OrchestratorCallbacks,
): Promise<OrchestratorExitReason> {
  const cfg = { ...DEFAULT_CONFIG, ...config };
  const log = callbacks?.onLog ?? defaultLog;

  // Install graceful shutdown handlers
  installShutdownHandlers(db);

  // 1. Crash recovery
  if (cfg.runRecovery) {
    log("info", "Running crash recovery...");
    const recovery = await recoverStalledTasks(db, cfg.repoPath);
    if (recovery.recovered > 0 || recovery.failed > 0) {
      log("info", `Recovery: ${recovery.recovered} recovered, ${recovery.failed} failed, ${recovery.cleaned_worktrees} worktrees cleaned`);
    }
  }

  // 2. Baseline verification — ensure main is clean before starting
  log("info", "Running baseline verification on main...");
  const baselineCommands = detectVerificationCommands(cfg.repoPath);
  if (baselineCommands.length > 0) {
    const baseline = await runVerification(baselineCommands, cfg.repoPath, { timeoutMs: 120_000 });
    if (!baseline.passed) {
      const feedback = formatVerificationFeedback(baseline);
      log("error", `Baseline verification failed — main is broken:\n${feedback.slice(0, 500)}`);
      log("error", "Fix the baseline before running the orchestrator.");
      return "deadlock";
    }
    log("info", `Baseline OK (${formatDurationShort(baseline.duration_ms)})`);
  } else {
    log("info", "No verification commands detected — skipping baseline check");
  }

  // 2b. Flaky test detection
  let knownFlaky = new Set<string>();
  if (cfg.detectFlaky && baselineCommands.some((c) => c.name === "test")) {
    log("info", "Running flaky test detection (3 runs)...");
    const testCmd = baselineCommands.find((c) => c.name === "test")!;
    const flakyResult = await detectFlakyTests(testCmd.command, testCmd.args, cfg.repoPath, 3);
    if (flakyResult.flaky_tests.length > 0) {
      knownFlaky = new Set(flakyResult.flaky_tests);
      log("warn", `Detected ${flakyResult.flaky_tests.length} flaky test(s): ${flakyResult.flaky_tests.join(", ")}`);
    } else {
      log("info", `No flaky tests detected (${formatDurationShort(flakyResult.duration_ms)})`);
    }
  }

  // 3. Promote pending tasks with satisfied dependencies to ready
  const promoted = promotePendingToReady(db);
  if (promoted > 0) {
    log("info", `Promoted ${promoted} pending task(s) to ready`);
  }
  // Complete parent tasks whose children are all done
  completeParentsWithAllChildrenDone(db);

  let iterations = 0;
  let rateLimited = false;
  let tasksProcessed = 0;
  let totalTokens = 0;
  let rateLimitRetries = 0;
  const MAX_RATE_LIMIT_RETRIES = 3;
  const orchestratorStartTime = Date.now();

  // 4. Main loop
  while (iterations < cfg.maxIterations && !rateLimited) {
    iterations++;

    // Get ready tasks, up to concurrency limit
    const readyTasks = getReadyTasks(db);
    if (readyTasks.length === 0) {
      // Check for deadlock
      if (hasIncompleteTasksWithNoneReady(db)) {
        log("error", "Deadlock detected: incomplete tasks exist but none are ready");
        break;
      }

      // Check if all tasks are done
      const progress = getTaskProgress(db);
      callbacks?.onProgress?.(progress);
      if (progress.total === progress.done + progress.skipped) {
        log("info", "All tasks completed!");
        break;
      }

      // May have in-flight tasks (in_progress, in_review, etc.)
      log("info", "No ready tasks — waiting for in-flight tasks to complete");
      break;
    }

    // Filter to independent (non-overlapping scope) tasks for parallel safety
    const independentTasks = cfg.maxConcurrency > 1
      ? filterIndependentBatch(readyTasks)
      : readyTasks;
    const batch = independentTasks.slice(0, cfg.maxConcurrency);

    let batchCompleted = 0;

    if (batch.length === 1) {
      // Sequential path — same as before
      const task = batch[0];
      log("info", `Processing task: ${task.title} [${task.id.slice(0, 8)}] (attempt ${task.attempt_count + 1}/${task.max_attempts})`);
      callbacks?.onTaskStart?.(task);

      try {
        await processTask(db, task, cfg, log, knownFlaky);
        rateLimitRetries = 0; // Reset on success
        batchCompleted++;
      } catch (err: any) {
        const msg = err.message ?? String(err);
        // Re-read task to get current state after processTask may have changed it
        const currentTask = getTask(db, task.id);
        const currentStatus = currentTask?.status ?? "in_progress";

        if (isRateLimitError(msg)) {
          rateLimitRetries++;
          // Requeue: return to ready via valid state transitions.
          // Rate limits shouldn't consume retries (not the task's fault).
          if (currentStatus === "in_progress") {
            db.prepare("UPDATE tasks SET attempt_count = MAX(0, attempt_count - 1) WHERE id = ?").run(task.id);
            updateTaskStatus(db, task.id, "failed");
            updateTaskStatus(db, task.id, "pending");
            updateTaskStatus(db, task.id, "ready");
          }
          if (rateLimitRetries >= MAX_RATE_LIMIT_RETRIES) {
            log("error", `Rate limited ${rateLimitRetries} times — stopping orchestrator.`);
            callbacks?.onTaskFail?.(task, msg);
            rateLimited = true;
            break;
          }
          // Exponential backoff (spec §6.4): 30s, 60s, 120s
          const backoffMs = 30_000 * Math.pow(2, rateLimitRetries - 1);
          log("warn", `Rate limited (attempt ${rateLimitRetries}/${MAX_RATE_LIMIT_RETRIES}). Backing off ${backoffMs / 1000}s...`);
          await new Promise((r) => setTimeout(r, backoffMs));
          continue; // Retry the loop iteration
        }
        log("error", `Unexpected error processing task ${task.id}: ${msg}`);
        if (currentStatus === "in_progress") {
          updateTaskStatus(db, task.id, "failed");
        }
        updateTaskMetrics(db, task.id, { error_summary: `Unexpected: ${msg}` });
        callbacks?.onTaskFail?.(task, msg);
      }
    } else {
      // Parallel path — run batch concurrently
      log("info", `Processing ${batch.length} tasks in parallel:`);
      for (const task of batch) {
        log("info", `  - ${task.title} [${task.id.slice(0, 8)}] (attempt ${task.attempt_count + 1}/${task.max_attempts})`);
        callbacks?.onTaskStart?.(task);
      }

      const results = await Promise.allSettled(
        batch.map((task) => processTask(db, task, cfg, log, knownFlaky)),
      );

      // Handle results
      for (let i = 0; i < results.length; i++) {
        const result = results[i];
        const task = batch[i];

        if (result.status === "fulfilled") {
          batchCompleted++;
        } else if (result.status === "rejected") {
          const msg = result.reason?.message ?? String(result.reason);
          const currentTask = getTask(db, task.id);
          const currentStatus = currentTask?.status ?? "in_progress";

          if (isRateLimitError(msg)) {
            rateLimitRetries++;
            log("warn", `Rate limited on task ${task.id} (attempt ${rateLimitRetries}/${MAX_RATE_LIMIT_RETRIES})`);
            // Requeue via valid state transitions. Don't consume retries.
            if (currentStatus === "in_progress") {
              db.prepare("UPDATE tasks SET attempt_count = MAX(0, attempt_count - 1) WHERE id = ?").run(task.id);
              updateTaskStatus(db, task.id, "failed");
              updateTaskStatus(db, task.id, "pending");
              updateTaskStatus(db, task.id, "ready");
            }
            callbacks?.onTaskFail?.(task, msg);
            if (rateLimitRetries >= MAX_RATE_LIMIT_RETRIES) {
              rateLimited = true;
            }
          } else {
            log("error", `Unexpected error processing task ${task.id}: ${msg}`);
            if (currentStatus === "in_progress") {
              updateTaskStatus(db, task.id, "failed");
            }
            updateTaskMetrics(db, task.id, { error_summary: `Unexpected: ${msg}` });
            callbacks?.onTaskFail?.(task, msg);
          }
        }
      }
    }

    // Backoff after parallel rate limit hit
    if (rateLimitRetries > 0 && !rateLimited) {
      const backoffMs = 30_000 * Math.pow(2, rateLimitRetries - 1);
      log("warn", `Rate limit hit during parallel batch. Backing off ${backoffMs / 1000}s...`);
      await new Promise((r) => setTimeout(r, backoffMs));
    }

    // Track tasks that actually completed processing (not rate-limited or crashed)
    tasksProcessed += batchCompleted;

    // Promote any newly eligible tasks and complete parent tasks
    promotePendingToReady(db);
    completeParentsWithAllChildrenDone(db);

    // Report progress
    const progress = getTaskProgress(db);
    callbacks?.onProgress?.(progress);
    log("info", `Progress: ${progress.done}/${progress.total} done, ${progress.failed} failed, ${progress.pending} pending`);

    // Anomaly detection (spec §7.1)
    const allTasks = getAllTasks(db);
    const anomalies = detectAnomalies(db, allTasks);
    for (const anomaly of anomalies) {
      const level = anomaly.severity === "critical" ? "error" : "warn";
      log(level, `[anomaly] ${anomaly.message}`);
    }

    // Watchdog agent (spec §7.2) — spawned every N tasks for judgment-based review
    if (cfg.watchdogInterval > 0 && tasksProcessed > 0 && tasksProcessed % cfg.watchdogInterval === 0) {
      log("info", `Spawning watchdog review (every ${cfg.watchdogInterval} tasks)...`);
      try {
        const watchdogResult = await spawnWatchdog(db, { cwd: cfg.repoPath });
        if (watchdogResult.success && watchdogResult.output) {
          const wd = watchdogResult.output;
          if (wd.status !== "healthy") {
            log("warn", `[watchdog] Status: ${wd.status} — ${wd.summary}`);
            for (const finding of wd.findings) {
              const level = finding.severity === "critical" ? "error" : "warn";
              log(level, `[watchdog] ${finding.description}`);
              log("info", `[watchdog]   → ${finding.recommendation}`);
            }
          } else {
            log("info", `[watchdog] Status: healthy — ${wd.summary}`);
          }
        }
      } catch (err: any) {
        log("warn", `[watchdog] Failed to run: ${err.message}`);
      }
    }

    // Progress checkpoint (spec §8.3)
    if (cfg.checkpointInterval > 0 && tasksProcessed > 0 && tasksProcessed % cfg.checkpointInterval === 0) {
      const checkpointProgress = getTaskProgress(db);
      const totalCost = getAllTasks(db).reduce((sum, t) => sum + t.cost_usd, 0);
      const checkpoint: ProgressCheckpoint = {
        tasksProcessed,
        progress: checkpointProgress,
        totalCost,
        anomalyCount: anomalies.length,
        elapsed_ms: Date.now() - orchestratorStartTime,
      };
      callbacks?.onCheckpoint?.(checkpoint);

      // Default checkpoint logging
      log("info", `--- Checkpoint (${tasksProcessed} tasks processed) ---`);
      log("info", `  Done: ${checkpointProgress.done}/${checkpointProgress.total}, Failed: ${checkpointProgress.failed}, Cost: $${totalCost.toFixed(2)}`);
      if (anomalies.length > 0) {
        log("warn", `  Active anomalies: ${anomalies.length}`);
      }
    }

    // Rotation check (spec §6.2): after N tasks, rotate for fresh context
    if (tasksProcessed >= cfg.maxTasksBeforeRotation) {
      log("info", `Processed ${tasksProcessed} tasks — rotation recommended for fresh context.`);
      return "rotation_needed";
    }
  }

  if (rateLimited) {
    return "rate_limited";
  }

  if (iterations >= cfg.maxIterations) {
    log("warn", `Reached max iterations (${cfg.maxIterations}). Orchestrator should be rotated for fresh context.`);
    return "max_iterations";
  }

  // Determine why we exited
  const finalProgress = getTaskProgress(db);
  const exitReason: OrchestratorExitReason =
    finalProgress.total === finalProgress.done + finalProgress.skipped
      ? "all_done"
      : hasIncompleteTasksWithNoneReady(db)
        ? "deadlock"
        : "no_ready_tasks";

  // Run self-improvement analysis after completion (spec §10, Phase 3c)
  if (cfg.selfImprovement && exitReason === "all_done" && finalProgress.total >= 5) {
    log("info", "Running self-improvement analysis...");
    try {
      const observerResult = await spawnObserver(db, {
        cwd: cfg.repoPath,
        model: cfg.model,
      });

      if (observerResult.success && observerResult.output) {
        const output = observerResult.output;
        log("info", `[self-improvement] ${output.summary}`);

        for (const obs of output.observations) {
          log("info", `[self-improvement] Observation (${obs.severity}): ${obs.pattern}`);
        }

        // Create experiments from hypotheses
        for (const hyp of output.hypotheses) {
          const exp = createExperiment(db, {
            observation: output.observations[hyp.observation_index]?.pattern ?? "Unknown",
            hypothesis: hyp.hypothesis,
            prediction: hyp.prediction,
            change_description: hyp.change_description,
          });
          log("info", `[self-improvement] Created experiment #${exp.id}: ${hyp.hypothesis.slice(0, 100)}`);
        }
      } else if (observerResult.raw_result) {
        log("warn", `[self-improvement] ${observerResult.raw_result}`);
      }
    } catch (err: any) {
      log("warn", `[self-improvement] Failed to run: ${err.message}`);
    }
  }

  return exitReason;
}

/** Estimate the number of files in a task's scope. */
export function estimateScopeSize(repoPath: string, allowedPaths: string[] | null): number {
  if (!allowedPaths || allowedPaths.length === 0) return 0; // No scope = can't estimate

  let fileCount = 0;
  for (const pattern of allowedPaths) {
    const fullPath = path.join(repoPath, pattern);
    try {
      const stat = fs.statSync(fullPath);
      if (stat.isDirectory()) {
        const entries = fs.readdirSync(fullPath, { recursive: true });
        fileCount += entries.filter((e) => {
          try {
            return fs.statSync(path.join(fullPath, String(e))).isFile();
          } catch {
            return false;
          }
        }).length;
      } else if (stat.isFile()) {
        fileCount++;
      }
    } catch {
      // Path doesn't exist yet — that's fine
    }
  }
  return fileCount;
}

/** Max files in scope before auto-decomposition triggers (spec §5.2). */
const AUTO_DECOMPOSE_FILE_THRESHOLD = 50;

/** Process a single task through the full lifecycle. */
async function processTask(
  db: Database.Database,
  task: Task,
  cfg: ReturnType<typeof Object.assign<typeof DEFAULT_CONFIG, OrchestratorConfig>>,
  log: (level: LogLevel, message: string) => void,
  knownFlaky: Set<string> = new Set(),
): Promise<void> {
  // Check if task scope is too large and should be auto-decomposed (spec §5.2)
  const scopeSize = estimateScopeSize(cfg.repoPath, task.allowed_paths);
  if (scopeSize > AUTO_DECOMPOSE_FILE_THRESHOLD) {
    // Check hierarchy depth — don't decompose if already at max depth
    const depthCheck = checkHierarchyDepth(db, task.id);
    if (depthCheck.ok) {
      log("info", `Task "${task.title}" has ${scopeSize} files in scope (>${AUTO_DECOMPOSE_FILE_THRESHOLD}) — auto-decomposing`);
      const planResult = await decompose(
        `Break down this task: ${task.title}\n\n${task.description ?? ""}`,
        { cwd: cfg.repoPath, model: cfg.model ?? "claude-opus-4-6", maxBudgetUsd: 1.0 },
      );

      if (planResult.success && planResult.tasks.length > 1) {
        // Create subtasks as children of this task
        const subtaskIds: string[] = [];
        for (const planned of planResult.tasks) {
          const subtask = createTask(db, {
            parent_id: task.id,
            title: planned.title,
            description: planned.description,
            acceptance_criteria: planned.acceptance_criteria,
            priority: planned.priority,
            allowed_paths: planned.allowed_paths,
          });
          subtaskIds.push(subtask.id);
          log("info", `  Created subtask: ${subtask.title} [${subtask.id.slice(0, 8)}]`);
        }

        // Set up dependencies between subtasks
        for (let i = 0; i < planResult.tasks.length; i++) {
          for (const depIdx of planResult.tasks[i].depends_on) {
            if (depIdx >= 0 && depIdx < subtaskIds.length) {
              insertDependency(db, subtaskIds[i], subtaskIds[depIdx]);
            }
          }
        }

        // Parent task blocks until all subtasks done.
        // Transition: ready -> in_progress -> blocked (valid state path)
        updateTaskStatus(db, task.id, "in_progress");
        updateTaskStatus(db, task.id, "blocked");
        log("info", `  Decomposed into ${subtaskIds.length} subtasks. Parent task will complete when subtasks finish.`);
        return;
      }
      // If decomposition failed, fall through and attempt the task directly
      log("warn", `Auto-decomposition failed — attempting task directly`);
    }
  }

  // Transition: ready -> in_progress
  updateTaskStatus(db, task.id, "in_progress");
  incrementAttempt(db, task.id);

  // Create worktree
  const branchName = taskBranchName(task.id, task.title);
  let worktree;
  try {
    worktree = await createWorktree(cfg.repoPath, task.id, branchName);
  } catch (err: any) {
    log("error", `Failed to create worktree for task ${task.id}: ${err.message}`);
    updateTaskStatus(db, task.id, "failed");
    updateTaskMetrics(db, task.id, {
      error_summary: `Worktree creation failed: ${err.message}`,
    });
    return;
  }

  updateTaskMetrics(db, task.id, {
    worktree_path: worktree.path,
    branch_name: branchName,
  });

  // Build context and spawn worker
  const priorFeedback = task.error_summary; // from previous attempt
  const taskContext = buildTaskContext(task, cfg.repoPath, priorFeedback);

  // Select model — CLI override takes precedence, otherwise route by complexity
  const workerModel = resolveModel(task, cfg.model === DEFAULT_CONFIG.model ? null : cfg.model);
  const taskLabel = `[${task.id.slice(0, 8)}]`;
  let turnCount = 0;

  const workerConfig: WorkerConfig = {
    cwd: worktree.path,
    model: workerModel,
    maxBudgetUsd: cfg.maxBudgetPerTask,
    maxTurns: cfg.maxTurnsPerTask,
    enforceScope: cfg.enforceScope,
    ephemeral: true,
    onMessage: (message) => {
      if (message.type === "assistant") {
        turnCount++;
        log("info", `${taskLabel} Worker turn ${turnCount}`);
      }
    },
  };

  log("info", `Spawning worker in ${worktree.path} (model: ${workerModel})`);
  const startTime = Date.now();

  const workerPromise = spawnWorker(taskContext, workerConfig);
  trackWorker(workerPromise);
  const result = await workerPromise;

  const duration = Date.now() - startTime;
  updateTaskMetrics(db, task.id, {
    cost_usd: result.cost_usd,
    duration_ms: duration,
    tokens_used: result.input_tokens + result.output_tokens,
    assignee_agent_id: result.session_id,
  });

  addTaskLog(db, {
    task_id: task.id,
    stage: "implement",
    attempt: task.attempt_count + 1,
    exit_code: result.success ? 0 : 1,
    verdict: result.output?.status ?? (result.success ? "completed" : "failed"),
    feedback: result.output?.error_message ?? result.error_subtype ?? null,
    input_tokens: result.input_tokens,
    output_tokens: result.output_tokens,
    cost_usd: result.cost_usd,
    duration_ms: duration,
  });

  if (!result.success) {
    const errorDetail = result.raw_result ?? result.error_subtype ?? "unknown";
    // Check for rate limit before burning retries
    if (isRateLimitError(errorDetail)) {
      throw new Error(errorDetail);
    }
    log("warn", `Worker failed: ${errorDetail}`);
    handleWorkerFailure(db, task, errorDetail, log);
    return;
  }

  // Check for blocked status from worker (spec §6.4: blocked doesn't consume retries)
  if (result.output?.status === "blocked") {
    log("warn", `Worker reports blocked: ${result.output.blocked_reason}`);
    // Decrement attempt counter since blocked shouldn't consume retries
    db.prepare("UPDATE tasks SET attempt_count = MAX(0, attempt_count - 1) WHERE id = ?").run(task.id);
    updateTaskStatus(db, task.id, "blocked");
    updateTaskMetrics(db, task.id, {
      error_summary: result.output.blocked_reason ?? "Spec issue",
    });
    return;
  }

  if (result.output?.status === "failed") {
    log("warn", `Worker reports failure: ${result.output.error_message}`);
    handleWorkerFailure(db, task, result.output.error_message ?? "Worker reported failure", log);
    return;
  }

  // Fast verification (typecheck + lint only) — catches obvious errors quickly
  const verifyCommands = detectVerificationCommands(worktree.path);
  const fastCommands = filterByTier(verifyCommands, "fast");

  if (fastCommands.length > 0) {
    log("info", "Running fast verification (typecheck + lint)...");
    const fastResult = await runVerification(fastCommands, worktree.path);

    addTaskLog(db, {
      task_id: task.id,
      stage: "verify-fast",
      attempt: task.attempt_count + 1,
      exit_code: fastResult.passed ? 0 : 1,
      verdict: fastResult.passed ? "pass" : "fail",
      feedback: fastResult.passed ? null : formatVerificationFeedback(fastResult),
      input_tokens: null,
      output_tokens: null,
      cost_usd: null,
      duration_ms: fastResult.duration_ms,
    });

    if (!fastResult.passed) {
      const feedback = formatVerificationFeedback(fastResult);
      log("warn", `Fast verification failed:\n${feedback.slice(0, 500)}`);
      handleWorkerFailure(db, task, feedback, log);
      return;
    }
    log("info", `Fast verification passed (${formatDurationShort(fastResult.duration_ms)})`);
  }

  // Full verification (build + test) — comprehensive check before review
  if (verifyCommands.length > fastCommands.length) {
    log("info", "Running full verification (build + test)...");
    const fullResult = await runVerification(verifyCommands, worktree.path);

    addTaskLog(db, {
      task_id: task.id,
      stage: "verify-full",
      attempt: task.attempt_count + 1,
      exit_code: fullResult.passed ? 0 : 1,
      verdict: fullResult.passed ? "pass" : "fail",
      feedback: fullResult.passed ? null : formatVerificationFeedback(fullResult),
      input_tokens: null,
      output_tokens: null,
      cost_usd: null,
      duration_ms: fullResult.duration_ms,
    });

    if (!fullResult.passed) {
      // Check if failures are only from known flaky tests
      if (knownFlaky.size > 0) {
        const testStep = fullResult.steps.find((s) => s.name === "test" && !s.passed);
        if (testStep && isOnlyFlakyFailures(testStep.stdout + "\n" + testStep.stderr, knownFlaky)) {
          log("warn", "Full verification failures are all from known flaky tests — proceeding");
        } else {
          const feedback = formatVerificationFeedback(fullResult);
          log("warn", `Full verification failed:\n${feedback.slice(0, 500)}`);
          handleWorkerFailure(db, task, feedback, log);
          return;
        }
      } else {
        const feedback = formatVerificationFeedback(fullResult);
        log("warn", `Full verification failed:\n${feedback.slice(0, 500)}`);
        handleWorkerFailure(db, task, feedback, log);
        return;
      }
    }
    log("info", `Full verification passed (${formatDurationShort(fullResult.duration_ms)})`);
  }

  // Transition: in_progress -> in_review
  updateTaskStatus(db, task.id, "in_review");

  // Run LLM review
  if (cfg.runReview) {
    log("info", "Running review...");
    const diff = await getDiff(worktree.path);

    if (diff.trim().length === 0) {
      log("warn", "No diff found — skipping review");
    } else {
      const reviewConfig: ReviewConfig = {
        cwd: worktree.path,
        model: cfg.reviewModel || cfg.model,
        maxBudgetUsd: 1.0,
        maxTurns: 20,
      };

      const reviewResult = await spawnReviewer(taskContext, diff, reviewConfig);

      addTaskLog(db, {
        task_id: task.id,
        stage: "review",
        attempt: task.attempt_count + 1,
        exit_code: reviewResult.success ? 0 : 1,
        verdict: reviewResult.output?.verdict ?? (reviewResult.success ? "unknown" : "error"),
        feedback: reviewResult.output ? formatReviewFeedback(reviewResult.output) : reviewResult.raw_result,
        input_tokens: null,
        output_tokens: null,
        cost_usd: reviewResult.cost_usd,
        duration_ms: reviewResult.duration_ms,
      });

      if (reviewResult.success && reviewResult.output) {
        const review = reviewResult.output;

        if (review.verdict === "reject") {
          const feedback = formatReviewFeedback(review);
          log("warn", `Review rejected:\n${feedback.slice(0, 500)}`);
          handleWorkerFailure(db, task, `Review rejected: ${feedback}`, log);
          return;
        }

        if (review.verdict === "request_changes") {
          const criticalIssues = review.issues.filter(i => i.severity === "critical" || i.severity === "major");
          if (criticalIssues.length > 0) {
            const feedback = formatReviewFeedback(review);
            log("warn", `Review requests changes (${criticalIssues.length} critical/major issues):\n${feedback.slice(0, 500)}`);
            handleWorkerFailure(db, task, `Review: ${feedback}`, log);
            return;
          }
          // Minor/nit issues only — proceed with merge
          log("info", `Review approved with minor issues (${review.issues.length} nits)`);
        } else {
          log("info", "Review approved");
        }
      } else if (!reviewResult.success) {
        // Review failed to run — log but don't block merge
        // (verification already passed, review is a bonus gate)
        log("warn", `Review subagent failed: ${reviewResult.error_subtype ?? "unknown"} — proceeding with merge`);
      }
    }
  }

  // Transition: in_review -> in_merge_queue
  updateTaskStatus(db, task.id, "in_merge_queue");

  // Process merge
  const release = acquireMergeLock(db);
  if (!release) {
    log("warn", "Merge lock held by another process — requeueing");
    // Return to in_progress (in_merge_queue -> in_progress is valid),
    // then requeue for retry
    updateTaskStatus(db, task.id, "in_progress");
    handleWorkerFailure(db, task, "Merge lock held by another process", log);
    return;
  }

  try {
    const mergeResult = await processMerge(
      cfg.repoPath,
      worktree.path,
      branchName,
      task.title,
      { model: cfg.model, resolveConflicts: true },
    );

    if (mergeResult.ok) {
      updateTaskStatus(db, task.id, "done");
      log("info", `Task ${task.title} merged successfully`);
    } else {
      log("warn", `Merge failed (${mergeResult.reason}): ${mergeResult.details.slice(0, 300)}`);
      // Return to in_progress, then requeue through handleWorkerFailure
      // (in_merge_queue -> in_progress is valid)
      updateTaskStatus(db, task.id, "in_progress");
      handleWorkerFailure(db, task, `Merge ${mergeResult.reason}: ${mergeResult.details.slice(0, 500)}`, log);
    }
  } finally {
    release();
  }
}

/**
 * Build escalation guidance based on attempt number.
 * Each retry gets progressively stronger hints (spec §4.1 step 7).
 */
function buildEscalationHint(attempt: number, errorDetails: string): string {
  switch (attempt) {
    case 1:
      // Retry 1: just feed back the specific error
      return errorDetails;
    case 2:
      // Retry 2: suggest simplifying scope
      return [
        "ESCALATION: Previous attempt failed. Try a simpler approach.",
        "Focus on the minimum change needed. If the task has multiple parts, implement only the core requirement first.",
        "",
        "Previous error:",
        errorDetails,
      ].join("\n");
    case 3:
      // Retry 3: explicit approach hint
      return [
        "ESCALATION: Two previous attempts failed. Try a fundamentally different approach.",
        "Do NOT repeat what was tried before. Consider:",
        "- A different algorithm or data structure",
        "- Breaking the problem into smaller steps",
        "- Using existing utilities or libraries instead of writing from scratch",
        "",
        "Previous error:",
        errorDetails,
      ].join("\n");
    case 4:
      // Retry 4: enhanced context, more careful
      return [
        "ESCALATION: Three previous attempts failed. Take extra care.",
        "Before writing any code:",
        "1. Read ALL relevant files thoroughly",
        "2. Check for existing patterns in the codebase to follow",
        "3. Run the test suite first to understand what passes",
        "4. Plan your approach step by step before implementing",
        "",
        "Previous error:",
        errorDetails,
      ].join("\n");
    case 5:
      // Retry 5: last resort — suggest minimal viable change
      return [
        "ESCALATION: Four previous attempts failed. This is the final attempt.",
        "Implement the ABSOLUTE MINIMUM change that satisfies the acceptance criteria.",
        "- Do not refactor, optimize, or improve anything beyond what is strictly required",
        "- If the task has multiple acceptance criteria, prioritize correctness of the first one",
        "- If you are stuck on tests, write a simpler implementation that passes",
        "- If a dependency is causing issues, work around it",
        "",
        "Previous error:",
        errorDetails,
      ].join("\n");
    default:
      return errorDetails;
  }
}

/** Handle a worker failure with retry/escalation logic. */
function handleWorkerFailure(
  db: Database.Database,
  task: Task,
  errorDetails: string,
  log: (level: LogLevel, message: string) => void,
): void {
  const updatedTask = getTask(db, task.id)!;
  const attempt = updatedTask.attempt_count;

  // Ensure task is in in_progress before transitioning to failed.
  // This handles cases where we're called from review rejection (in_review state)
  // or other non-in_progress states.
  if (updatedTask.status === "in_review") {
    updateTaskStatus(db, task.id, "in_progress");
  }

  if (attempt >= updatedTask.max_attempts) {
    // Graceful degradation (spec §6.5): skip nice_to_have tasks instead of failing
    if (updatedTask.priority === "nice_to_have") {
      log("warn", `Task "${updatedTask.title}" exhausted retries — skipping (priority: nice_to_have)`);
      updateTaskStatus(db, task.id, "failed");
      updateTaskStatus(db, task.id, "pending");
      updateTaskStatus(db, task.id, "skipped");
      updateTaskMetrics(db, task.id, {
        error_summary: `Skipped after ${updatedTask.max_attempts} attempts (nice_to_have). Last error: ${errorDetails.slice(0, 400)}`,
      });
      return;
    }
    log("error", `Task ${task.id} exhausted all ${updatedTask.max_attempts} attempts — marking as failed`);
    updateTaskStatus(db, task.id, "failed");
    updateTaskMetrics(db, task.id, {
      error_summary: `Retries exhausted. Last error: ${errorDetails.slice(0, 500)}`,
    });
    return;
  }

  // Build escalation feedback for the next attempt
  const feedback = buildEscalationHint(attempt, errorDetails);

  updateTaskMetrics(db, task.id, {
    error_summary: feedback.slice(0, 2000),
  });

  // Return to ready for retry (in_progress -> failed -> pending -> ready)
  updateTaskStatus(db, task.id, "failed");
  updateTaskStatus(db, task.id, "pending");
  // Immediately promote back to ready since dependencies are still satisfied
  updateTaskStatus(db, task.id, "ready");

  log("info", `Task ${task.id} failed (attempt ${attempt}/${updatedTask.max_attempts}), requeueing with escalation level ${attempt}`);
}

