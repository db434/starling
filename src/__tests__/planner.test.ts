import { describe, it, expect } from "vitest";
import { buildPlannerPrompt, PLAN_OUTPUT_SCHEMA } from "../planner.js";

describe("buildPlannerPrompt", () => {
  it("includes the goal", () => {
    const prompt = buildPlannerPrompt("Add authentication to the API");
    expect(prompt).toContain("Add authentication to the API");
  });

  it("includes decomposition instructions", () => {
    const prompt = buildPlannerPrompt("Build a feature");
    expect(prompt).toContain("Task Decomposition");
    expect(prompt).toContain("acceptance criteria");
    expect(prompt).toContain("allowed_paths");
  });

  it("includes additional context when provided", () => {
    const prompt = buildPlannerPrompt("Add auth", "We use JWT tokens with RSA256");
    expect(prompt).toContain("Additional Context");
    expect(prompt).toContain("JWT tokens with RSA256");
  });

  it("omits context section when not provided", () => {
    const prompt = buildPlannerPrompt("Add auth");
    expect(prompt).not.toContain("Additional Context");
  });

  it("includes constraints about task size", () => {
    const prompt = buildPlannerPrompt("Big feature");
    expect(prompt).toContain("> 10 files");
    expect(prompt).toContain("circular dependencies");
  });

  it("requires specific acceptance criteria", () => {
    const prompt = buildPlannerPrompt("Add feature");
    expect(prompt).toContain("verifiable");
    expect(prompt).toContain("npm test");
  });
});

describe("PLAN_OUTPUT_SCHEMA", () => {
  it("requires tasks and reasoning", () => {
    expect(PLAN_OUTPUT_SCHEMA.required).toContain("tasks");
    expect(PLAN_OUTPUT_SCHEMA.required).toContain("reasoning");
  });

  it("defines task structure with required fields", () => {
    const taskSchema = PLAN_OUTPUT_SCHEMA.properties.tasks.items;
    expect(taskSchema.required).toContain("title");
    expect(taskSchema.required).toContain("description");
    expect(taskSchema.required).toContain("acceptance_criteria");
    expect(taskSchema.required).toContain("priority");
    expect(taskSchema.required).toContain("allowed_paths");
    expect(taskSchema.required).toContain("depends_on");
  });

  it("defines priority enum", () => {
    const prioritySchema = PLAN_OUTPUT_SCHEMA.properties.tasks.items.properties.priority;
    expect(prioritySchema.enum).toEqual(["critical", "important", "nice_to_have"]);
  });
});
