/**
 * Live terminal monitor for orchestrator progress.
 *
 * `conductor watch <repo>` polls the SQLite database and renders a
 * refreshing terminal display showing task progress, active workers,
 * and recent completions.
 */
import Database from "better-sqlite3";
import { getAllTasks, getTaskProgress } from "./tasks.js";
import type { Task, TaskProgress } from "./types.js";

function formatDuration(ms: number): string {
  if (ms < 1000) return `${ms}ms`;
  const s = Math.floor(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  return `${m}m${s % 60}s`;
}

function statusIcon(status: string): string {
  switch (status) {
    case "done": return "\x1b[32m[done]\x1b[0m";
    case "failed": return "\x1b[31m[FAIL]\x1b[0m";
    case "blocked": return "\x1b[33m[BLKD]\x1b[0m";
    case "in_progress": return "\x1b[36m[ >> ]\x1b[0m";
    case "in_review": return "\x1b[35m[revw]\x1b[0m";
    case "in_merge_queue": return "\x1b[35m[mrgq]\x1b[0m";
    case "ready": return "\x1b[37m[rdy ]\x1b[0m";
    case "pending": return "\x1b[90m[pend]\x1b[0m";
    case "skipped": return "\x1b[90m[skip]\x1b[0m";
    default: return `[${status}]`;
  }
}

function progressBar(ratio: number, width: number = 30): string {
  const filled = Math.round(ratio * width);
  const empty = width - filled;
  const bar = "\x1b[32m" + "█".repeat(filled) + "\x1b[90m" + "░".repeat(empty) + "\x1b[0m";
  return bar;
}

function renderFrame(db: Database.Database): string {
  const tasks = getAllTasks(db);
  const progress = getTaskProgress(db);
  const lines: string[] = [];

  // Header
  lines.push("\x1b[1m  Conductor — Live Monitor\x1b[0m");
  lines.push("");

  // Progress bar
  const ratio = progress.total > 0 ? progress.done / progress.total : 0;
  lines.push(`  ${progressBar(ratio)} ${progress.done}/${progress.total} (${(ratio * 100).toFixed(0)}%)`);
  lines.push("");

  // Status summary
  const parts: string[] = [];
  if (progress.done > 0) parts.push(`\x1b[32m${progress.done} done\x1b[0m`);
  if (progress.in_progress > 0) parts.push(`\x1b[36m${progress.in_progress} active\x1b[0m`);
  if (progress.pending > 0) parts.push(`\x1b[90m${progress.pending} pending\x1b[0m`);
  if (progress.failed > 0) parts.push(`\x1b[31m${progress.failed} failed\x1b[0m`);
  if (progress.blocked > 0) parts.push(`\x1b[33m${progress.blocked} blocked\x1b[0m`);
  lines.push(`  ${parts.join("  ")}`);
  lines.push("");

  // Cost tracking
  let totalCost = 0;
  let totalDuration = 0;
  for (const task of tasks) {
    totalCost += task.cost_usd;
    totalDuration += task.duration_ms;
  }
  lines.push(`  Cost: $${totalCost.toFixed(2)}  Worker time: ${formatDuration(totalDuration)}`);
  lines.push("");

  // Active tasks (in_progress, in_review, in_merge_queue)
  const active = tasks.filter((t) => ["in_progress", "in_review", "in_merge_queue"].includes(t.status));
  if (active.length > 0) {
    lines.push("  \x1b[1mActive:\x1b[0m");
    for (const task of active) {
      const dur = task.duration_ms > 0 ? ` ${formatDuration(task.duration_ms)}` : "";
      const attempt = task.attempt_count > 1 ? ` (attempt ${task.attempt_count})` : "";
      lines.push(`    ${statusIcon(task.status)} ${task.title}${dur}${attempt}`);
    }
    lines.push("");
  }

  // Recent completions (last 5 done/failed)
  const terminal = tasks
    .filter((t) => t.status === "done" || t.status === "failed")
    .sort((a, b) => (b.completed_at ?? b.updated_at).localeCompare(a.completed_at ?? a.updated_at))
    .slice(0, 5);

  if (terminal.length > 0) {
    lines.push("  \x1b[1mRecent:\x1b[0m");
    for (const task of terminal) {
      const cost = task.cost_usd > 0 ? ` $${task.cost_usd.toFixed(2)}` : "";
      const dur = task.duration_ms > 0 ? ` ${formatDuration(task.duration_ms)}` : "";
      lines.push(`    ${statusIcon(task.status)} ${task.title}${dur}${cost}`);
      if (task.status === "failed" && task.error_summary) {
        lines.push(`      \x1b[31m${task.error_summary.slice(0, 100)}\x1b[0m`);
      }
    }
    lines.push("");
  }

  // Pending tasks
  const pending = tasks.filter((t) => t.status === "pending" || t.status === "ready");
  if (pending.length > 0) {
    lines.push(`  \x1b[1mQueued:\x1b[0m ${pending.length} task(s)`);
    for (const task of pending.slice(0, 5)) {
      lines.push(`    ${statusIcon(task.status)} ${task.title}`);
    }
    if (pending.length > 5) {
      lines.push(`    ... and ${pending.length - 5} more`);
    }
    lines.push("");
  }

  // Check if done
  if (progress.total > 0 && progress.done + progress.failed + progress.skipped === progress.total) {
    lines.push("  \x1b[1m\x1b[32m✓ All tasks complete.\x1b[0m");
    lines.push("");
  }

  return lines.join("\n");
}

/**
 * Run the live watch loop. Clears the screen and redraws every interval.
 *
 * @param dbPath - Path to the SQLite database
 * @param intervalMs - Refresh interval (default: 2 seconds)
 * @returns A cleanup function to stop watching
 */
export function startWatch(
  dbPath: string,
  intervalMs: number = 2000,
): () => void {
  // Open DB in read-only WAL mode for safe concurrent access
  const db = new Database(dbPath, { readonly: true });
  db.pragma("journal_mode = WAL");

  let stopped = false;

  const draw = () => {
    if (stopped) return;

    const frame = renderFrame(db);
    // Clear screen and move cursor to top
    process.stdout.write("\x1b[2J\x1b[H");
    process.stdout.write(frame);
    process.stdout.write(`\x1b[90m  Refreshing every ${intervalMs / 1000}s — Ctrl+C to exit\x1b[0m\n`);
  };

  // Initial draw
  draw();
  const timer = setInterval(draw, intervalMs);

  return () => {
    stopped = true;
    clearInterval(timer);
    db.close();
  };
}

/** Render a single snapshot (non-live, for piping). */
export function renderSnapshot(dbPath: string): string {
  const db = new Database(dbPath, { readonly: true });
  db.pragma("journal_mode = WAL");
  const frame = renderFrame(db);
  db.close();
  return frame;
}
