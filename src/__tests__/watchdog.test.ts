import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { openMemoryDatabase } from "../db/schema.js";
import { createTask, addTaskLog, updateTaskStatus, updateTaskMetrics } from "../tasks.js";
import { buildWatchdogContext, buildWatchdogPrompt, WATCHDOG_OUTPUT_SCHEMA } from "../watchdog.js";
import Database from "better-sqlite3";

let db: Database.Database;

beforeEach(() => {
  db = openMemoryDatabase();
});

afterEach(() => {
  db.close();
});

describe("buildWatchdogContext", () => {
  it("includes progress summary", () => {
    createTask(db, { title: "Task A" });
    createTask(db, { title: "Task B" });

    const context = buildWatchdogContext(db);
    expect(context).toContain("Total tasks: 2");
    expect(context).toContain("Task A");
    expect(context).toContain("Task B");
  });

  it("includes task logs", () => {
    const task = createTask(db, { title: "Logged Task" });
    updateTaskStatus(db, task.id, "ready");
    updateTaskStatus(db, task.id, "in_progress");

    addTaskLog(db, {
      task_id: task.id,
      stage: "implement",
      attempt: 1,
      exit_code: 0,
      verdict: "completed",
      feedback: null,
      input_tokens: null,
      output_tokens: null,
      cost_usd: 0.50,
      duration_ms: 30000,
    });

    const context = buildWatchdogContext(db);
    expect(context).toContain("implement");
    expect(context).toContain("Logged Task");
    expect(context).toContain("completed");
    expect(context).toContain("$0.50");
  });

  it("includes error summaries", () => {
    const task = createTask(db, { title: "Failed Task" });
    updateTaskStatus(db, task.id, "ready");
    updateTaskStatus(db, task.id, "in_progress");
    updateTaskStatus(db, task.id, "failed");
    updateTaskMetrics(db, task.id, {
      error_summary: "Build failed: missing module",
    });

    const context = buildWatchdogContext(db);
    expect(context).toContain("Build failed: missing module");
    expect(context).toContain("[failed]");
  });

  it("handles empty database", () => {
    const context = buildWatchdogContext(db);
    expect(context).toContain("Total tasks: 0");
  });
});

describe("buildWatchdogPrompt", () => {
  it("includes review instructions", () => {
    const prompt = buildWatchdogPrompt("Some activity log data");
    expect(prompt).toContain("Watchdog Review");
    expect(prompt).toContain("suspicious patterns");
    expect(prompt).toContain("Some activity log data");
  });

  it("mentions non-exhaustive checklist", () => {
    const prompt = buildWatchdogPrompt("");
    expect(prompt).toContain("non-exhaustive");
    expect(prompt).toContain("judgment");
  });
});

describe("WATCHDOG_OUTPUT_SCHEMA", () => {
  it("has required fields", () => {
    expect(WATCHDOG_OUTPUT_SCHEMA.required).toContain("status");
    expect(WATCHDOG_OUTPUT_SCHEMA.required).toContain("findings");
    expect(WATCHDOG_OUTPUT_SCHEMA.required).toContain("summary");
  });

  it("status enum has correct values", () => {
    expect(WATCHDOG_OUTPUT_SCHEMA.properties.status.enum).toEqual([
      "healthy",
      "concerns",
      "critical",
    ]);
  });
});
