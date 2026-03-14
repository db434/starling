import { describe, it, expect, beforeEach } from "vitest";
import Database from "better-sqlite3";
import { openMemoryDatabase } from "../db/schema.js";
import { createTask, updateTaskStatus, incrementAttempt, updateTaskMetrics, addTaskLog } from "../tasks.js";
import {
  buildObservationContext,
  buildObservationPrompt,
  OBSERVATION_OUTPUT_SCHEMA,
} from "../self-improvement.js";

let db: Database.Database;

beforeEach(() => {
  db = openMemoryDatabase();
});

// Helper to create a completed task with metrics
function createDoneTask(
  title: string,
  opts: { cost?: number; duration?: number; tokens?: number; attempts?: number; error?: string } = {},
) {
  const task = createTask(db, { title });
  updateTaskStatus(db, task.id, "ready");
  updateTaskStatus(db, task.id, "in_progress");
  const attempts = opts.attempts ?? 1;
  for (let i = 0; i < attempts; i++) {
    incrementAttempt(db, task.id);
  }
  db.prepare(
    "UPDATE tasks SET cost_usd = ?, duration_ms = ?, tokens_used = ? WHERE id = ?",
  ).run(opts.cost ?? 1.0, opts.duration ?? 10000, opts.tokens ?? 5000, task.id);
  if (opts.error) {
    updateTaskMetrics(db, task.id, { error_summary: opts.error });
  }
  updateTaskStatus(db, task.id, "in_review");
  updateTaskStatus(db, task.id, "in_merge_queue");
  updateTaskStatus(db, task.id, "done");
  return task;
}

function createFailedTask(title: string, error: string) {
  const task = createTask(db, { title, max_attempts: 5 });
  updateTaskStatus(db, task.id, "ready");
  updateTaskStatus(db, task.id, "in_progress");
  for (let i = 0; i < 5; i++) {
    incrementAttempt(db, task.id);
  }
  updateTaskMetrics(db, task.id, { error_summary: error });
  updateTaskStatus(db, task.id, "failed");
  return task;
}

describe("buildObservationContext", () => {
  it("includes baseline metrics", () => {
    createDoneTask("Task A", { cost: 3.0, duration: 30000 });
    createDoneTask("Task B", { cost: 5.0, duration: 50000 });

    const context = buildObservationContext(db);
    expect(context).toContain("Completion rate: 100%");
    expect(context).toContain("Avg cost per task: $4.00");
    expect(context).toContain("Sample size: 2 tasks");
  });

  it("includes problem tasks", () => {
    createDoneTask("Good task", { cost: 1.0 });
    createFailedTask("Bad task", "TypeError: cannot read property");

    const context = buildObservationContext(db);
    expect(context).toContain("Problem Tasks");
    expect(context).toContain("Bad task");
    expect(context).toContain("TypeError");
  });

  it("includes high-cost tasks", () => {
    createDoneTask("Cheap task", { cost: 0.5 });
    createDoneTask("Expensive task", { cost: 15.0 });

    const context = buildObservationContext(db);
    expect(context).toContain("Highest Cost Tasks");
    expect(context).toContain("Expensive task: $15.00");
  });

  it("includes task status distribution", () => {
    createDoneTask("Done A");
    createDoneTask("Done B");
    createFailedTask("Failed C", "error");

    const context = buildObservationContext(db);
    expect(context).toContain("done: 2");
    expect(context).toContain("failed: 1");
  });

  it("handles empty database", () => {
    const context = buildObservationContext(db);
    expect(context).toContain("Sample size: 0 tasks");
    expect(context).toContain("Completion rate: 0%");
  });
});

describe("buildObservationPrompt", () => {
  it("includes the context and instructions", () => {
    const context = "# Metrics\n- Completion: 80%";
    const prompt = buildObservationPrompt(context);

    expect(prompt).toContain("self-improvement agent");
    expect(prompt).toContain("# Metrics");
    expect(prompt).toContain("Completion: 80%");
    expect(prompt).toContain("OBSERVE");
    expect(prompt).toContain("HYPOTHESIZE");
    expect(prompt).toContain("PREDICT");
  });

  it("includes guardrails", () => {
    const prompt = buildObservationPrompt("context");
    expect(prompt).toContain("Do NOT propose changes to the experiment framework");
  });
});

describe("OBSERVATION_OUTPUT_SCHEMA", () => {
  it("has required fields", () => {
    expect(OBSERVATION_OUTPUT_SCHEMA.required).toContain("observations");
    expect(OBSERVATION_OUTPUT_SCHEMA.required).toContain("hypotheses");
    expect(OBSERVATION_OUTPUT_SCHEMA.required).toContain("summary");
  });

  it("validates observation structure", () => {
    const obsSchema = OBSERVATION_OUTPUT_SCHEMA.properties.observations.items;
    expect(obsSchema.required).toContain("pattern");
    expect(obsSchema.required).toContain("evidence");
    expect(obsSchema.required).toContain("severity");
    expect(obsSchema.required).toContain("affected_metric");
  });

  it("validates hypothesis structure", () => {
    const hypSchema = OBSERVATION_OUTPUT_SCHEMA.properties.hypotheses.items;
    expect(hypSchema.required).toContain("hypothesis");
    expect(hypSchema.required).toContain("change_description");
    expect(hypSchema.required).toContain("prediction");
    expect(hypSchema.required).toContain("primary_metric");
    expect(hypSchema.required).toContain("confidence");
    expect(hypSchema.required).toContain("risk");
  });
});
