/**
 * Integration test: spawns a real Claude worker on a trivial task.
 *
 * This test requires:
 * - Claude CLI installed
 * - Valid API key configured
 * - Network access
 *
 * Run with: INTEGRATION=1 npx vitest run src/__tests__/integration.test.ts
 * Skipped by default in CI / normal test runs.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "fs";
import path from "path";
import os from "os";
import { execFileSync } from "child_process";
import { buildTaskContext } from "../context-builder.js";
import { runVerification } from "../verification.js";
import { spawnWorker } from "../worker.js";
import type { Task } from "../types.js";

const SKIP = !process.env.INTEGRATION;

function makeTask(tmpDir: string): Task {
  return {
    id: "integration-test-task",
    parent_id: null,
    title: "Add a greet function",
    description:
      "Create a file src/greet.ts that exports a function greet(name: string): string which returns 'Hello, {name}!'",
    acceptance_criteria: [
      "src/greet.ts exists and exports greet function",
      "greet('World') returns 'Hello, World!'",
    ],
    status: "ready",
    priority: "important",
    allowed_paths: ["src/"],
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
  };
}

describe.skipIf(SKIP)("integration: spawn worker on trivial task", () => {
  let tmpDir: string;

  beforeEach(() => {
    // Create a temp repo with a basic TypeScript project
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "conductor-int-"));

    fs.writeFileSync(
      path.join(tmpDir, "package.json"),
      JSON.stringify({
        name: "test-project",
        type: "module",
        scripts: {
          build: "tsc",
          test: "echo 'no tests yet'",
        },
        devDependencies: {
          typescript: "^5.0.0",
        },
      }),
    );

    fs.writeFileSync(
      path.join(tmpDir, "tsconfig.json"),
      JSON.stringify({
        compilerOptions: {
          target: "ES2022",
          module: "ES2022",
          moduleResolution: "bundler",
          outDir: "dist",
          rootDir: "src",
          strict: true,
        },
        include: ["src/**/*"],
      }),
    );

    fs.mkdirSync(path.join(tmpDir, "src"), { recursive: true });

    // Initialize git repo
    execFileSync("git", ["init"], { cwd: tmpDir });
    execFileSync("git", ["add", "."], { cwd: tmpDir });
    execFileSync("git", ["commit", "-m", "init"], { cwd: tmpDir });

    // Install deps
    execFileSync("npm", ["install"], { cwd: tmpDir, timeout: 30000 });
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("spawns a worker that creates greet.ts", { timeout: 120_000 }, async () => {
      const task = makeTask(tmpDir);
      const ctx = buildTaskContext(task, tmpDir);

      const result = await spawnWorker(ctx, {
        cwd: tmpDir,
        model: "claude-sonnet-4-6",
        maxBudgetUsd: 0.50,
        maxTurns: 30,
        enforceScope: true,
        ephemeral: true,
      });

      // The worker should have completed
      expect(result.success).toBe(true);
      expect(result.cost_usd).toBeGreaterThan(0);
      expect(result.duration_ms).toBeGreaterThan(0);

      // Check that greet.ts was created
      const greetPath = path.join(tmpDir, "src", "greet.ts");
      expect(fs.existsSync(greetPath)).toBe(true);

      // Check structured output
      if (result.output) {
        expect(result.output.status).toBe("completed");
        expect(result.output.files_changed.length).toBeGreaterThan(0);
      }
  });
});
