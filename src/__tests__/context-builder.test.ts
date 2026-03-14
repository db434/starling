import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "fs";
import path from "path";
import os from "os";
import {
  buildTaskContext,
  detectTechStack,
  detectVerificationCommands,
} from "../context-builder.js";
import type { Task } from "../types.js";

let tmpDir: string;

function makeTask(overrides: Partial<Task> = {}): Task {
  return {
    id: "test-task-id",
    parent_id: null,
    title: "Test task",
    description: "A test description",
    acceptance_criteria: ["tests pass", "lint clean"],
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
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
    completed_at: null,
    ...overrides,
  };
}

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "conductor-test-"));
});

afterEach(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe("detectTechStack", () => {
  it("detects TypeScript and Vitest", () => {
    fs.writeFileSync(
      path.join(tmpDir, "package.json"),
      JSON.stringify({
        dependencies: {},
        devDependencies: { typescript: "^5.0.0", vitest: "^1.0.0" },
      }),
    );
    const stack = detectTechStack(tmpDir);
    expect(stack).toContain("TypeScript");
    expect(stack).toContain("Vitest");
  });

  it("detects Next.js with ESLint", () => {
    fs.writeFileSync(
      path.join(tmpDir, "package.json"),
      JSON.stringify({
        dependencies: { next: "^14.0.0", react: "^18.0.0" },
        devDependencies: { eslint: "^8.0.0" },
      }),
    );
    const stack = detectTechStack(tmpDir);
    expect(stack).toContain("Next.js");
    expect(stack).toContain("ESLint");
    // Should not double-detect React when Next.js is present
    expect(stack).not.toContain("React");
  });

  it("returns empty array for repos without package.json", () => {
    expect(detectTechStack(tmpDir)).toEqual([]);
  });
});

describe("detectVerificationCommands", () => {
  it("detects build, lint, and test scripts", () => {
    fs.writeFileSync(
      path.join(tmpDir, "package.json"),
      JSON.stringify({
        scripts: {
          build: "tsc",
          lint: "eslint .",
          test: "vitest run",
        },
      }),
    );
    const commands = detectVerificationCommands(tmpDir);
    expect(commands).toHaveLength(3);
    expect(commands.map((c) => c.name)).toEqual(["build", "lint", "test"]);
  });

  it("includes typecheck if present", () => {
    fs.writeFileSync(
      path.join(tmpDir, "package.json"),
      JSON.stringify({
        scripts: {
          typecheck: "tsc --noEmit",
          lint: "eslint .",
          test: "vitest run",
        },
      }),
    );
    const commands = detectVerificationCommands(tmpDir);
    expect(commands.map((c) => c.name)).toEqual([
      "typecheck",
      "lint",
      "test",
    ]);
  });

  it("returns empty for missing package.json", () => {
    expect(detectVerificationCommands(tmpDir)).toEqual([]);
  });
});

describe("buildTaskContext", () => {
  it("builds complete context from task and repo", () => {
    fs.writeFileSync(
      path.join(tmpDir, "package.json"),
      JSON.stringify({
        dependencies: {},
        devDependencies: { typescript: "^5.0.0", vitest: "^1.0.0" },
        scripts: { build: "tsc", test: "vitest run" },
      }),
    );

    const task = makeTask({
      allowed_paths: ["src/auth/"],
      acceptance_criteria: ["auth endpoint works"],
    });

    const ctx = buildTaskContext(task, tmpDir);

    expect(ctx.task.id).toBe("test-task-id");
    expect(ctx.task.title).toBe("Test task");
    expect(ctx.task.acceptance_criteria).toEqual(["auth endpoint works"]);
    expect(ctx.scope.allowed_paths).toEqual(["src/auth/"]);
    expect(ctx.constraints.must_not).toContain(
      "Disable or skip existing tests",
    );
    expect(ctx.constraints.verification_commands).toHaveLength(2);
    expect(ctx.context.tech_stack).toContain("TypeScript");
    expect(ctx.context.prior_feedback).toBeNull();
  });

  it("includes prior feedback when provided", () => {
    fs.writeFileSync(
      path.join(tmpDir, "package.json"),
      JSON.stringify({ scripts: {} }),
    );

    const task = makeTask();
    const ctx = buildTaskContext(task, tmpDir, "Build failed: missing import");

    expect(ctx.context.prior_feedback).toBe("Build failed: missing import");
  });

  it("reads CLAUDE.md as project conventions", () => {
    fs.writeFileSync(
      path.join(tmpDir, "package.json"),
      JSON.stringify({ scripts: {} }),
    );
    fs.writeFileSync(
      path.join(tmpDir, "CLAUDE.md"),
      "# Project Conventions\n\nUse strict mode.",
    );

    const task = makeTask();
    const ctx = buildTaskContext(task, tmpDir);

    expect(ctx.context.project_conventions).toContain("Use strict mode");
  });

  it("finds relevant files in allowed paths", () => {
    fs.writeFileSync(
      path.join(tmpDir, "package.json"),
      JSON.stringify({ scripts: {} }),
    );
    const srcDir = path.join(tmpDir, "src", "auth");
    fs.mkdirSync(srcDir, { recursive: true });
    fs.writeFileSync(path.join(srcDir, "handler.ts"), "export {}");
    fs.writeFileSync(path.join(srcDir, "types.ts"), "export {}");

    const task = makeTask({ allowed_paths: ["src/auth/"] });
    const ctx = buildTaskContext(task, tmpDir);

    expect(ctx.scope.relevant_files).toContain("src/auth/handler.ts");
    expect(ctx.scope.relevant_files).toContain("src/auth/types.ts");
  });

  it("finds relevant test files", () => {
    fs.writeFileSync(
      path.join(tmpDir, "package.json"),
      JSON.stringify({ scripts: {} }),
    );
    const testDir = path.join(tmpDir, "src", "__tests__");
    fs.mkdirSync(testDir, { recursive: true });
    fs.writeFileSync(path.join(testDir, "auth.test.ts"), "test('x', () => {})");

    const task = makeTask({ allowed_paths: ["src/auth/"] });
    const ctx = buildTaskContext(task, tmpDir);

    expect(ctx.scope.relevant_test_files).toContain(
      "src/__tests__/auth.test.ts",
    );
  });
});
