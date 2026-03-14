import { describe, it, expect } from "vitest";
import { selectModelTier, resolveModel, DEFAULT_MODELS } from "../model-router.js";
import type { Task } from "../types.js";

function makeTask(overrides: Partial<Task> = {}): Task {
  return {
    id: "test-id",
    parent_id: null,
    title: "Test task",
    description: "A simple task",
    acceptance_criteria: ["it works"],
    status: "ready",
    priority: "important",
    allowed_paths: null,
    assignee_agent_id: null,
    attempt_count: 0,
    max_attempts: 5,
    worktree_path: null,
    branch_name: null,
    commit_sha: null,
    tokens_used: 0,
    cost_usd: 0,
    duration_ms: 0,
    error_summary: null,
    created_at: "2026-01-01",
    updated_at: "2026-01-01",
    completed_at: null,
    ...overrides,
  };
}

describe("selectModelTier", () => {
  it("routes critical tasks to opus", () => {
    const task = makeTask({ priority: "critical" });
    expect(selectModelTier(task)).toBe("opus");
  });

  it("routes nice_to_have simple tasks to haiku", () => {
    const task = makeTask({
      priority: "nice_to_have",
      description: "Fix typo",
      acceptance_criteria: ["typo fixed"],
    });
    expect(selectModelTier(task)).toBe("haiku");
  });

  it("routes nice_to_have complex tasks to sonnet", () => {
    const task = makeTask({
      priority: "nice_to_have",
      description: "A".repeat(600),
      acceptance_criteria: Array(6).fill("criterion"),
    });
    expect(selectModelTier(task)).toBe("sonnet");
  });

  it("routes simple important tasks to haiku", () => {
    const task = makeTask({
      priority: "important",
      description: "Short task",
      acceptance_criteria: ["done"],
    });
    expect(selectModelTier(task)).toBe("haiku");
  });

  it("routes standard important tasks to sonnet", () => {
    const task = makeTask({
      priority: "important",
      description: "A medium-length task that requires implementing several things across the codebase. This needs careful thought about architecture and testing strategy, including edge cases.",
      acceptance_criteria: ["criterion 1", "criterion 2", "criterion 3"],
    });
    expect(selectModelTier(task)).toBe("sonnet");
  });

  it("routes complex important tasks to opus", () => {
    const task = makeTask({
      priority: "important",
      description: "A".repeat(1100),
      acceptance_criteria: Array(7).fill("criterion"),
    });
    expect(selectModelTier(task)).toBe("opus");
  });

  it("escalates model on retries", () => {
    const task = makeTask({
      priority: "important",
      attempt_count: 2,
      description: "Something that failed twice",
    });
    expect(selectModelTier(task)).toBe("opus");
  });

  it("does not escalate on first retry", () => {
    const task = makeTask({
      priority: "important",
      attempt_count: 1,
      description: "Short task",
      acceptance_criteria: ["done"],
    });
    // Should still route by normal signals, not escalate
    expect(selectModelTier(task)).toBe("haiku");
  });
});

describe("resolveModel", () => {
  it("returns CLI override when provided", () => {
    const task = makeTask({ priority: "critical" });
    expect(resolveModel(task, "my-custom-model")).toBe("my-custom-model");
  });

  it("routes to actual model ID when no override", () => {
    const task = makeTask({ priority: "critical" });
    expect(resolveModel(task, null)).toBe(DEFAULT_MODELS.opus);
  });

  it("uses custom model config", () => {
    const task = makeTask({ priority: "nice_to_have", description: "Fix typo" });
    const models = { haiku: "fast-model", sonnet: "mid-model", opus: "big-model" };
    expect(resolveModel(task, null, models)).toBe("fast-model");
  });
});
