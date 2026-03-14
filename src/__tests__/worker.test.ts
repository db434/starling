import { describe, it, expect } from "vitest";
import { buildWorkerPrompt, WORKER_OUTPUT_SCHEMA } from "../worker.js";
import type { TaskContext } from "../context-builder.js";

function makeContext(overrides: Partial<TaskContext> = {}): TaskContext {
  return {
    task: {
      id: "task-1",
      title: "Implement login endpoint",
      description: "Add POST /api/login with JWT",
      acceptance_criteria: ["returns 200 with valid creds", "returns 401 with invalid creds"],
      parent_task_id: null,
      priority: "important",
    },
    scope: {
      allowed_paths: ["src/auth/"],
      relevant_files: ["src/auth/handler.ts"],
      relevant_test_files: ["src/__tests__/auth.test.ts"],
    },
    constraints: {
      must_not: ["Disable or skip existing tests", "Add new dependencies without justification"],
      verification_commands: [
        { name: "build", command: "npm", args: ["run", "build"] },
        { name: "test", command: "npm", args: ["test"] },
      ],
    },
    context: {
      tech_stack: ["TypeScript", "Express.js"],
      project_conventions: null,
      prior_feedback: null,
    },
    ...overrides,
  };
}

describe("buildWorkerPrompt", () => {
  it("includes task title and description", () => {
    const prompt = buildWorkerPrompt(makeContext());
    expect(prompt).toContain("Implement login endpoint");
    expect(prompt).toContain("Add POST /api/login with JWT");
  });

  it("includes acceptance criteria", () => {
    const prompt = buildWorkerPrompt(makeContext());
    expect(prompt).toContain("returns 200 with valid creds");
    expect(prompt).toContain("returns 401 with invalid creds");
  });

  it("includes scope constraints", () => {
    const prompt = buildWorkerPrompt(makeContext());
    expect(prompt).toContain("src/auth/");
    expect(prompt).toContain("DO NOT: Disable or skip existing tests");
  });

  it("includes verification commands", () => {
    const prompt = buildWorkerPrompt(makeContext());
    expect(prompt).toContain("build: `npm run build`");
    expect(prompt).toContain("test: `npm test`");
  });

  it("includes relevant files", () => {
    const prompt = buildWorkerPrompt(makeContext());
    expect(prompt).toContain("src/auth/handler.ts");
    expect(prompt).toContain("src/__tests__/auth.test.ts");
  });

  it("includes prior feedback when present", () => {
    const ctx = makeContext({
      context: {
        tech_stack: [],
        project_conventions: null,
        prior_feedback: "Build failed: cannot find module 'jsonwebtoken'",
      },
    });
    const prompt = buildWorkerPrompt(ctx);
    expect(prompt).toContain("Feedback from Previous Attempt");
    expect(prompt).toContain("cannot find module 'jsonwebtoken'");
  });

  it("omits feedback section when no prior feedback", () => {
    const prompt = buildWorkerPrompt(makeContext());
    expect(prompt).not.toContain("Feedback from Previous Attempt");
  });
});

describe("WORKER_OUTPUT_SCHEMA", () => {
  it("has required fields", () => {
    expect(WORKER_OUTPUT_SCHEMA.required).toContain("status");
    expect(WORKER_OUTPUT_SCHEMA.required).toContain("summary");
    expect(WORKER_OUTPUT_SCHEMA.required).toContain("files_changed");
    expect(WORKER_OUTPUT_SCHEMA.required).toContain("tests_added");
  });

  it("defines status enum values", () => {
    expect(WORKER_OUTPUT_SCHEMA.properties.status.enum).toEqual([
      "completed",
      "blocked",
      "failed",
    ]);
  });
});
