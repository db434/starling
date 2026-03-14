import { describe, it, expect } from "vitest";
import { buildReviewPrompt, formatReviewFeedback, REVIEW_OUTPUT_SCHEMA } from "../review.js";
import type { TaskContext } from "../context-builder.js";
import type { ReviewOutput } from "../review.js";

function makeContext(overrides: Partial<TaskContext> = {}): TaskContext {
  return {
    task: {
      id: "task-1",
      title: "Add login endpoint",
      description: "Add POST /api/login with JWT auth",
      acceptance_criteria: ["returns 200 with valid creds", "returns 401 with invalid creds"],
      parent_task_id: null,
      priority: "important",
    },
    scope: {
      allowed_paths: ["src/auth/"],
      relevant_files: ["src/auth/handler.ts"],
      relevant_test_files: [],
    },
    constraints: {
      must_not: [],
      verification_commands: [],
    },
    context: {
      tech_stack: [],
      project_conventions: null,
      prior_feedback: null,
    },
    ...overrides,
  };
}

const sampleDiff = `diff --git a/src/auth/handler.ts b/src/auth/handler.ts
--- a/src/auth/handler.ts
+++ b/src/auth/handler.ts
@@ -0,0 +1,10 @@
+export function login(user: string, pass: string) {
+  if (user === "admin" && pass === "secret") {
+    return { status: 200, token: "jwt-token" };
+  }
+  return { status: 401 };
+}`;

describe("buildReviewPrompt", () => {
  it("includes task title and description", () => {
    const prompt = buildReviewPrompt(makeContext(), sampleDiff);
    expect(prompt).toContain("Add login endpoint");
    expect(prompt).toContain("POST /api/login with JWT auth");
  });

  it("includes acceptance criteria", () => {
    const prompt = buildReviewPrompt(makeContext(), sampleDiff);
    expect(prompt).toContain("returns 200 with valid creds");
    expect(prompt).toContain("returns 401 with invalid creds");
  });

  it("includes the diff", () => {
    const prompt = buildReviewPrompt(makeContext(), sampleDiff);
    expect(prompt).toContain("```diff");
    expect(prompt).toContain("export function login");
  });

  it("includes allowed scope", () => {
    const prompt = buildReviewPrompt(makeContext(), sampleDiff);
    expect(prompt).toContain("src/auth/");
  });

  it("includes review checklist", () => {
    const prompt = buildReviewPrompt(makeContext(), sampleDiff);
    expect(prompt).toContain("Review Checklist");
    expect(prompt).toContain("acceptance criteria");
  });
});

describe("formatReviewFeedback", () => {
  it("formats an approved review", () => {
    const review: ReviewOutput = {
      verdict: "approve",
      summary: "Code looks good.",
      issues: [],
      tests_assessment: "adequate",
      acceptance_criteria_met: true,
    };
    const feedback = formatReviewFeedback(review);
    expect(feedback).toContain("approve");
    expect(feedback).toContain("Code looks good.");
  });

  it("formats issues with severity and location", () => {
    const review: ReviewOutput = {
      verdict: "request_changes",
      summary: "Some issues found.",
      issues: [
        { severity: "critical", file: "src/auth/handler.ts", line: 5, description: "Hardcoded password" },
        { severity: "nit", description: "Missing docstring" },
      ],
      tests_assessment: "adequate",
      acceptance_criteria_met: true,
    };
    const feedback = formatReviewFeedback(review);
    expect(feedback).toContain("[critical] (src/auth/handler.ts:5)");
    expect(feedback).toContain("Hardcoded password");
    expect(feedback).toContain("[nit]");
    expect(feedback).toContain("Missing docstring");
  });

  it("notes unmet acceptance criteria", () => {
    const review: ReviewOutput = {
      verdict: "reject",
      summary: "Doesn't meet spec.",
      issues: [],
      tests_assessment: "adequate",
      acceptance_criteria_met: false,
    };
    const feedback = formatReviewFeedback(review);
    expect(feedback).toContain("acceptance criteria are met");
  });

  it("notes insufficient tests", () => {
    const review: ReviewOutput = {
      verdict: "request_changes",
      summary: "Tests need work.",
      issues: [],
      tests_assessment: "vacuous",
      acceptance_criteria_met: true,
    };
    const feedback = formatReviewFeedback(review);
    expect(feedback).toContain("vacuous");
    expect(feedback).toContain("Improve test coverage");
  });
});

describe("REVIEW_OUTPUT_SCHEMA", () => {
  it("has required fields", () => {
    expect(REVIEW_OUTPUT_SCHEMA.required).toContain("verdict");
    expect(REVIEW_OUTPUT_SCHEMA.required).toContain("summary");
    expect(REVIEW_OUTPUT_SCHEMA.required).toContain("issues");
    expect(REVIEW_OUTPUT_SCHEMA.required).toContain("tests_assessment");
    expect(REVIEW_OUTPUT_SCHEMA.required).toContain("acceptance_criteria_met");
  });

  it("defines verdict enum values", () => {
    expect(REVIEW_OUTPUT_SCHEMA.properties.verdict.enum).toEqual([
      "approve",
      "request_changes",
      "reject",
    ]);
  });
});
