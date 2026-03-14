import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "fs";
import path from "path";
import os from "os";
import {
  runVerification,
  formatVerificationFeedback,
} from "../verification.js";
import type { VerificationCommand } from "../context-builder.js";

let tmpDir: string;

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "conductor-verify-"));
});

afterEach(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe("runVerification", () => {
  it("passes when all commands succeed", async () => {
    const commands: VerificationCommand[] = [
      { name: "echo-test", command: "echo", args: ["hello"] },
      { name: "true-test", command: "true", args: [] },
    ];

    const result = await runVerification(commands, tmpDir);
    expect(result.passed).toBe(true);
    expect(result.steps).toHaveLength(2);
    expect(result.steps[0].passed).toBe(true);
    expect(result.steps[0].stdout.trim()).toBe("hello");
    expect(result.steps[1].passed).toBe(true);
  });

  it("fails fast on first failure by default", async () => {
    const commands: VerificationCommand[] = [
      { name: "fail", command: "false", args: [] },
      { name: "should-not-run", command: "echo", args: ["ran"] },
    ];

    const result = await runVerification(commands, tmpDir);
    expect(result.passed).toBe(false);
    expect(result.steps).toHaveLength(1); // stopped at first failure
    expect(result.steps[0].name).toBe("fail");
    expect(result.steps[0].passed).toBe(false);
  });

  it("continues on failure when configured", async () => {
    const commands: VerificationCommand[] = [
      { name: "fail", command: "false", args: [] },
      { name: "pass", command: "true", args: [] },
    ];

    const result = await runVerification(commands, tmpDir, {
      continueOnFailure: true,
    });
    expect(result.passed).toBe(false);
    expect(result.steps).toHaveLength(2);
    expect(result.steps[0].passed).toBe(false);
    expect(result.steps[1].passed).toBe(true);
  });

  it("captures stderr from failing commands", async () => {
    // Write a small script that writes to stderr
    const script = path.join(tmpDir, "fail.sh");
    fs.writeFileSync(script, '#!/bin/bash\necho "error msg" >&2\nexit 1\n');
    fs.chmodSync(script, 0o755);

    const commands: VerificationCommand[] = [
      { name: "custom-fail", command: "bash", args: [script] },
    ];

    const result = await runVerification(commands, tmpDir);
    expect(result.passed).toBe(false);
    expect(result.steps[0].stderr.trim()).toBe("error msg");
  });

  it("records duration for each step", async () => {
    const commands: VerificationCommand[] = [
      { name: "fast", command: "true", args: [] },
    ];

    const result = await runVerification(commands, tmpDir);
    expect(result.steps[0].duration_ms).toBeGreaterThanOrEqual(0);
    expect(result.duration_ms).toBeGreaterThanOrEqual(0);
  });
});

describe("formatVerificationFeedback", () => {
  it("formats passing results", () => {
    const feedback = formatVerificationFeedback({
      passed: true,
      duration_ms: 1000,
      steps: [
        {
          name: "build",
          passed: true,
          exit_code: 0,
          stdout: "",
          stderr: "",
          duration_ms: 500,
        },
        {
          name: "test",
          passed: true,
          exit_code: 0,
          stdout: "",
          stderr: "",
          duration_ms: 500,
        },
      ],
    });
    expect(feedback).toContain("build passed");
    expect(feedback).toContain("test passed");
  });

  it("formats failing results with error output", () => {
    const feedback = formatVerificationFeedback({
      passed: false,
      duration_ms: 1000,
      steps: [
        {
          name: "lint",
          passed: false,
          exit_code: 1,
          stdout: "",
          stderr: "src/foo.ts:5 missing semicolon",
          duration_ms: 200,
        },
      ],
    });
    expect(feedback).toContain("lint FAILED");
    expect(feedback).toContain("missing semicolon");
  });
});
