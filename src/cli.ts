#!/usr/bin/env node
/**
 * Starling CLI.
 *
 * Usage:
 *   starling run <repo-path> --tasks <task-file.json>
 *   starling run <repo-path> --tasks <task-file.json> --db <db-path>
 */
import fs from "fs";
import path from "path";
import Database from "better-sqlite3";
import { openDatabase } from "./db/schema.js";
import { createTask, getTask, getAllTasks, getTaskLogs, getTaskProgress, updateTaskStatus, updateMaxAttempts, promotePendingToReady } from "./tasks.js";
import { insertDependency } from "./dependencies.js";
import { runOrchestrator } from "./orchestrator.js";
import { decompose } from "./planner.js";
import { initClaudeMd } from "./claudemd.js";
import { listIssues, issuesToTaskEntries } from "./github.js";
import { computeRunMetrics, getTaskMetrics, formatMetricsReport } from "./metrics.js";
import { startWatch } from "./watch.js";
import type { CreateTaskInput, Task } from "./types.js";

interface TaskFileEntry {
  title: string;
  description?: string;
  acceptance_criteria?: string[];
  priority?: "critical" | "important" | "nice_to_have";
  allowed_paths?: string[];
  max_attempts?: number;
  depends_on?: number[]; // indices of tasks in the array that this depends on
}

function requireArg(args: string[], i: number, flag: string): string {
  if (i >= args.length) {
    console.error(`Error: ${flag} requires a value`);
    process.exit(1);
  }
  return args[i];
}

function usage(): never {
  console.log(`
Starling — Agent orchestrator for coding projects

Commands:
  starling run <repo-path> --tasks <file> [options]
  starling resume <repo-path> [--db <path>] [options]
  starling plan <repo-path> --goal <description> [options]
  starling status <repo-path> [--db <path>] [--verbose]
  starling metrics <repo-path> [--db <path>]
  starling watch <repo-path> [--db <path>] [--interval <seconds>]
  starling import <repo-path> [--label <label>] [--limit <n>] [--output <file>]
  starling init <repo-path> [--force]

Run Options:
  --tasks <file>       JSON file with task definitions (required)
  --db <path>          SQLite database path (default: <repo>/.starling/starling.db)
  --model <model>      Worker model (default: auto-routed by task complexity)
  --budget <usd>       Max budget per task in USD (default: 5.0)
  --max-turns <n>      Max turns per worker (default: 100)
  --max-iterations <n> Max orchestrator iterations (default: 50)
  --no-recovery        Skip crash recovery on startup
  --no-scope           Don't enforce scope constraints
  --no-review          Skip LLM review before merge
  --concurrency <n>    Max parallel workers (default: 1)
  --detect-flaky       Run flaky test detection during baseline (slower startup)
  --no-watchdog        Disable periodic watchdog agent

Resume Options:
  --extra-retries <n>  Add N extra retries to exhausted tasks (default: 0)
  (also accepts all Run Options above)

Plan Options:
  --goal <description> High-level goal to decompose (required)
  --context <text>     Additional context for the planner
  --from-issues        Use open GitHub issues as additional context
  --output <file>      Output file for generated tasks (default: stdout)
  --model <model>      Planner model (default: claude-opus-4-6)
  --budget <usd>       Max budget for planning (default: 2.0)
  --run                Immediately run the generated tasks after planning
`);
  process.exit(1);
}

function parseArgs(argv: string[]): {
  repoPath: string;
  tasksFile: string;
  dbPath: string;
  model: string;
  budget: number;
  maxTurns: number;
  maxIterations: number;
  runRecovery: boolean;
  enforceScope: boolean;
  runReview: boolean;
  concurrency: number;
  detectFlaky: boolean;
  watchdog: boolean;
} {
  const args = argv.slice(2);

  if (args.length < 1 || args[0] !== "run") {
    usage();
  }

  if (args.length < 2) {
    console.error("Error: <repo-path> is required");
    usage();
  }

  const repoPath = path.resolve(args[1]);
  let tasksFile = "";
  let dbPath = "";
  let model = "claude-sonnet-4-6";
  let budget = 5.0;
  let maxTurns = 100;
  let maxIterations = 50;
  let runRecovery = true;
  let enforceScope = true;
  let runReview = true;
  let concurrency = 1;
  let detectFlaky = false;
  let watchdog = true;

  for (let i = 2; i < args.length; i++) {
    switch (args[i]) {
      case "--tasks":
        tasksFile = requireArg(args, ++i, "--tasks");
        break;
      case "--db":
        dbPath = requireArg(args, ++i, "--db");
        break;
      case "--model":
        model = requireArg(args, ++i, "--model");
        break;
      case "--budget":
        budget = parseFloat(requireArg(args, ++i, "--budget"));
        break;
      case "--max-turns":
        maxTurns = parseInt(requireArg(args, ++i, "--max-turns"), 10);
        break;
      case "--max-iterations":
        maxIterations = parseInt(requireArg(args, ++i, "--max-iterations"), 10);
        break;
      case "--no-recovery":
        runRecovery = false;
        break;
      case "--no-scope":
        enforceScope = false;
        break;
      case "--no-review":
        runReview = false;
        break;
      case "--concurrency":
        concurrency = parseInt(requireArg(args, ++i, "--concurrency"), 10);
        break;
      case "--detect-flaky":
        detectFlaky = true;
        break;
      case "--no-watchdog":
        watchdog = false;
        break;
      default:
        console.error(`Unknown option: ${args[i]}`);
        usage();
    }
  }

  if (!tasksFile) {
    console.error("Error: --tasks <file> is required");
    usage();
  }

  if (!dbPath) {
    const starlingDir = path.join(repoPath, ".starling");
    fs.mkdirSync(starlingDir, { recursive: true });
    dbPath = path.join(starlingDir, "starling.db");
  }

  return {
    repoPath,
    tasksFile: path.resolve(tasksFile),
    dbPath,
    model,
    budget,
    maxTurns,
    maxIterations,
    runRecovery,
    enforceScope,
    runReview,
    concurrency,
    detectFlaky,
    watchdog,
  };
}

function formatDuration(ms: number): string {
  if (ms < 1000) return `${ms}ms`;
  const seconds = Math.floor(ms / 1000);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  const remaining = seconds % 60;
  return `${minutes}m${remaining}s`;
}

function statusIcon(status: string): string {
  switch (status) {
    case "done": return "[done]";
    case "failed": return "[FAIL]";
    case "blocked": return "[BLKD]";
    default: return `[${status}]`;
  }
}

function printSummary(db: Database.Database, taskIds: string[], totalDuration: number): void {
  console.log();
  console.log("=".repeat(70));
  console.log("  SUMMARY");
  console.log("=".repeat(70));

  let totalCost = 0;
  let done = 0;
  let failed = 0;

  for (const id of taskIds) {
    const task = getTask(db, id);
    if (!task) continue;

    const icon = statusIcon(task.status);
    const cost = task.cost_usd > 0 ? `$${task.cost_usd.toFixed(2)}` : "-";
    const dur = task.duration_ms > 0 ? formatDuration(task.duration_ms) : "-";
    const attempts = task.attempt_count > 1 ? ` (${task.attempt_count} attempts)` : "";
    console.log(`  ${icon} ${task.title}  ${dur}  ${cost}${attempts}`);

    if (task.status === "failed" && task.error_summary) {
      console.log(`         Error: ${task.error_summary.slice(0, 100)}`);
    }

    totalCost += task.cost_usd;
    if (task.status === "done") done++;
    if (task.status === "failed") failed++;
  }

  console.log("-".repeat(70));
  console.log(`  ${done}/${taskIds.length} completed, ${failed} failed`);
  console.log(`  Total cost: $${totalCost.toFixed(2)}  Total time: ${formatDuration(totalDuration)}`);
  console.log("=".repeat(70));
}

async function runPlan(argv: string[]): Promise<void> {
  const args = argv.slice(2); // skip "plan" and <repo-path>
  if (args.length < 2) {
    console.error("Error: <repo-path> is required");
    usage();
  }

  const repoPath = path.resolve(args[1]);
  let goal = "";
  let context = "";
  let fromIssues = false;
  let outputFile = "";
  let model = "claude-opus-4-6";
  let budget = 2.0;
  let runAfter = false;

  for (let i = 2; i < args.length; i++) {
    switch (args[i]) {
      case "--goal": goal = requireArg(args, ++i, "--goal"); break;
      case "--context": context = requireArg(args, ++i, "--context"); break;
      case "--from-issues": fromIssues = true; break;
      case "--output": outputFile = requireArg(args, ++i, "--output"); break;
      case "--model": model = requireArg(args, ++i, "--model"); break;
      case "--budget": budget = parseFloat(requireArg(args, ++i, "--budget")); break;
      case "--run": runAfter = true; break;
      default:
        console.error(`Unknown plan option: ${args[i]}`);
        usage();
    }
  }

  if (!goal) {
    console.error("Error: --goal <description> is required");
    usage();
  }

  if (!fs.existsSync(repoPath)) {
    console.error(`Error: Repository path does not exist: ${repoPath}`);
    process.exit(1);
  }

  // Optionally pull GitHub issues as additional context
  if (fromIssues) {
    try {
      const issues = await listIssues(repoPath, 20);
      if (issues.length > 0) {
        const issueContext = issues
          .map((i) => `- #${i.number}: ${i.title}${i.body ? ` — ${i.body.slice(0, 200)}` : ""}`)
          .join("\n");
        context = context
          ? `${context}\n\nOpen GitHub Issues:\n${issueContext}`
          : `Open GitHub Issues:\n${issueContext}`;
        console.log(`[starling] Loaded ${issues.length} GitHub issues as context`);
      }
    } catch (err: any) {
      console.log(`[starling] Could not load GitHub issues: ${err.message}`);
    }
  }

  console.log(`[starling] Planning tasks for: ${repoPath}`);
  console.log(`[starling] Goal: ${goal.slice(0, 100)}${goal.length > 100 ? "..." : ""}`);
  console.log(`[starling] Model: ${model}`);
  console.log(`[starling] Budget: $${budget}`);
  console.log();

  const result = await decompose(goal, { cwd: repoPath, model, maxBudgetUsd: budget }, context || undefined);

  if (!result.success) {
    console.error(`[starling] Planning failed: ${result.raw_result?.slice(0, 500) ?? "unknown error"}`);
    process.exit(1);
  }

  console.log(`[starling] Decomposed into ${result.tasks.length} tasks ($${result.cost_usd.toFixed(2)}, ${formatDuration(result.duration_ms)})`);
  if (result.reasoning) {
    console.log(`[starling] Strategy: ${result.reasoning}`);
  }
  console.log();

  // Display tasks
  for (let i = 0; i < result.tasks.length; i++) {
    const t = result.tasks[i];
    const deps = t.depends_on.length > 0 ? ` (depends on: ${t.depends_on.join(", ")})` : "";
    console.log(`  ${i}. [${t.priority}] ${t.title}${deps}`);
    console.log(`     ${t.description.slice(0, 120)}${t.description.length > 120 ? "..." : ""}`);
    console.log(`     Scope: ${t.allowed_paths.join(", ")}`);
    console.log(`     Criteria: ${t.acceptance_criteria.length}`);
    console.log();
  }

  // Save to file
  const tasksJson = JSON.stringify(result.tasks, null, 2);
  if (outputFile) {
    fs.writeFileSync(outputFile, tasksJson);
    console.log(`[starling] Tasks written to: ${outputFile}`);
  } else if (!runAfter) {
    // Print to stdout if not running immediately
    console.log("--- Generated tasks.json ---");
    console.log(tasksJson);
  }

  // If --run, immediately execute
  if (runAfter) {
    const tmpFile = path.join(repoPath, ".starling", "planned-tasks.json");
    fs.mkdirSync(path.dirname(tmpFile), { recursive: true });
    fs.writeFileSync(tmpFile, tasksJson);
    console.log(`[starling] Running planned tasks...`);
    console.log();
    // Re-invoke as run command
    await runCommand(repoPath, tmpFile, {});
  }
}

async function runCommand(
  repoPath: string,
  tasksFile: string,
  overrides: {
    dbPath?: string;
    model?: string;
    budget?: number;
    maxTurns?: number;
    maxIterations?: number;
    runRecovery?: boolean;
    enforceScope?: boolean;
    runReview?: boolean;
    concurrency?: number;
    detectFlaky?: boolean;
    watchdog?: boolean;
  },
): Promise<void> {
  const dbPath = overrides.dbPath ?? path.join(repoPath, ".starling", "starling.db");
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });

  // Read tasks
  const tasksJson = JSON.parse(fs.readFileSync(tasksFile, "utf-8")) as TaskFileEntry[];
  if (!Array.isArray(tasksJson) || tasksJson.length === 0) {
    console.error("Error: Tasks file must contain a non-empty JSON array");
    process.exit(1);
  }

  const db = openDatabase(dbPath);

  const model = overrides.model ?? "claude-sonnet-4-6";
  const budget = overrides.budget ?? 5.0;

  console.log(`[starling] Repository: ${repoPath}`);
  console.log(`[starling] Database: ${dbPath}`);
  console.log(`[starling] Tasks: ${tasksJson.length}`);
  console.log(`[starling] Model: ${model}`);
  console.log(`[starling] Budget per task: $${budget}`);
  console.log();

  // Create tasks in the database
  const createdIds: string[] = [];
  for (const entry of tasksJson) {
    const input: CreateTaskInput = {
      title: entry.title,
      description: entry.description,
      acceptance_criteria: entry.acceptance_criteria,
      priority: entry.priority,
      allowed_paths: entry.allowed_paths,
      max_attempts: entry.max_attempts,
    };
    const task = createTask(db, input);
    createdIds.push(task.id);
    console.log(`  Created task: ${task.title} [${task.id.slice(0, 8)}]`);
  }

  // Set up dependencies
  for (let i = 0; i < tasksJson.length; i++) {
    const deps = tasksJson[i].depends_on;
    if (deps) {
      for (const depIdx of deps) {
        if (depIdx >= 0 && depIdx < createdIds.length) {
          insertDependency(db, createdIds[i], createdIds[depIdx]);
        }
      }
    }
  }

  console.log();

  // Run orchestrator with automatic rotation (spec §6.2).
  // When the orchestrator hits rotation limits, restart with fresh context.
  const startTime = Date.now();
  let rotation = 0;
  let exitReason: string;
  do {
    rotation++;
    if (rotation > 1) {
      console.log(`[starling] Rotating orchestrator (session ${rotation})...`);
    }
    exitReason = await runOrchestrator(db, {
      repoPath,
      dbPath,
      model,
      maxBudgetPerTask: budget,
      maxTurnsPerTask: overrides.maxTurns ?? 100,
      maxIterations: overrides.maxIterations ?? 50,
      runRecovery: rotation === 1 ? (overrides.runRecovery ?? true) : false,
      enforceScope: overrides.enforceScope ?? true,
      runReview: overrides.runReview ?? true,
      maxConcurrency: overrides.concurrency ?? 1,
      detectFlaky: overrides.detectFlaky ?? false,
      watchdogInterval: (overrides.watchdog ?? true) ? undefined : 0,
    });
  } while (exitReason === "rotation_needed");
  const totalDuration = Date.now() - startTime;

  printSummary(db, createdIds, totalDuration);
  db.close();
}

async function runStatus(argv: string[]): Promise<void> {
  const args = argv.slice(2);
  if (args.length < 2) {
    console.error("Error: <repo-path> is required");
    usage();
  }

  const repoPath = path.resolve(args[1]);
  let dbPath = "";
  let verbose = false;

  for (let i = 2; i < args.length; i++) {
    switch (args[i]) {
      case "--db": dbPath = requireArg(args, ++i, "--db"); break;
      case "--verbose": case "-v": verbose = true; break;
    }
  }

  if (!dbPath) {
    dbPath = path.join(repoPath, ".starling", "starling.db");
  }

  if (!fs.existsSync(dbPath)) {
    console.error(`No starling database found at ${dbPath}`);
    console.error("Run 'starling run' first to create the database.");
    process.exit(1);
  }

  const db = openDatabase(dbPath);
  const tasks = getAllTasks(db);
  const progress = getTaskProgress(db);

  console.log(`[starling] Status for: ${repoPath}`);
  console.log(`[starling] Database: ${dbPath}`);
  console.log();

  // Progress bar
  const barWidth = 40;
  const doneRatio = progress.total > 0 ? progress.done / progress.total : 0;
  const filled = Math.round(doneRatio * barWidth);
  const bar = "#".repeat(filled) + "-".repeat(barWidth - filled);
  console.log(`  Progress: [${bar}] ${progress.done}/${progress.total}`);
  console.log(`  Done: ${progress.done}  Failed: ${progress.failed}  Blocked: ${progress.blocked}  Pending: ${progress.pending}  In-flight: ${progress.in_progress}`);
  console.log();

  // Task list — use cumulative cost/duration from task_logs for accuracy
  // (task-level cost_usd only stores the latest attempt, not the sum)
  let totalCost = 0;
  let totalDuration = 0;

  for (const task of tasks) {
    const icon = statusIcon(task.status);
    const logs = getTaskLogs(db, task.id);
    const cumulCost = logs.reduce((sum, l) => sum + (l.cost_usd ?? 0), 0);
    const cumulDur = logs.reduce((sum, l) => sum + (l.duration_ms ?? 0), 0);
    const cost = cumulCost > 0 ? `$${cumulCost.toFixed(2)}` : "";
    const dur = cumulDur > 0 ? formatDuration(cumulDur) : "";
    const attempts = task.attempt_count > 1 ? ` (${task.attempt_count} attempts)` : "";
    console.log(`  ${icon} ${task.title}  ${dur}  ${cost}${attempts}`);

    if (task.error_summary && task.status !== "done") {
      console.log(`         ${task.error_summary.slice(0, 120)}`);
    }

    if (verbose) {
      for (const log of logs) {
        const logCost = log.cost_usd ? ` $${log.cost_usd.toFixed(2)}` : "";
        const logDur = log.duration_ms ? ` ${formatDuration(log.duration_ms)}` : "";
        console.log(`         [${log.stage}] attempt ${log.attempt}: ${log.verdict ?? "?"}${logDur}${logCost}`);
        if (log.feedback) {
          console.log(`           ${log.feedback.slice(0, 150)}`);
        }
      }
    }

    totalCost += cumulCost;
    totalDuration += cumulDur;
  }

  console.log();
  console.log(`  Total cost: $${totalCost.toFixed(2)}  Total worker time: ${formatDuration(totalDuration)}`);

  db.close();
}

function runMetricsCommand(argv: string[]): void {
  const args = argv.slice(2);
  if (args.length < 2) {
    console.error("Error: <repo-path> is required");
    usage();
  }

  const repoPath = path.resolve(args[1]);
  let dbPath = "";

  for (let i = 2; i < args.length; i++) {
    if (args[i] === "--db") dbPath = requireArg(args, ++i, "--db");
  }

  if (!dbPath) {
    dbPath = path.join(repoPath, ".starling", "starling.db");
  }

  if (!fs.existsSync(dbPath)) {
    console.error(`No starling database found at ${dbPath}`);
    process.exit(1);
  }

  const db = openDatabase(dbPath);
  const metrics = computeRunMetrics(db);
  console.log(formatMetricsReport(metrics));

  // Per-task breakdown
  const taskMetrics = getTaskMetrics(db);
  if (taskMetrics.length > 0) {
    console.log("--- Per-Task Breakdown ---");
    console.log("");
    for (const t of taskMetrics) {
      const cost = t.cost_usd > 0 ? `$${t.cost_usd.toFixed(2)}` : "-";
      const dur = t.duration_ms > 0 ? formatDuration(t.duration_ms) : "-";
      const review = t.final_review_verdict ? ` review:${t.final_review_verdict}` : "";
      const retries = t.attempts > 1 ? ` (${t.attempts} attempts)` : "";
      console.log(`  [${t.status}] ${t.title}  ${dur}  ${cost}${retries}${review}`);
    }
    console.log("");
  }

  db.close();
}

async function runResume(argv: string[]): Promise<void> {
  const args = argv.slice(2);
  if (args.length < 2) {
    console.error("Error: <repo-path> is required");
    usage();
  }

  const repoPath = path.resolve(args[1]);
  let dbPath = "";
  let model = "claude-sonnet-4-6";
  let budget = 5.0;
  let maxTurns = 100;
  let maxIterations = 50;
  let enforceScope = true;
  let runReview = true;
  let concurrency = 1;
  let detectFlaky = false;
  let watchdog = true;
  let extraRetries = 0;

  for (let i = 2; i < args.length; i++) {
    switch (args[i]) {
      case "--db": dbPath = requireArg(args, ++i, "--db"); break;
      case "--model": model = requireArg(args, ++i, "--model"); break;
      case "--budget": budget = parseFloat(requireArg(args, ++i, "--budget")); break;
      case "--max-turns": maxTurns = parseInt(requireArg(args, ++i, "--max-turns"), 10); break;
      case "--max-iterations": maxIterations = parseInt(requireArg(args, ++i, "--max-iterations"), 10); break;
      case "--no-scope": enforceScope = false; break;
      case "--no-review": runReview = false; break;
      case "--concurrency": concurrency = parseInt(requireArg(args, ++i, "--concurrency"), 10); break;
      case "--detect-flaky": detectFlaky = true; break;
      case "--no-watchdog": watchdog = false; break;
      case "--extra-retries": extraRetries = parseInt(requireArg(args, ++i, "--extra-retries"), 10); break;
    }
  }

  if (!dbPath) {
    dbPath = path.join(repoPath, ".starling", "starling.db");
  }

  if (!fs.existsSync(dbPath)) {
    console.error(`No starling database found at ${dbPath}`);
    console.error("Run 'starling run' first to create tasks.");
    process.exit(1);
  }

  if (!fs.existsSync(repoPath)) {
    console.error(`Error: Repository path does not exist: ${repoPath}`);
    process.exit(1);
  }

  const db = openDatabase(dbPath);
  const progress = getTaskProgress(db);

  console.log(`[starling] Resuming: ${repoPath}`);
  console.log(`[starling] Database: ${dbPath}`);
  console.log(`[starling] Existing tasks: ${progress.total} (${progress.done} done, ${progress.failed} failed, ${progress.pending + progress.in_progress} remaining)`);
  console.log(`[starling] Model: ${model}`);
  console.log();

  // Reset failed tasks to pending so they can be retried
  // Note: tasks in in_progress/in_review/in_merge_queue are handled by
  // crash recovery (recoverStalledTasks) which always runs on resume.
  const failedTasks = getAllTasks(db).filter((t) => t.status === "failed");
  for (const task of failedTasks) {
    if (task.attempt_count < task.max_attempts) {
      updateTaskStatus(db, task.id, "pending");
      console.log(`  Re-queued: ${task.title} (${task.attempt_count}/${task.max_attempts} attempts used)`);
    } else if (extraRetries > 0) {
      const newMax = task.max_attempts + extraRetries;
      updateMaxAttempts(db, task.id, newMax);
      updateTaskStatus(db, task.id, "pending");
      console.log(`  Re-queued: ${task.title} (${task.attempt_count}/${newMax} attempts — added ${extraRetries} extra retries)`);
    } else {
      console.log(`  Exhausted: ${task.title} (${task.max_attempts}/${task.max_attempts} attempts — cannot retry)`);
    }
  }

  // Promote any newly eligible tasks
  promotePendingToReady(db);

  const startTime = Date.now();
  let rotation = 0;
  let exitReason: string;
  do {
    rotation++;
    if (rotation > 1) {
      console.log(`[starling] Rotating orchestrator (session ${rotation})...`);
    }
    exitReason = await runOrchestrator(db, {
      repoPath,
      dbPath,
      model,
      maxBudgetPerTask: budget,
      maxTurnsPerTask: maxTurns,
      maxIterations: maxIterations,
      runRecovery: rotation === 1,
      enforceScope,
      runReview,
      maxConcurrency: concurrency,
      detectFlaky,
      watchdogInterval: watchdog ? undefined : 0,
    });
  } while (exitReason === "rotation_needed");
  const totalDuration = Date.now() - startTime;

  const allTasks = getAllTasks(db);
  printSummary(db, allTasks.map((t) => t.id), totalDuration);
  db.close();
}

async function runImport(argv: string[]): Promise<void> {
  const args = argv.slice(2);
  if (args.length < 2) {
    console.error("Error: <repo-path> is required");
    usage();
  }

  const repoPath = path.resolve(args[1]);
  let labels: string[] = [];
  let limit = 30;
  let outputFile = "";

  for (let i = 2; i < args.length; i++) {
    switch (args[i]) {
      case "--label": labels.push(requireArg(args, ++i, "--label")); break;
      case "--limit": limit = parseInt(requireArg(args, ++i, "--limit"), 10); break;
      case "--output": outputFile = requireArg(args, ++i, "--output"); break;
    }
  }

  console.log(`[starling] Importing issues from: ${repoPath}`);
  if (labels.length > 0) {
    console.log(`[starling] Filtering by labels: ${labels.join(", ")}`);
  }

  const issues = await listIssues(repoPath, limit, labels.length > 0 ? labels : undefined);
  if (issues.length === 0) {
    console.log("[starling] No open issues found.");
    return;
  }

  console.log(`[starling] Found ${issues.length} issue(s)`);
  const tasks = issuesToTaskEntries(issues);

  for (const task of tasks) {
    console.log(`  [${task.priority}] ${task.title}`);
  }
  console.log();

  const tasksJson = JSON.stringify(tasks, null, 2);
  if (outputFile) {
    fs.writeFileSync(outputFile, tasksJson);
    console.log(`[starling] Tasks written to: ${outputFile}`);
    console.log(`[starling] Run: starling run ${repoPath} --tasks ${outputFile}`);
  } else {
    console.log("--- Generated tasks.json ---");
    console.log(tasksJson);
  }
}

function runWatch(argv: string[]): void {
  const args = argv.slice(2);
  if (args.length < 2) {
    console.error("Error: <repo-path> is required");
    usage();
  }

  const repoPath = path.resolve(args[1]);
  let dbPath = "";
  let interval = 2;

  for (let i = 2; i < args.length; i++) {
    switch (args[i]) {
      case "--db": dbPath = requireArg(args, ++i, "--db"); break;
      case "--interval": interval = parseFloat(requireArg(args, ++i, "--interval")); break;
    }
  }

  if (!dbPath) {
    dbPath = path.join(repoPath, ".starling", "starling.db");
  }

  if (!fs.existsSync(dbPath)) {
    console.error(`No starling database found at ${dbPath}`);
    console.error("Run 'starling run' first, then watch in another terminal.");
    process.exit(1);
  }

  const stop = startWatch(dbPath, interval * 1000);

  // Stop on Ctrl+C
  process.on("SIGINT", () => {
    stop();
    process.exit(0);
  });
}

function runInit(argv: string[]): void {
  const args = argv.slice(2);
  if (args.length < 2) {
    console.error("Error: <repo-path> is required");
    usage();
  }

  const repoPath = path.resolve(args[1]);
  const force = args.includes("--force");

  if (!fs.existsSync(repoPath)) {
    console.error(`Error: Repository path does not exist: ${repoPath}`);
    process.exit(1);
  }

  const result = initClaudeMd(repoPath, force);
  if (result) {
    console.log(`[starling] Generated CLAUDE.md at: ${result}`);
  } else {
    console.log("[starling] CLAUDE.md already exists. Use --force to overwrite.");
  }
}

async function main(): Promise<void> {
  const command = process.argv[2];

  if (command === "resume") {
    await runResume(process.argv);
    return;
  }

  if (command === "plan") {
    await runPlan(process.argv);
    return;
  }

  if (command === "status") {
    await runStatus(process.argv);
    return;
  }

  if (command === "metrics") {
    runMetricsCommand(process.argv);
    return;
  }

  if (command === "watch") {
    runWatch(process.argv);
    return;
  }

  if (command === "import") {
    await runImport(process.argv);
    return;
  }

  if (command === "init") {
    runInit(process.argv);
    return;
  }

  if (command !== "run") {
    usage();
  }

  const opts = parseArgs(process.argv);

  if (!fs.existsSync(opts.repoPath)) {
    console.error(`Error: Repository path does not exist: ${opts.repoPath}`);
    process.exit(1);
  }
  if (!fs.existsSync(opts.tasksFile)) {
    console.error(`Error: Tasks file does not exist: ${opts.tasksFile}`);
    process.exit(1);
  }

  await runCommand(opts.repoPath, opts.tasksFile, {
    dbPath: opts.dbPath,
    model: opts.model,
    budget: opts.budget,
    maxTurns: opts.maxTurns,
    maxIterations: opts.maxIterations,
    runRecovery: opts.runRecovery,
    enforceScope: opts.enforceScope,
    runReview: opts.runReview,
    concurrency: opts.concurrency,
    detectFlaky: opts.detectFlaky,
    watchdog: opts.watchdog,
  });
}

main().catch((err) => {
  console.error(`Fatal error: ${err.message}`);
  process.exit(1);
});
