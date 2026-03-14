import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "fs";
import path from "path";
import os from "os";
import {
  buildTaskContext,
  detectTechStack,
  detectVerificationCommands,
  filterByTier,
  generateRepoMap,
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

  it("assigns correct tiers to commands", () => {
    fs.writeFileSync(
      path.join(tmpDir, "package.json"),
      JSON.stringify({
        scripts: {
          build: "tsc",
          typecheck: "tsc --noEmit",
          lint: "eslint .",
          test: "vitest run",
        },
      }),
    );
    const commands = detectVerificationCommands(tmpDir);
    const buildCmd = commands.find((c) => c.name === "build");
    const typecheckCmd = commands.find((c) => c.name === "typecheck");
    const lintCmd = commands.find((c) => c.name === "lint");
    const testCmd = commands.find((c) => c.name === "test");

    expect(buildCmd!.tier).toBe("full");
    expect(typecheckCmd!.tier).toBe("fast");
    expect(lintCmd!.tier).toBe("fast");
    expect(testCmd!.tier).toBe("full");
  });
});

describe("filterByTier", () => {
  it("returns only fast commands for fast tier", () => {
    const commands = [
      { name: "typecheck", command: "npm", args: ["run", "typecheck"], tier: "fast" as const },
      { name: "lint", command: "npm", args: ["run", "lint"], tier: "fast" as const },
      { name: "build", command: "npm", args: ["run", "build"], tier: "full" as const },
      { name: "test", command: "npm", args: ["test"], tier: "full" as const },
    ];

    const fast = filterByTier(commands, "fast");
    expect(fast).toHaveLength(2);
    expect(fast.map((c) => c.name)).toEqual(["typecheck", "lint"]);
  });

  it("returns all commands for full tier", () => {
    const commands = [
      { name: "typecheck", command: "npm", args: ["run", "typecheck"], tier: "fast" as const },
      { name: "build", command: "npm", args: ["run", "build"], tier: "full" as const },
    ];

    const full = filterByTier(commands, "full");
    expect(full).toHaveLength(2);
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

  it("includes repo map in context", () => {
    fs.writeFileSync(
      path.join(tmpDir, "package.json"),
      JSON.stringify({ scripts: {} }),
    );
    const srcDir = path.join(tmpDir, "src");
    fs.mkdirSync(srcDir, { recursive: true });
    fs.writeFileSync(path.join(srcDir, "index.ts"), "export {}");

    const task = makeTask();
    const ctx = buildTaskContext(task, tmpDir);

    expect(ctx.context.repo_map).not.toBeNull();
    expect(ctx.context.repo_map).toContain("src/");
  });
});

describe("generateRepoMap", () => {
  it("generates a tree of directories and files", () => {
    fs.mkdirSync(path.join(tmpDir, "src", "auth"), { recursive: true });
    fs.mkdirSync(path.join(tmpDir, "src", "db"), { recursive: true });
    fs.writeFileSync(path.join(tmpDir, "src", "auth", "handler.ts"), "");
    fs.writeFileSync(path.join(tmpDir, "src", "db", "schema.ts"), "");
    fs.writeFileSync(path.join(tmpDir, "package.json"), "{}");

    const map = generateRepoMap(tmpDir);
    expect(map).not.toBeNull();
    expect(map).toContain("src/");
    expect(map).toContain("auth/");
    expect(map).toContain("handler.ts");
    expect(map).toContain("package.json");
  });

  it("ignores node_modules and .git", () => {
    fs.mkdirSync(path.join(tmpDir, "node_modules", "foo"), { recursive: true });
    fs.mkdirSync(path.join(tmpDir, ".git", "objects"), { recursive: true });
    fs.mkdirSync(path.join(tmpDir, "src"), { recursive: true });
    fs.writeFileSync(path.join(tmpDir, "src", "index.ts"), "");

    const map = generateRepoMap(tmpDir);
    expect(map).toContain("src/");
    expect(map).not.toContain("node_modules");
    expect(map).not.toContain(".git");
  });

  it("returns null for empty directories", () => {
    const map = generateRepoMap(tmpDir);
    expect(map).toBeNull();
  });

  it("respects maxDepth", () => {
    fs.mkdirSync(path.join(tmpDir, "a", "b", "c", "d"), { recursive: true });
    fs.writeFileSync(path.join(tmpDir, "a", "b", "c", "d", "deep.ts"), "");

    const shallow = generateRepoMap(tmpDir, 2);
    expect(shallow).toContain("a/");
    expect(shallow).toContain("b/");
    // c/ should not appear at depth 2
    expect(shallow).not.toContain("deep.ts");
  });
});
