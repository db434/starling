import { describe, it, expect, beforeEach } from "vitest";
import Database from "better-sqlite3";
import { openMemoryDatabase } from "../db/schema.js";
import {
  createTask,
  getTask,
  updateTaskStatus,
  incrementAttempt,
  updateTaskMetrics,
  getReadyTasks,
  promotePendingToReady,
  completeParentsWithAllChildrenDone,
  getTaskChildren,
  getTaskProgress,
  addTaskLog,
  getTaskDepth,
  hasIncompleteTasksWithNoneReady,
} from "../tasks.js";
import { insertDependency } from "../dependencies.js";

let db: Database.Database;

beforeEach(() => {
  db = openMemoryDatabase();
});

describe("createTask", () => {
  it("creates a task with defaults", () => {
    const task = createTask(db, { title: "Test task" });
    expect(task.title).toBe("Test task");
    expect(task.status).toBe("pending");
    expect(task.priority).toBe("important");
    expect(task.attempt_count).toBe(0);
    expect(task.max_attempts).toBe(5);
    expect(task.id).toBeTruthy();
  });

  it("creates a task with all fields", () => {
    const task = createTask(db, {
      title: "Full task",
      description: "A description",
      acceptance_criteria: ["test passes", "lint clean"],
      priority: "critical",
      allowed_paths: ["src/auth/"],
      max_attempts: 10,
    });
    expect(task.description).toBe("A description");
    expect(task.acceptance_criteria).toEqual(["test passes", "lint clean"]);
    expect(task.priority).toBe("critical");
    expect(task.allowed_paths).toEqual(["src/auth/"]);
    expect(task.max_attempts).toBe(10);
  });

  it("creates a child task", () => {
    const parent = createTask(db, { title: "Parent" });
    const child = createTask(db, {
      title: "Child",
      parent_id: parent.id,
    });
    expect(child.parent_id).toBe(parent.id);
  });
});

describe("getTask", () => {
  it("returns null for non-existent task", () => {
    expect(getTask(db, "nonexistent")).toBeNull();
  });

  it("returns the created task", () => {
    const created = createTask(db, { title: "Find me" });
    const found = getTask(db, created.id);
    expect(found).not.toBeNull();
    expect(found!.title).toBe("Find me");
  });
});

describe("updateTaskStatus", () => {
  it("transitions through valid states", () => {
    const task = createTask(db, { title: "Transition test" });
    let updated = updateTaskStatus(db, task.id, "ready");
    expect(updated.status).toBe("ready");

    updated = updateTaskStatus(db, task.id, "in_progress");
    expect(updated.status).toBe("in_progress");

    updated = updateTaskStatus(db, task.id, "in_review");
    expect(updated.status).toBe("in_review");

    updated = updateTaskStatus(db, task.id, "in_merge_queue");
    expect(updated.status).toBe("in_merge_queue");

    updated = updateTaskStatus(db, task.id, "done");
    expect(updated.status).toBe("done");
    expect(updated.completed_at).not.toBeNull();
  });

  it("rejects invalid transitions", () => {
    const task = createTask(db, { title: "Invalid" });
    expect(() => updateTaskStatus(db, task.id, "done")).toThrow(
      "Invalid transition",
    );
  });

  it("throws for non-existent task", () => {
    expect(() => updateTaskStatus(db, "nonexistent", "ready")).toThrow(
      "Task not found",
    );
  });

  it("allows failure and recovery", () => {
    const task = createTask(db, { title: "Fail and recover" });
    updateTaskStatus(db, task.id, "ready");
    updateTaskStatus(db, task.id, "in_progress");
    updateTaskStatus(db, task.id, "failed");
    // Failed -> pending for replanning
    const recovered = updateTaskStatus(db, task.id, "pending");
    expect(recovered.status).toBe("pending");
  });

  it("allows blocked and unblocked", () => {
    const task = createTask(db, { title: "Block test" });
    updateTaskStatus(db, task.id, "ready");
    updateTaskStatus(db, task.id, "in_progress");
    updateTaskStatus(db, task.id, "blocked");
    const unblocked = updateTaskStatus(db, task.id, "pending");
    expect(unblocked.status).toBe("pending");
  });
});

describe("incrementAttempt", () => {
  it("increments the attempt counter", () => {
    const task = createTask(db, { title: "Retry me" });
    expect(task.attempt_count).toBe(0);
    const updated = incrementAttempt(db, task.id);
    expect(updated.attempt_count).toBe(1);
    const again = incrementAttempt(db, task.id);
    expect(again.attempt_count).toBe(2);
  });
});

describe("updateTaskMetrics", () => {
  it("updates partial metrics", () => {
    const task = createTask(db, { title: "Metrics" });
    updateTaskMetrics(db, task.id, { tokens_used: 1500, cost_usd: 0.05 });
    const updated = getTask(db, task.id)!;
    expect(updated.tokens_used).toBe(1500);
    expect(updated.cost_usd).toBeCloseTo(0.05);
    expect(updated.duration_ms).toBe(0); // unchanged
  });
});

describe("getReadyTasks", () => {
  it("returns tasks in ready state", () => {
    const t1 = createTask(db, { title: "T1" });
    const t2 = createTask(db, { title: "T2" });
    updateTaskStatus(db, t1.id, "ready");
    // t2 stays pending
    const ready = getReadyTasks(db);
    expect(ready).toHaveLength(1);
    expect(ready[0].id).toBe(t1.id);
  });

  it("excludes tasks with unsatisfied dependencies", () => {
    const t1 = createTask(db, { title: "T1" });
    const t2 = createTask(db, { title: "T2" });
    updateTaskStatus(db, t1.id, "ready");
    updateTaskStatus(db, t2.id, "ready");
    insertDependency(db, t2.id, t1.id);
    const ready = getReadyTasks(db);
    expect(ready).toHaveLength(1);
    expect(ready[0].id).toBe(t1.id);
  });

  it("includes tasks whose dependencies are done", () => {
    const t1 = createTask(db, { title: "T1" });
    const t2 = createTask(db, { title: "T2" });
    updateTaskStatus(db, t1.id, "ready");
    updateTaskStatus(db, t2.id, "ready");
    insertDependency(db, t2.id, t1.id);

    // Complete t1
    updateTaskStatus(db, t1.id, "in_progress");
    updateTaskStatus(db, t1.id, "in_review");
    updateTaskStatus(db, t1.id, "in_merge_queue");
    updateTaskStatus(db, t1.id, "done");

    const ready = getReadyTasks(db);
    expect(ready).toHaveLength(1);
    expect(ready[0].id).toBe(t2.id);
  });

  it("includes tasks whose dependencies are skipped", () => {
    const t1 = createTask(db, { title: "T1" });
    const t2 = createTask(db, { title: "T2" });
    updateTaskStatus(db, t1.id, "ready");
    updateTaskStatus(db, t2.id, "ready");
    insertDependency(db, t2.id, t1.id);

    // Skip t1 (nice_to_have task that exhausted retries)
    updateTaskStatus(db, t1.id, "skipped");

    const ready = getReadyTasks(db);
    expect(ready).toHaveLength(1);
    expect(ready[0].id).toBe(t2.id);
  });

  it("orders by priority then creation time", () => {
    const t1 = createTask(db, { title: "T1", priority: "nice_to_have" });
    const t2 = createTask(db, { title: "T2", priority: "critical" });
    const t3 = createTask(db, { title: "T3", priority: "important" });
    updateTaskStatus(db, t1.id, "ready");
    updateTaskStatus(db, t2.id, "ready");
    updateTaskStatus(db, t3.id, "ready");

    const ready = getReadyTasks(db);
    expect(ready.map((t) => t.title)).toEqual(["T2", "T3", "T1"]);
  });
});

describe("promotePendingToReady", () => {
  it("promotes pending tasks with no dependencies", () => {
    createTask(db, { title: "T1" });
    createTask(db, { title: "T2" });
    const promoted = promotePendingToReady(db);
    expect(promoted).toBe(2);
  });

  it("promotes pending tasks whose dependencies are skipped", () => {
    const t1 = createTask(db, { title: "T1" });
    const t2 = createTask(db, { title: "T2" });
    insertDependency(db, t2.id, t1.id);

    // Promote t1 to ready, then skip it
    promotePendingToReady(db); // t1 -> ready (t2 stays pending due to dep)
    updateTaskStatus(db, t1.id, "skipped"); // ready -> skipped

    // t2 should now be promotable since its dependency is skipped
    const promoted = promotePendingToReady(db);
    expect(promoted).toBe(1);
    const t2After = getTask(db, t2.id)!;
    expect(t2After.status).toBe("ready");
  });

  it("does not promote pending tasks with unsatisfied dependencies", () => {
    const t1 = createTask(db, { title: "T1" });
    const t2 = createTask(db, { title: "T2" });
    insertDependency(db, t2.id, t1.id);
    const promoted = promotePendingToReady(db);
    expect(promoted).toBe(1); // only t1
    const t2After = getTask(db, t2.id)!;
    expect(t2After.status).toBe("pending");
  });
});

describe("completeParentsWithAllChildrenDone", () => {
  it("marks blocked parent as done when all children are done", () => {
    const parent = createTask(db, { title: "Parent" });
    const child1 = createTask(db, { title: "Child 1", parent_id: parent.id });
    const child2 = createTask(db, { title: "Child 2", parent_id: parent.id });

    // Block parent (simulates auto-decomposition)
    updateTaskStatus(db, parent.id, "ready");
    updateTaskStatus(db, parent.id, "in_progress");
    updateTaskStatus(db, parent.id, "blocked");

    // Complete children
    updateTaskStatus(db, child1.id, "ready");
    updateTaskStatus(db, child1.id, "in_progress");
    updateTaskStatus(db, child1.id, "in_review");
    updateTaskStatus(db, child1.id, "in_merge_queue");
    updateTaskStatus(db, child1.id, "done");

    updateTaskStatus(db, child2.id, "ready");
    updateTaskStatus(db, child2.id, "in_progress");
    updateTaskStatus(db, child2.id, "in_review");
    updateTaskStatus(db, child2.id, "in_merge_queue");
    updateTaskStatus(db, child2.id, "done");

    const completed = completeParentsWithAllChildrenDone(db);
    expect(completed).toBe(1);
    expect(getTask(db, parent.id)!.status).toBe("done");
  });

  it("does not complete parent when children are still in progress", () => {
    const parent = createTask(db, { title: "Parent" });
    const child = createTask(db, { title: "Child", parent_id: parent.id });

    updateTaskStatus(db, parent.id, "ready");
    updateTaskStatus(db, parent.id, "in_progress");
    updateTaskStatus(db, parent.id, "blocked");

    updateTaskStatus(db, child.id, "ready");
    updateTaskStatus(db, child.id, "in_progress");

    const completed = completeParentsWithAllChildrenDone(db);
    expect(completed).toBe(0);
    expect(getTask(db, parent.id)!.status).toBe("blocked");
  });

  it("completes parent when children are mix of done and skipped", () => {
    const parent = createTask(db, { title: "Parent" });
    const child1 = createTask(db, { title: "Child 1", parent_id: parent.id });
    const child2 = createTask(db, { title: "Child 2", parent_id: parent.id });

    updateTaskStatus(db, parent.id, "ready");
    updateTaskStatus(db, parent.id, "in_progress");
    updateTaskStatus(db, parent.id, "blocked");

    // Done
    updateTaskStatus(db, child1.id, "ready");
    updateTaskStatus(db, child1.id, "in_progress");
    updateTaskStatus(db, child1.id, "in_review");
    updateTaskStatus(db, child1.id, "in_merge_queue");
    updateTaskStatus(db, child1.id, "done");

    // Skipped
    updateTaskStatus(db, child2.id, "ready");
    updateTaskStatus(db, child2.id, "skipped");

    const completed = completeParentsWithAllChildrenDone(db);
    expect(completed).toBe(1);
    expect(getTask(db, parent.id)!.status).toBe("done");
  });
});

describe("getTaskChildren", () => {
  it("returns children of a parent task", () => {
    const parent = createTask(db, { title: "Parent" });
    createTask(db, { title: "Child 1", parent_id: parent.id });
    createTask(db, { title: "Child 2", parent_id: parent.id });
    createTask(db, { title: "Unrelated" });

    const children = getTaskChildren(db, parent.id);
    expect(children).toHaveLength(2);
    expect(children.map((c) => c.title)).toEqual(["Child 1", "Child 2"]);
  });
});

describe("getTaskProgress", () => {
  it("returns overall progress", () => {
    const t1 = createTask(db, { title: "T1" });
    const t2 = createTask(db, { title: "T2" });
    const t3 = createTask(db, { title: "T3" });
    updateTaskStatus(db, t1.id, "ready");
    updateTaskStatus(db, t1.id, "in_progress");
    updateTaskStatus(db, t1.id, "in_review");
    updateTaskStatus(db, t1.id, "in_merge_queue");
    updateTaskStatus(db, t1.id, "done");

    const progress = getTaskProgress(db);
    expect(progress.total).toBe(3);
    expect(progress.done).toBe(1);
    expect(progress.pending).toBe(2);
  });

  it("returns progress for a specific parent", () => {
    const parent = createTask(db, { title: "Parent" });
    const c1 = createTask(db, { title: "C1", parent_id: parent.id });
    const c2 = createTask(db, { title: "C2", parent_id: parent.id });
    createTask(db, { title: "Unrelated" });

    updateTaskStatus(db, c1.id, "ready");
    updateTaskStatus(db, c1.id, "in_progress");
    updateTaskStatus(db, c1.id, "in_review");
    updateTaskStatus(db, c1.id, "in_merge_queue");
    updateTaskStatus(db, c1.id, "done");

    const progress = getTaskProgress(db, parent.id);
    expect(progress.total).toBe(2);
    expect(progress.done).toBe(1);
    expect(progress.pending).toBe(1);
  });
});

describe("addTaskLog", () => {
  it("records a log entry", () => {
    const task = createTask(db, { title: "Logged" });
    addTaskLog(db, {
      task_id: task.id,
      stage: "implement",
      attempt: 1,
      exit_code: 0,
      verdict: "pass",
      feedback: null,
      input_tokens: 1000,
      output_tokens: 500,
      cost_usd: 0.03,
      duration_ms: 5000,
    });

    const logs = db
      .prepare("SELECT * FROM task_logs WHERE task_id = ?")
      .all(task.id) as any[];
    expect(logs).toHaveLength(1);
    expect(logs[0].stage).toBe("implement");
    expect(logs[0].exit_code).toBe(0);
  });
});

describe("getTaskDepth", () => {
  it("returns 0 for root tasks", () => {
    const task = createTask(db, { title: "Root" });
    expect(getTaskDepth(db, task.id)).toBe(0);
  });

  it("returns correct depth for nested tasks", () => {
    const root = createTask(db, { title: "Root" });
    const child = createTask(db, { title: "Child", parent_id: root.id });
    const grandchild = createTask(db, {
      title: "Grandchild",
      parent_id: child.id,
    });
    expect(getTaskDepth(db, child.id)).toBe(1);
    expect(getTaskDepth(db, grandchild.id)).toBe(2);
  });
});

describe("hasIncompleteTasksWithNoneReady", () => {
  it("returns false when all tasks are done", () => {
    const task = createTask(db, { title: "Done" });
    updateTaskStatus(db, task.id, "ready");
    updateTaskStatus(db, task.id, "in_progress");
    updateTaskStatus(db, task.id, "in_review");
    updateTaskStatus(db, task.id, "in_merge_queue");
    updateTaskStatus(db, task.id, "done");
    expect(hasIncompleteTasksWithNoneReady(db)).toBe(false);
  });

  it("returns false when there are active tasks", () => {
    const task = createTask(db, { title: "Active" });
    updateTaskStatus(db, task.id, "ready");
    updateTaskStatus(db, task.id, "in_progress");
    expect(hasIncompleteTasksWithNoneReady(db)).toBe(false);
  });

  it("returns true when there are pending tasks with unsatisfied deps and nothing active", () => {
    const t1 = createTask(db, { title: "T1" });
    const t2 = createTask(db, { title: "T2" });
    insertDependency(db, t1.id, t2.id);
    insertDependency(db, t2.id, t1.id); // this will fail due to cycle detection
    // But if we force a scenario where neither can proceed:
    // t1 depends on t2, t2 is pending but not ready because it has no unmet deps...
    // Actually the cycle detection prevents this. Let's test the real scenario:
    // t1 depends on t2, and t2 is blocked
    updateTaskStatus(db, t2.id, "ready");
    updateTaskStatus(db, t2.id, "in_progress");
    updateTaskStatus(db, t2.id, "blocked");
    // t1 is pending, depends on blocked t2, nothing is active
    expect(hasIncompleteTasksWithNoneReady(db)).toBe(true);
  });
});
