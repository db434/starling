import { execFile } from "child_process";
import type { VerificationCommand } from "./context-builder.js";

/** Result of a single verification step (build, lint, test, etc.). */
export interface StepResult {
  name: string;
  passed: boolean;
  exit_code: number;
  stdout: string;
  stderr: string;
  duration_ms: number;
}

/** Result of the full verification pipeline. */
export interface VerificationResult {
  passed: boolean;
  steps: StepResult[];
  duration_ms: number;
}

/** Execute a single command and capture result. */
function runCommand(
  command: string,
  args: string[],
  cwd: string,
  timeoutMs: number = 300_000, // 5 min default
): Promise<{ exit_code: number; stdout: string; stderr: string; duration_ms: number }> {
  return new Promise((resolve) => {
    const start = Date.now();
    const proc = execFile(
      command,
      args,
      {
        cwd,
        timeout: timeoutMs,
        maxBuffer: 10 * 1024 * 1024, // 10MB
        env: { ...process.env, FORCE_COLOR: "0", CI: "true" },
      },
      (error, stdout, stderr) => {
        const duration_ms = Date.now() - start;
        const exit_code = error ? (error as any).code ?? 1 : 0;
        // Node's execFile sets code to string 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' etc.
        // Normalize to a number.
        const numericCode =
          typeof exit_code === "number" ? exit_code : 1;
        resolve({
          exit_code: numericCode,
          stdout: stdout ?? "",
          stderr: stderr ?? "",
          duration_ms,
        });
      },
    );
  });
}

/**
 * Run the verification pipeline: execute each command in order.
 * Stops at first failure (fail-fast) unless `continueOnFailure` is set.
 */
export async function runVerification(
  commands: VerificationCommand[],
  cwd: string,
  options?: {
    continueOnFailure?: boolean;
    timeoutMs?: number;
  },
): Promise<VerificationResult> {
  const steps: StepResult[] = [];
  const pipelineStart = Date.now();
  let allPassed = true;

  for (const cmd of commands) {
    const result = await runCommand(
      cmd.command,
      cmd.args,
      cwd,
      options?.timeoutMs,
    );
    const passed = result.exit_code === 0;
    steps.push({
      name: cmd.name,
      passed,
      exit_code: result.exit_code,
      stdout: result.stdout,
      stderr: result.stderr,
      duration_ms: result.duration_ms,
    });

    if (!passed) {
      allPassed = false;
      if (!options?.continueOnFailure) break;
    }
  }

  return {
    passed: allPassed,
    steps,
    duration_ms: Date.now() - pipelineStart,
  };
}

/** Format verification result as a concise feedback string for retry. */
export function formatVerificationFeedback(result: VerificationResult): string {
  const lines: string[] = [];

  for (const step of result.steps) {
    if (step.passed) {
      lines.push(`✓ ${step.name} passed (${step.duration_ms}ms)`);
    } else {
      lines.push(`✗ ${step.name} FAILED (exit code ${step.exit_code})`);
      // Include stderr first (usually more informative), then stdout
      const output = (step.stderr || step.stdout).trim();
      if (output) {
        // Truncate to avoid blowing up context
        const truncated =
          output.length > 3000
            ? output.slice(-3000) + "\n... (truncated, showing last 3000 chars)"
            : output;
        lines.push(truncated);
      }
    }
  }

  return lines.join("\n");
}
