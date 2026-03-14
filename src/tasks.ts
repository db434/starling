import Database from "better-sqlite3";
import { v4 as uuidv4 } from "uuid";
import { isValidTransition } from "./task-states.js";
import type { Task, CreateTaskInput, TaskLog, TaskProgress } from "./types.js";
import type { TaskStatus } from "./task-states.js";

// SQLite stores JSON arrays as strings; parse them on read
function rowToTask(row: any): Task {
  return {
    ...row,
    acceptance_criteria: row.acceptance_criteria
      ? JSON.parse(row.acceptance_criteria)
      : null,
    allowed_paths: row.allowed_paths ? JSON.parse(row.allowed_paths) : null,
  };
}

export function createTask(
  db: Database.Database,
  input: CreateTaskInput,
): Task {
  const id = uuidv4();
  db.prepare(
    `INSERT INTO tasks (id, parent_id, title, description, acceptance_criteria, priority, allowed_paths, max_attempts)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    input.parent_id ?? null,
    input.title,
    input.description ?? null,
    input.acceptance_criteria ? JSON.stringify(input.acceptance_criteria) : null,
    input.priority ?? "important",
    input.allowed_paths ? JSON.stringify(input.allowed_paths) : null,
    input.max_attempts ?? 5,
  );
  return getTask(db, id)!;
}

export function getTask(
  db: Database.Database,
  id: string,
): Task | null {
  const row = db.prepare("SELECT * FROM tasks WHERE id = ?").get(id);
  return row ? rowToTask(row) : null;
}

export function updateTaskStatus(
  db: Database.Database,
  id: string,
  newStatus: TaskStatus,
): Task {
  const task = getTask(db, id);
  if (!task) throw new Error(`Task not found: ${id}`);
  if (!isValidTransition(task.status, newStatus)) {
    throw new Error(
      `Invalid transition: ${task.status} -> ${newStatus} for task ${id}`,
    );
  }

  const completedAt =
    newStatus === "done" ? new Date().toISOString() : task.completed_at;

  db.prepare(
    `UPDATE tasks SET status = ?, updated_at = CURRENT_TIMESTAMP, completed_at = ? WHERE id = ?`,
  ).run(newStatus, completedAt, id);

  return getTask(db, id)!;
}

export function incrementAttempt(db: Database.Database, id: string): Task {
  db.prepare(
    `UPDATE tasks SET attempt_count = attempt_count + 1, updated_at = CURRENT_TIMESTAMP WHERE id = ?`,
  ).run(id);
  return getTask(db, id)!;
}

const METRICS_COLUMNS = new Set([
  "tokens_used",
  "cost_usd",
  "duration_ms",
  "error_summary",
  "worktree_path",
  "branch_name",
  "commit_sha",
  "assignee_agent_id",
]);

export function updateTaskMetrics(
  db: Database.Database,
  id: string,
  metrics: {
    tokens_used?: number;
    cost_usd?: number;
    duration_ms?: number;
    error_summary?: string | null;
    worktree_path?: string | null;
    branch_name?: string | null;
    commit_sha?: string | null;
    assignee_agent_id?: string | null;
  },
): void {
  const sets: string[] = [];
  const values: any[] = [];

  for (const [key, value] of Object.entries(metrics)) {
    if (value !== undefined) {
      if (!METRICS_COLUMNS.has(key)) {
        throw new Error(`Invalid metrics column: ${key}`);
      }
      sets.push(`${key} = ?`);
      values.push(value);
    }
  }

  if (sets.length === 0) return;

  sets.push("updated_at = CURRENT_TIMESTAMP");
  values.push(id);

  db.prepare(`UPDATE tasks SET ${sets.join(", ")} WHERE id = ?`).run(...values);
}

export function updateMaxAttempts(
  db: Database.Database,
  id: string,
  maxAttempts: number,
): void {
  db.prepare(
    "UPDATE tasks SET max_attempts = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?",
  ).run(maxAttempts, id);
}

export function getReadyTasks(db: Database.Database): Task[] {
  const rows = db
    .prepare(
      `SELECT t.* FROM tasks t
     WHERE t.status = 'ready'
       AND NOT EXISTS (
         SELECT 1 FROM task_dependencies d
         JOIN tasks dep ON dep.id = d.depends_on_id
         WHERE d.task_id = t.id AND dep.status NOT IN ('done', 'skipped')
       )
     ORDER BY
       CASE t.priority
         WHEN 'critical' THEN 0
         WHEN 'important' THEN 1
         WHEN 'nice_to_have' THEN 2
       END,
       t.created_at ASC`,
    )
    .all();
  return rows.map(rowToTask);
}

export function promotePendingToReady(db: Database.Database): number {
  // Move pending tasks to ready when all their dependencies are done or skipped
  const result = db.prepare(
    `UPDATE tasks SET status = 'ready', updated_at = CURRENT_TIMESTAMP
     WHERE status = 'pending'
       AND NOT EXISTS (
         SELECT 1 FROM task_dependencies d
         JOIN tasks dep ON dep.id = d.depends_on_id
         WHERE d.task_id = tasks.id AND dep.status NOT IN ('done', 'skipped')
       )`,
  ).run();
  return result.changes;
}

/**
 * Complete blocked parent tasks whose children are all done/skipped.
 * Called after promotePendingToReady to handle auto-decomposed tasks.
 * Uses direct DB update because the parent has no work of its own —
 * it was decomposed into children and is just a grouping node.
 */
export function completeParentsWithAllChildrenDone(db: Database.Database): number {
  const result = db.prepare(
    `UPDATE tasks SET status = 'done', updated_at = CURRENT_TIMESTAMP, completed_at = CURRENT_TIMESTAMP
     WHERE status = 'blocked'
       AND EXISTS (SELECT 1 FROM tasks c WHERE c.parent_id = tasks.id)
       AND NOT EXISTS (
         SELECT 1 FROM tasks c
         WHERE c.parent_id = tasks.id AND c.status NOT IN ('done', 'skipped')
       )`,
  ).run();
  return result.changes;
}

export function getTaskChildren(
  db: Database.Database,
  parentId: string,
): Task[] {
  const rows = db
    .prepare("SELECT * FROM tasks WHERE parent_id = ? ORDER BY created_at ASC")
    .all(parentId);
  return rows.map(rowToTask);
}

export function getAllTasks(db: Database.Database): Task[] {
  const rows = db.prepare("SELECT * FROM tasks ORDER BY created_at ASC").all();
  return rows.map(rowToTask);
}

export function getTaskLogs(db: Database.Database, taskId: string): TaskLog[] {
  return db
    .prepare("SELECT * FROM task_logs WHERE task_id = ? ORDER BY created_at ASC")
    .all(taskId) as TaskLog[];
}

export function getTaskProgress(
  db: Database.Database,
  parentId?: string,
): TaskProgress {
  const whereClause = parentId ? "WHERE parent_id = ?" : "";
  const params = parentId ? [parentId] : [];

  const row = db
    .prepare(
      `SELECT
      COUNT(*) as total,
      SUM(CASE WHEN status = 'done' THEN 1 ELSE 0 END) as done,
      SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) as failed,
      SUM(CASE WHEN status IN ('in_progress', 'in_review', 'in_merge_queue') THEN 1 ELSE 0 END) as in_progress,
      SUM(CASE WHEN status IN ('pending', 'ready') THEN 1 ELSE 0 END) as pending,
      SUM(CASE WHEN status = 'blocked' THEN 1 ELSE 0 END) as blocked,
      SUM(CASE WHEN status = 'skipped' THEN 1 ELSE 0 END) as skipped
    FROM tasks ${whereClause}`,
    )
    .get(...params) as any;

  return {
    total: row.total ?? 0,
    done: row.done ?? 0,
    failed: row.failed ?? 0,
    in_progress: row.in_progress ?? 0,
    pending: row.pending ?? 0,
    blocked: row.blocked ?? 0,
    skipped: row.skipped ?? 0,
  };
}

export function addTaskLog(
  db: Database.Database,
  log: Omit<TaskLog, "id" | "created_at">,
): void {
  db.prepare(
    `INSERT INTO task_logs (task_id, stage, attempt, exit_code, verdict, feedback, input_tokens, output_tokens, cost_usd, duration_ms)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    log.task_id,
    log.stage,
    log.attempt,
    log.exit_code ?? null,
    log.verdict ?? null,
    log.feedback ?? null,
    log.input_tokens ?? null,
    log.output_tokens ?? null,
    log.cost_usd ?? null,
    log.duration_ms ?? null,
  );
}

export function getTaskDepth(db: Database.Database, id: string): number {
  let depth = 0;
  let current = getTask(db, id);
  while (current?.parent_id) {
    depth++;
    current = getTask(db, current.parent_id);
  }
  return depth;
}

export function hasIncompleteTasksWithNoneReady(
  db: Database.Database,
): boolean {
  const incomplete = db
    .prepare(
      "SELECT COUNT(*) as count FROM tasks WHERE status NOT IN ('done', 'skipped', 'failed')",
    )
    .get() as any;
  if (incomplete.count === 0) return false;

  const ready = getReadyTasks(db);
  const active = db
    .prepare(
      "SELECT COUNT(*) as count FROM tasks WHERE status IN ('in_progress', 'in_review', 'in_merge_queue')",
    )
    .get() as any;

  return ready.length === 0 && active.count === 0;
}
