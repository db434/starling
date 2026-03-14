import { describe, it, expect, beforeEach } from "vitest";
import { openMemoryDatabase } from "../db/schema.js";
import { createTask, updateTaskStatus, updateTaskMetrics, addTaskLog } from "../tasks.js";
import { computeRunMetrics, getTaskMetrics, formatMetricsReport } from "../metrics.js";
import type Database from "better-sqlite3";

describe("computeRunMetrics", () => {
  let db: Database.Database;

  beforeEach(() => {
    db = openMemoryDatabase();
  });

  it("returns zero metrics for empty database", () => {
    const metrics = computeRunMetrics(db);
    expect(metrics.total_tasks).toBe(0);
    expect(metrics.completion_rate).toBe(0);
    expect(metrics.total_cost_usd).toBe(0);
  });

  it("computes completion rate", () => {
    const t1 = createTask(db, { title: "Task 1" });
    const t2 = createTask(db, { title: "Task 2" });
    const t3 = createTask(db, { title: "Task 3" });

    updateTaskStatus(db, t1.id, "ready");
    updateTaskStatus(db, t1.id, "in_progress");
    updateTaskStatus(db, t1.id, "in_review");
    updateTaskStatus(db, t1.id, "in_merge_queue");
    updateTaskStatus(db, t1.id, "done");

    updateTaskStatus(db, t2.id, "ready");
    updateTaskStatus(db, t2.id, "in_progress");
    updateTaskStatus(db, t2.id, "failed");

    const metrics = computeRunMetrics(db);
    expect(metrics.total_tasks).toBe(3);
    expect(metrics.completion_rate).toBeCloseTo(1 / 3);
    expect(metrics.status_counts["done"]).toBe(1);
    expect(metrics.status_counts["failed"]).toBe(1);
    expect(metrics.status_counts["pending"]).toBe(1);
  });

  it("computes cost and duration aggregates", () => {
    const t1 = createTask(db, { title: "Task 1" });
    const t2 = createTask(db, { title: "Task 2" });

    updateTaskMetrics(db, t1.id, { cost_usd: 0.50, duration_ms: 60000 });
    updateTaskMetrics(db, t2.id, { cost_usd: 1.50, duration_ms: 120000 });

    const metrics = computeRunMetrics(db);
    expect(metrics.total_cost_usd).toBeCloseTo(2.0);
    expect(metrics.total_duration_ms).toBe(180000);
    expect(metrics.avg_cost_per_task).toBeCloseTo(1.0);
  });

  it("computes retry rate", () => {
    const t1 = createTask(db, { title: "Task 1" });
    const t2 = createTask(db, { title: "Task 2" });

    // t1 completes first try (attempt_count stays at default 0 initially)
    // t2 fails and retries
    updateTaskStatus(db, t2.id, "ready");
    updateTaskStatus(db, t2.id, "in_progress");
    // Simulate two attempts by directly setting attempt_count
    db.prepare("UPDATE tasks SET attempt_count = 2 WHERE id = ?").run(t2.id);

    const metrics = computeRunMetrics(db);
    expect(metrics.retry_rate).toBeCloseTo(0.5);
  });

  it("computes review pass rate from task_logs", () => {
    const t1 = createTask(db, { title: "Task 1" });
    const t2 = createTask(db, { title: "Task 2" });

    addTaskLog(db, { task_id: t1.id, stage: "review", attempt: 1, verdict: "approve" });
    addTaskLog(db, { task_id: t2.id, stage: "review", attempt: 1, verdict: "request_changes" });
    addTaskLog(db, { task_id: t2.id, stage: "review", attempt: 2, verdict: "approve" });

    const metrics = computeRunMetrics(db);
    // 2 out of 3 reviews approved
    expect(metrics.review_pass_rate).toBeCloseTo(2 / 3);
  });
});

describe("getTaskMetrics", () => {
  let db: Database.Database;

  beforeEach(() => {
    db = openMemoryDatabase();
  });

  it("returns detailed metrics per task", () => {
    const t1 = createTask(db, { title: "Task 1", priority: "critical" });
    updateTaskMetrics(db, t1.id, { cost_usd: 0.50, duration_ms: 30000 });
    addTaskLog(db, { task_id: t1.id, stage: "review", attempt: 1, verdict: "approve" });

    const taskMetrics = getTaskMetrics(db);
    expect(taskMetrics).toHaveLength(1);
    expect(taskMetrics[0].title).toBe("Task 1");
    expect(taskMetrics[0].priority).toBe("critical");
    expect(taskMetrics[0].cost_usd).toBeCloseTo(0.50);
    expect(taskMetrics[0].review_rounds).toBe(1);
    expect(taskMetrics[0].final_review_verdict).toBe("approve");
  });

  it("detects escalated tasks", () => {
    const t1 = createTask(db, { title: "Task 1" });
    db.prepare("UPDATE tasks SET attempt_count = 3 WHERE id = ?").run(t1.id);

    const taskMetrics = getTaskMetrics(db);
    expect(taskMetrics[0].escalated).toBe(true);
  });
});

describe("formatMetricsReport", () => {
  it("produces a readable report", () => {
    const metrics = computeRunMetrics(openMemoryDatabase());
    const report = formatMetricsReport(metrics);
    expect(report).toContain("Orchestrator Run Metrics");
    expect(report).toContain("Completion");
    expect(report).toContain("Cost");
    expect(report).toContain("Duration");
    expect(report).toContain("Retries");
    expect(report).toContain("Review");
  });
});
