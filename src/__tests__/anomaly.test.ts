import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { openMemoryDatabase } from "../db/schema.js";
import { createTask, addTaskLog, updateTaskMetrics, updateTaskStatus } from "../tasks.js";
import {
  detectDurationOutliers,
  detectRetryLoops,
  detectRepeatedReviewIssues,
  detectEscalationRate,
  detectAnomalies,
} from "../anomaly.js";
import type { Task } from "../types.js";
import Database from "better-sqlite3";

let db: Database.Database;

beforeEach(() => {
  db = openMemoryDatabase();
});

afterEach(() => {
  db.close();
});

function makeTasks(count: number, overrides: Partial<Task> = {}): Task[] {
  const tasks: Task[] = [];
  for (let i = 0; i < count; i++) {
    const task = createTask(db, {
      title: `Task ${i + 1}`,
      description: `Description ${i + 1}`,
    });
    if (overrides.status && overrides.status !== "pending") {
      // Follow valid state transitions: pending -> ready -> in_progress -> done/failed
      updateTaskStatus(db, task.id, "ready");
      if (overrides.status !== "ready") {
        updateTaskStatus(db, task.id, "in_progress");
        if (overrides.status !== "in_progress") {
          updateTaskStatus(db, task.id, overrides.status as any);
        }
      }
    }
    if (overrides.duration_ms) {
      updateTaskMetrics(db, task.id, { duration_ms: overrides.duration_ms });
    }
    tasks.push({ ...task, ...overrides, id: task.id });
  }
  return tasks;
}

describe("detectDurationOutliers", () => {
  it("returns empty when not enough data", () => {
    // Use plain objects — detectDurationOutliers doesn't touch the DB
    const tasks = [
      { id: "1", title: "T1", status: "done", duration_ms: 1000 },
      { id: "2", title: "T2", status: "done", duration_ms: 2000 },
    ] as Task[];
    expect(detectDurationOutliers(tasks)).toEqual([]);
  });

  it("detects in-progress tasks exceeding multiplier x median", () => {
    // Create completed tasks to establish median
    const completedTasks = [
      { status: "done" as const, duration_ms: 1000 },
      { status: "done" as const, duration_ms: 2000 },
      { status: "done" as const, duration_ms: 3000 },
      { status: "done" as const, duration_ms: 2000 },
      { status: "done" as const, duration_ms: 2500 },
    ].map((t, i) => ({
      id: `done-${i}`,
      title: `Done ${i}`,
      ...t,
    } as Task));

    // In-progress task taking way too long
    const outlier = {
      id: "outlier-1",
      title: "Slow Task",
      status: "in_progress" as const,
      duration_ms: 20000, // Way above 3x median (2000)
    } as Task;

    const anomalies = detectDurationOutliers([...completedTasks, outlier], 3);
    expect(anomalies).toHaveLength(1);
    expect(anomalies[0].type).toBe("duration_outlier");
    expect(anomalies[0].taskId).toBe("outlier-1");
  });

  it("ignores normal duration tasks", () => {
    const tasks = [
      { id: "1", title: "T1", status: "done" as const, duration_ms: 1000 },
      { id: "2", title: "T2", status: "done" as const, duration_ms: 2000 },
      { id: "3", title: "T3", status: "done" as const, duration_ms: 1500 },
      { id: "4", title: "T4", status: "in_progress" as const, duration_ms: 2500 },
    ] as Task[];

    expect(detectDurationOutliers(tasks, 3)).toEqual([]);
  });
});

describe("detectRetryLoops", () => {
  it("detects tasks with repeated similar failures", () => {
    const task = createTask(db, { title: "Stuck Task" });
    updateTaskStatus(db, task.id, "ready");
    updateTaskStatus(db, task.id, "in_progress");

    // Add 3 failed attempts with similar errors
    for (let i = 1; i <= 3; i++) {
      addTaskLog(db, {
        task_id: task.id,
        stage: "implement",
        attempt: i,
        exit_code: 1,
        verdict: "failed",
        feedback: "Build failed: Cannot find module './auth'",
        input_tokens: null,
        output_tokens: null,
        cost_usd: null,
        duration_ms: null,
      });
    }

    const updatedTask = {
      ...task,
      attempt_count: 3,
      status: "in_progress" as const,
    } as Task;

    const anomalies = detectRetryLoops(db, [updatedTask], 3);
    expect(anomalies).toHaveLength(1);
    expect(anomalies[0].type).toBe("file_edit_loop");
    expect(anomalies[0].severity).toBe("critical");
  });

  it("detects failed tasks without similar errors", () => {
    const task = createTask(db, { title: "Failing Task" });
    updateTaskStatus(db, task.id, "ready");
    updateTaskStatus(db, task.id, "in_progress");

    addTaskLog(db, {
      task_id: task.id,
      stage: "implement",
      attempt: 1,
      exit_code: 1,
      verdict: "failed",
      feedback: "Type error in foo.ts",
      input_tokens: null,
      output_tokens: null,
      cost_usd: null,
      duration_ms: null,
    });
    addTaskLog(db, {
      task_id: task.id,
      stage: "implement",
      attempt: 2,
      exit_code: 1,
      verdict: "failed",
      feedback: "Import not found in bar.ts",
      input_tokens: null,
      output_tokens: null,
      cost_usd: null,
      duration_ms: null,
    });
    addTaskLog(db, {
      task_id: task.id,
      stage: "implement",
      attempt: 3,
      exit_code: 1,
      verdict: "failed",
      feedback: "Runtime error: undefined is not a function",
      input_tokens: null,
      output_tokens: null,
      cost_usd: null,
      duration_ms: null,
    });

    const updatedTask = {
      ...task,
      attempt_count: 3,
      status: "failed" as const,
    } as Task;

    const anomalies = detectRetryLoops(db, [updatedTask], 3);
    expect(anomalies).toHaveLength(1);
    expect(anomalies[0].type).toBe("no_commits");
  });

  it("skips completed tasks", () => {
    const task = createTask(db, { title: "Done Task" });
    const doneTask = {
      ...task,
      attempt_count: 5,
      status: "done" as const,
    } as Task;

    expect(detectRetryLoops(db, [doneTask], 3)).toEqual([]);
  });
});

describe("detectRepeatedReviewIssues", () => {
  it("detects same issue across multiple tasks", () => {
    const tasks = [];
    for (let i = 0; i < 4; i++) {
      const task = createTask(db, { title: `Task ${i}` });
      tasks.push(task);
      addTaskLog(db, {
        task_id: task.id,
        stage: "review",
        attempt: 1,
        exit_code: 0,
        verdict: "request_changes",
        feedback: "Missing error handling in API endpoint — all HTTP handlers must validate input",
        input_tokens: null,
        output_tokens: null,
        cost_usd: null,
        duration_ms: null,
      });
    }

    const anomalies = detectRepeatedReviewIssues(db);
    expect(anomalies).toHaveLength(1);
    expect(anomalies[0].type).toBe("repeated_review_issue");
    expect(anomalies[0].severity).toBe("critical");
  });

  it("returns empty when fewer than 3 tasks with same issue", () => {
    for (let i = 0; i < 2; i++) {
      const task = createTask(db, { title: `Task ${i}` });
      addTaskLog(db, {
        task_id: task.id,
        stage: "review",
        attempt: 1,
        exit_code: 0,
        verdict: "request_changes",
        feedback: "Same issue here",
        input_tokens: null,
        output_tokens: null,
        cost_usd: null,
        duration_ms: null,
      });
    }

    expect(detectRepeatedReviewIssues(db)).toEqual([]);
  });
});

describe("detectEscalationRate", () => {
  it("detects high retry rate", () => {
    const tasks = [
      { id: "1", title: "T1", status: "done", attempt_count: 3 },
      { id: "2", title: "T2", status: "done", attempt_count: 2 },
      { id: "3", title: "T3", status: "failed", attempt_count: 5 },
      { id: "4", title: "T4", status: "done", attempt_count: 1 },
      { id: "5", title: "T5", status: "done", attempt_count: 4 },
    ] as Task[];

    // 4/5 needed retries (80%)
    const anomalies = detectEscalationRate(tasks, 0.5);
    expect(anomalies).toHaveLength(1);
    expect(anomalies[0].type).toBe("escalation_rate");
  });

  it("returns empty when rate is below threshold", () => {
    const tasks = [
      { id: "1", title: "T1", status: "done", attempt_count: 1 },
      { id: "2", title: "T2", status: "done", attempt_count: 1 },
      { id: "3", title: "T3", status: "done", attempt_count: 2 },
      { id: "4", title: "T4", status: "done", attempt_count: 1 },
      { id: "5", title: "T5", status: "done", attempt_count: 1 },
    ] as Task[];

    // 1/5 needed retries (20%)
    expect(detectEscalationRate(tasks, 0.5)).toEqual([]);
  });

  it("needs minimum 5 completed tasks", () => {
    const tasks = [
      { id: "1", title: "T1", status: "done", attempt_count: 3 },
      { id: "2", title: "T2", status: "done", attempt_count: 3 },
    ] as Task[];

    expect(detectEscalationRate(tasks, 0.5)).toEqual([]);
  });
});

describe("detectAnomalies", () => {
  it("combines all checks", () => {
    // Just verify it runs without error on empty data
    const anomalies = detectAnomalies(db, []);
    expect(Array.isArray(anomalies)).toBe(true);
  });
});
