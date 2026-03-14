import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "fs";
import path from "path";
import os from "os";
import { buildConflictPrompt, CONFLICT_OUTPUT_SCHEMA } from "../conflict-resolver.js";

let tmpDir: string;

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "conductor-conflict-"));
});

afterEach(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe("buildConflictPrompt", () => {
  it("includes task title and branch names", () => {
    const prompt = buildConflictPrompt({
      cwd: tmpDir,
      taskTitle: "Add auth middleware",
      branchName: "conductor/task-abc123",
      targetBranch: "main",
      conflictDetails: "CONFLICT (content): Merge conflict in src/auth.ts",
    });

    expect(prompt).toContain("Add auth middleware");
    expect(prompt).toContain("conductor/task-abc123");
    expect(prompt).toContain("main");
    expect(prompt).toContain("CONFLICT (content)");
  });

  it("includes conflict details", () => {
    const prompt = buildConflictPrompt({
      cwd: tmpDir,
      taskTitle: "Fix login",
      branchName: "fix-branch",
      targetBranch: "main",
      conflictDetails: "error: could not apply abc1234... Fix login\nCONFLICT (content): Merge conflict in src/login.ts\nAuto-merging src/utils.ts",
    });

    expect(prompt).toContain("could not apply abc1234");
    expect(prompt).toContain("Merge conflict in src/login.ts");
  });

  it("truncates very long conflict details", () => {
    const longDetails = "x".repeat(5000);
    const prompt = buildConflictPrompt({
      cwd: tmpDir,
      taskTitle: "Task",
      branchName: "branch",
      targetBranch: "main",
      conflictDetails: longDetails,
    });

    // Should truncate to 2000 chars
    expect(prompt.length).toBeLessThan(longDetails.length);
  });

  it("includes CLAUDE.md when present", () => {
    fs.writeFileSync(
      path.join(tmpDir, "CLAUDE.md"),
      "# Conventions\n\nUse strict TypeScript.",
    );

    const prompt = buildConflictPrompt({
      cwd: tmpDir,
      taskTitle: "Task",
      branchName: "branch",
      targetBranch: "main",
      conflictDetails: "conflict",
    });

    expect(prompt).toContain("Use strict TypeScript");
    expect(prompt).toContain("Project Conventions");
  });

  it("works without CLAUDE.md", () => {
    const prompt = buildConflictPrompt({
      cwd: tmpDir,
      taskTitle: "Task",
      branchName: "branch",
      targetBranch: "main",
      conflictDetails: "conflict",
    });

    expect(prompt).not.toContain("Project Conventions");
    expect(prompt).toContain("git rebase --continue");
  });

  it("includes resolution instructions", () => {
    const prompt = buildConflictPrompt({
      cwd: tmpDir,
      taskTitle: "Task",
      branchName: "branch",
      targetBranch: "main",
      conflictDetails: "conflict",
    });

    expect(prompt).toContain("git status");
    expect(prompt).toContain("git add");
    expect(prompt).toContain("git rebase --continue");
    expect(prompt).toContain("DO NOT delete code");
    expect(prompt).toContain("DO NOT introduce new features");
  });
});

describe("CONFLICT_OUTPUT_SCHEMA", () => {
  it("has required fields", () => {
    expect(CONFLICT_OUTPUT_SCHEMA.required).toContain("status");
    expect(CONFLICT_OUTPUT_SCHEMA.required).toContain("summary");
    expect(CONFLICT_OUTPUT_SCHEMA.required).toContain("files_resolved");
  });

  it("status enum has resolved and failed", () => {
    expect(CONFLICT_OUTPUT_SCHEMA.properties.status.enum).toEqual(["resolved", "failed"]);
  });
});
