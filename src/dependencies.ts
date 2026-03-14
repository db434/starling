import Database from "better-sqlite3";

type InsertResult =
  | { ok: true }
  | { ok: false; reason: "cycle" | "self" | "duplicate" | "not_found" | "max_depth" };

const MAX_HIERARCHY_DEPTH = 7;

export function insertDependency(
  db: Database.Database,
  taskId: string,
  dependsOnId: string,
): InsertResult {
  if (taskId === dependsOnId) return { ok: false, reason: "self" };

  // Verify both tasks exist
  const taskExists = db
    .prepare("SELECT 1 FROM tasks WHERE id = ?")
    .get(taskId);
  const depExists = db
    .prepare("SELECT 1 FROM tasks WHERE id = ?")
    .get(dependsOnId);
  if (!taskExists || !depExists) return { ok: false, reason: "not_found" };

  const insert = db.transaction(() => {
    // Check for cycles: can we reach taskId starting from dependsOnId?
    // If so, adding this edge would create a cycle.
    const cycleRow = db
      .prepare(
        `WITH RECURSIVE reachable(id) AS (
          SELECT depends_on_id FROM task_dependencies WHERE task_id = ?
          UNION ALL
          SELECT d.depends_on_id
          FROM task_dependencies d
          JOIN reachable r ON r.id = d.task_id
        )
        SELECT 1 FROM reachable WHERE id = ? LIMIT 1`,
      )
      .get(dependsOnId, taskId);

    if (cycleRow) return { ok: false as const, reason: "cycle" as const };

    try {
      db.prepare(
        "INSERT INTO task_dependencies (task_id, depends_on_id) VALUES (?, ?)",
      ).run(taskId, dependsOnId);
      return { ok: true as const };
    } catch (err: any) {
      if (err.message?.includes("UNIQUE constraint")) {
        return { ok: false as const, reason: "duplicate" as const };
      }
      throw err;
    }
  });

  return insert();
}

export function removeDependency(
  db: Database.Database,
  taskId: string,
  dependsOnId: string,
): boolean {
  const result = db
    .prepare(
      "DELETE FROM task_dependencies WHERE task_id = ? AND depends_on_id = ?",
    )
    .run(taskId, dependsOnId);
  return result.changes > 0;
}

export function getDependencies(
  db: Database.Database,
  taskId: string,
): string[] {
  const rows = db
    .prepare("SELECT depends_on_id FROM task_dependencies WHERE task_id = ?")
    .all(taskId) as { depends_on_id: string }[];
  return rows.map((r) => r.depends_on_id);
}

export function getDependents(
  db: Database.Database,
  taskId: string,
): string[] {
  const rows = db
    .prepare("SELECT task_id FROM task_dependencies WHERE depends_on_id = ?")
    .all(taskId) as { task_id: string }[];
  return rows.map((r) => r.task_id);
}

export function checkHierarchyDepth(
  db: Database.Database,
  parentId: string,
): InsertResult {
  let depth = 0;
  let currentId: string | null = parentId;
  while (currentId) {
    depth++;
    if (depth >= MAX_HIERARCHY_DEPTH) {
      return { ok: false, reason: "max_depth" };
    }
    const row = db
      .prepare("SELECT parent_id FROM tasks WHERE id = ?")
      .get(currentId) as { parent_id: string | null } | undefined;
    currentId = row?.parent_id ?? null;
  }
  return { ok: true };
}
