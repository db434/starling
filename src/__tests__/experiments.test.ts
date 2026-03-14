import { describe, it, expect, beforeEach } from "vitest";
import Database from "better-sqlite3";
import { openMemoryDatabase } from "../db/schema.js";
import { createTask, updateTaskStatus, incrementAttempt, addTaskLog } from "../tasks.js";
import {
  createExperiment,
  getExperiment,
  listExperiments,
  updateExperimentMetrics,
  updateExperimentOutcome,
  computeBaseline,
  getBaseline,
  compareMetrics,
  evaluateExperiment,
  shouldAbortSelfImprovement,
  getExperimentResults,
} from "../experiments.js";

let db: Database.Database;

beforeEach(() => {
  db = openMemoryDatabase();
});

// Helper to create a completed task with metrics
function createDoneTask(
  title: string,
  opts: { cost?: number; duration?: number; tokens?: number; attempts?: number } = {},
) {
  const task = createTask(db, { title });
  updateTaskStatus(db, task.id, "ready");
  updateTaskStatus(db, task.id, "in_progress");
  const attempts = opts.attempts ?? 1;
  for (let i = 0; i < attempts; i++) {
    incrementAttempt(db, task.id);
  }
  // Set metrics directly
  db.prepare(
    "UPDATE tasks SET cost_usd = ?, duration_ms = ?, tokens_used = ? WHERE id = ?",
  ).run(opts.cost ?? 1.0, opts.duration ?? 10000, opts.tokens ?? 5000, task.id);
  updateTaskStatus(db, task.id, "in_review");
  updateTaskStatus(db, task.id, "in_merge_queue");
  updateTaskStatus(db, task.id, "done");
  return task;
}

function createFailedTask(title: string, attempts: number = 5) {
  const task = createTask(db, { title, max_attempts: attempts });
  updateTaskStatus(db, task.id, "ready");
  updateTaskStatus(db, task.id, "in_progress");
  for (let i = 0; i < attempts; i++) {
    incrementAttempt(db, task.id);
  }
  updateTaskStatus(db, task.id, "failed");
  return task;
}

describe("experiment CRUD", () => {
  it("creates and retrieves an experiment", () => {
    const exp = createExperiment(db, {
      observation: "Workers use too many tokens on search",
      hypothesis: "Adding repo map will reduce search tokens by 30%",
      prediction: "tokens_per_task will decrease by 30%",
      change_description: "Add repo map to worker context",
    });

    expect(exp.id).toBeTruthy();
    expect(exp.observation).toBe("Workers use too many tokens on search");
    expect(exp.outcome).toBe("pending");
    expect(exp.kept).toBe(false);
    expect(exp.baseline_metrics).toBeNull();
    expect(exp.experiment_metrics).toBeNull();

    const retrieved = getExperiment(db, exp.id);
    expect(retrieved).toEqual(exp);
  });

  it("lists experiments in reverse chronological order", () => {
    createExperiment(db, {
      observation: "First",
      hypothesis: "H1",
      prediction: "P1",
      change_description: "C1",
    });
    createExperiment(db, {
      observation: "Second",
      hypothesis: "H2",
      prediction: "P2",
      change_description: "C2",
    });

    const list = listExperiments(db);
    expect(list).toHaveLength(2);
    expect(list[0].observation).toBe("Second");
    expect(list[1].observation).toBe("First");
  });

  it("updates metrics and outcome", () => {
    const exp = createExperiment(db, {
      observation: "O",
      hypothesis: "H",
      prediction: "P",
      change_description: "C",
    });

    updateExperimentMetrics(db, exp.id, { cost_per_task: 2.0 }, { cost_per_task: 1.5 });
    updateExperimentOutcome(db, exp.id, "confirmed", true);

    const updated = getExperiment(db, exp.id)!;
    expect(updated.baseline_metrics).toEqual({ cost_per_task: 2.0 });
    expect(updated.experiment_metrics).toEqual({ cost_per_task: 1.5 });
    expect(updated.outcome).toBe("confirmed");
    expect(updated.kept).toBe(true);
    expect(updated.completed_at).toBeTruthy();
  });
});

describe("computeBaseline", () => {
  it("computes baseline from completed tasks", () => {
    createDoneTask("Task A", { cost: 2.0, duration: 20000, tokens: 8000, attempts: 1 });
    createDoneTask("Task B", { cost: 4.0, duration: 40000, tokens: 12000, attempts: 2 });
    createFailedTask("Task C");

    const baseline = computeBaseline(db);
    expect(baseline.sample_size).toBe(3);
    expect(baseline.completion_rate).toBeCloseTo(2 / 3);
    expect(baseline.retry_rate).toBeCloseTo(2 / 3); // task B (2 attempts) + task C (5 attempts)
    expect(baseline.cost_per_task).toBeCloseTo(2.0); // (2 + 4 + 0) / 3
  });

  it("filters by task type", () => {
    createDoneTask("auth: login", { cost: 3.0 });
    createDoneTask("auth: signup", { cost: 5.0 });
    createDoneTask("ui: button", { cost: 1.0 });

    const authBaseline = computeBaseline(db, "auth");
    expect(authBaseline.sample_size).toBe(2);
    expect(authBaseline.cost_per_task).toBeCloseTo(4.0); // (3 + 5) / 2
  });

  it("returns defaults for empty database", () => {
    const baseline = computeBaseline(db);
    expect(baseline.sample_size).toBe(0);
    expect(baseline.completion_rate).toBe(0);
    expect(baseline.cost_per_task).toBe(0);
    expect(baseline.review_pass_rate).toBe(1.0); // no reviews = 100%
  });
});

describe("getBaseline", () => {
  it("returns a specific metric value", () => {
    createDoneTask("Task A", { cost: 3.0 });
    createDoneTask("Task B", { cost: 5.0 });

    const cost = getBaseline(db, "cost_per_task");
    expect(cost).toBeCloseTo(4.0);
  });
});

describe("compareMetrics", () => {
  it("detects improvement in lower-is-better metric", () => {
    const baseline = [10, 12, 8, 11, 9];
    const experiment = [6, 7, 5, 6, 7];

    const result = compareMetrics(baseline, experiment, "cost_per_task");
    expect(result.baseline_mean).toBe(10);
    expect(result.experiment_mean).toBe(6.2);
    expect(result.improvement_pct).toBeGreaterThan(0);
    expect(result.sigma).toBeGreaterThan(0);
    expect(result.regressed).toBe(false);
  });

  it("detects improvement in higher-is-better metric", () => {
    const baseline = [0.6, 0.7, 0.5, 0.65, 0.55];
    const experiment = [0.9, 0.85, 0.95, 0.88, 0.92];

    const result = compareMetrics(baseline, experiment, "completion_rate");
    expect(result.improvement_pct).toBeGreaterThan(0);
    expect(result.sigma).toBeGreaterThan(0);
    expect(result.regressed).toBe(false);
  });

  it("detects regression", () => {
    const baseline = [5, 6, 5, 5, 6];
    const experiment = [10, 11, 12, 10, 11];

    const result = compareMetrics(baseline, experiment, "cost_per_task");
    expect(result.regressed).toBe(true);
    expect(result.improvement_pct).toBeLessThan(0);
  });

  it("handles identical distributions", () => {
    const values = [10, 10, 10, 10, 10];

    const result = compareMetrics(values, values, "cost_per_task");
    expect(result.improvement_pct).toBe(0);
    expect(result.sigma).toBe(0);
    expect(result.passes_1sigma).toBe(false);
    expect(result.passes_2sigma).toBe(false);
    expect(result.regressed).toBe(false);
  });
});

describe("evaluateExperiment", () => {
  it("marks experiment as confirmed when 2-sigma improvement", () => {
    // Create baseline tasks (high cost)
    for (let i = 0; i < 10; i++) {
      createDoneTask(`baseline-${i}`, { cost: 10 + Math.random() * 0.5 });
    }

    const exp = createExperiment(db, {
      observation: "High cost",
      hypothesis: "New prompt reduces cost",
      prediction: "cost drops 50%",
      change_description: "Shorter prompt",
    });

    // Create experiment tasks (low cost) — note these are also in the DB
    const experimentIds: string[] = [];
    for (let i = 0; i < 5; i++) {
      const t = createDoneTask(`experiment-${i}`, { cost: 5 + Math.random() * 0.5 });
      experimentIds.push(t.id);
    }

    const result = evaluateExperiment(db, exp.id, "cost_per_task", experimentIds);
    expect(result.outcome).toBe("confirmed");
    expect(result.kept).toBe(true);
    expect(result.comparisons["cost_per_task"]).toBeDefined();
  });

  it("marks experiment as regressed when metrics worsen", () => {
    // Create baseline tasks (low cost)
    for (let i = 0; i < 10; i++) {
      createDoneTask(`baseline-${i}`, { cost: 2 });
    }

    const exp = createExperiment(db, {
      observation: "O",
      hypothesis: "H",
      prediction: "P",
      change_description: "C",
    });

    // Create experiment tasks (much higher cost)
    const experimentIds: string[] = [];
    for (let i = 0; i < 5; i++) {
      const t = createDoneTask(`experiment-${i}`, { cost: 20 });
      experimentIds.push(t.id);
    }

    const result = evaluateExperiment(db, exp.id, "cost_per_task", experimentIds);
    expect(result.outcome).toBe("regressed");
    expect(result.kept).toBe(false);
  });
});

describe("shouldAbortSelfImprovement", () => {
  it("returns false with fewer than 5 experiments", () => {
    for (let i = 0; i < 4; i++) {
      const exp = createExperiment(db, {
        observation: `O${i}`,
        hypothesis: `H${i}`,
        prediction: `P${i}`,
        change_description: `C${i}`,
      });
      updateExperimentOutcome(db, exp.id, "neutral", false);
    }
    expect(shouldAbortSelfImprovement(db)).toBe(false);
  });

  it("returns true after 5 consecutive failures", () => {
    for (let i = 0; i < 5; i++) {
      const exp = createExperiment(db, {
        observation: `O${i}`,
        hypothesis: `H${i}`,
        prediction: `P${i}`,
        change_description: `C${i}`,
      });
      updateExperimentOutcome(db, exp.id, i % 2 === 0 ? "neutral" : "regressed", false);
    }
    expect(shouldAbortSelfImprovement(db)).toBe(true);
  });

  it("returns false if any recent experiment succeeded", () => {
    for (let i = 0; i < 4; i++) {
      const exp = createExperiment(db, {
        observation: `O${i}`,
        hypothesis: `H${i}`,
        prediction: `P${i}`,
        change_description: `C${i}`,
      });
      updateExperimentOutcome(db, exp.id, "neutral", false);
    }
    // 5th experiment succeeds
    const exp = createExperiment(db, {
      observation: "O5",
      hypothesis: "H5",
      prediction: "P5",
      change_description: "C5",
    });
    updateExperimentOutcome(db, exp.id, "confirmed", true);

    expect(shouldAbortSelfImprovement(db)).toBe(false);
  });
});

describe("getExperimentResults", () => {
  it("returns null for nonexistent experiment", () => {
    expect(getExperimentResults(db, 999)).toBeNull();
  });

  it("returns experiment with reconstructed comparisons", () => {
    const exp = createExperiment(db, {
      observation: "O",
      hypothesis: "H",
      prediction: "P",
      change_description: "C",
    });

    updateExperimentMetrics(
      db,
      exp.id,
      { cost_per_task: 10.0, completion_rate: 0.8 },
      { cost_per_task: 7.0, completion_rate: 0.9 },
    );
    updateExperimentOutcome(db, exp.id, "preliminary", true);

    const results = getExperimentResults(db, exp.id)!;
    expect(results.experiment.outcome).toBe("preliminary");
    expect(results.experiment.kept).toBe(true);
    expect(results.comparisons["cost_per_task"]).toBeDefined();
    expect(results.comparisons["cost_per_task"].improvement_pct).toBeGreaterThan(0);
  });
});
