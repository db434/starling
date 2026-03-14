#!/usr/bin/env node
/**
 * Conductor CLI.
 *
 * Usage:
 *   conductor run <repo-path> --tasks <task-file.json>
 *   conductor run <repo-path> --tasks <task-file.json> --db <db-path>
 */
import fs from "fs";
import path from "path";
import Database from "better-sqlite3";
import { openDatabase } from "./db/schema.js";
import { createTask, getTask } from "./tasks.js";
import { insertDependency } from "./dependencies.js";
import { runOrchestrator } from "./orchestrator.js";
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

function usage(): never {
  console.log(`
Conductor — Agent orchestrator for coding projects

Usage:
  conductor run <repo-path> --tasks <task-file.json> [options]

Options:
  --tasks <file>       JSON file with task definitions (required)
  --db <path>          SQLite database path (default: <repo>/.conductor/conductor.db)
  --model <model>      Worker model (default: claude-sonnet-4-6)
  --budget <usd>       Max budget per task in USD (default: 5.0)
  --max-turns <n>      Max turns per worker (default: 100)
  --max-iterations <n> Max orchestrator iterations (default: 50)
  --no-recovery        Skip crash recovery on startup
  --no-scope           Don't enforce scope constraints
  --no-review          Skip LLM review before merge
  --concurrency <n>    Max parallel workers (default: 1)

Task file format (JSON array):
  [
    {
      "title": "Task title",
      "description": "What to do",
      "acceptance_criteria": ["criterion 1", "criterion 2"],
      "priority": "important",
      "allowed_paths": ["src/auth/"],
      "depends_on": [0]  // index of task this depends on
    }
  ]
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

  for (let i = 2; i < args.length; i++) {
    switch (args[i]) {
      case "--tasks":
        tasksFile = args[++i];
        break;
      case "--db":
        dbPath = args[++i];
        break;
      case "--model":
        model = args[++i];
        break;
      case "--budget":
        budget = parseFloat(args[++i]);
        break;
      case "--max-turns":
        maxTurns = parseInt(args[++i], 10);
        break;
      case "--max-iterations":
        maxIterations = parseInt(args[++i], 10);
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
        concurrency = parseInt(args[++i], 10);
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
    const conductorDir = path.join(repoPath, ".conductor");
    fs.mkdirSync(conductorDir, { recursive: true });
    dbPath = path.join(conductorDir, "conductor.db");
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

async function main(): Promise<void> {
  const opts = parseArgs(process.argv);

  // Validate inputs
  if (!fs.existsSync(opts.repoPath)) {
    console.error(`Error: Repository path does not exist: ${opts.repoPath}`);
    process.exit(1);
  }
  if (!fs.existsSync(opts.tasksFile)) {
    console.error(`Error: Tasks file does not exist: ${opts.tasksFile}`);
    process.exit(1);
  }

  // Read tasks
  const tasksJson = JSON.parse(fs.readFileSync(opts.tasksFile, "utf-8")) as TaskFileEntry[];
  if (!Array.isArray(tasksJson) || tasksJson.length === 0) {
    console.error("Error: Tasks file must contain a non-empty JSON array");
    process.exit(1);
  }

  // Open database
  const db = openDatabase(opts.dbPath);

  console.log(`[conductor] Repository: ${opts.repoPath}`);
  console.log(`[conductor] Database: ${opts.dbPath}`);
  console.log(`[conductor] Tasks: ${tasksJson.length}`);
  console.log(`[conductor] Model: ${opts.model}`);
  console.log(`[conductor] Budget per task: $${opts.budget}`);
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

  // Run orchestrator
  const startTime = Date.now();
  await runOrchestrator(db, {
    repoPath: opts.repoPath,
    dbPath: opts.dbPath,
    model: opts.model,
    maxBudgetPerTask: opts.budget,
    maxTurnsPerTask: opts.maxTurns,
    maxIterations: opts.maxIterations,
    runRecovery: opts.runRecovery,
    enforceScope: opts.enforceScope,
    runReview: opts.runReview,
    maxConcurrency: opts.concurrency,
  });
  const totalDuration = Date.now() - startTime;

  // Print summary
  printSummary(db, createdIds, totalDuration);

  db.close();
}

main().catch((err) => {
  console.error(`Fatal error: ${err.message}`);
  process.exit(1);
});
