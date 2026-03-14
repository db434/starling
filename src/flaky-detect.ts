/**
 * Flaky test detection — run the test suite multiple times and identify
 * tests that produce inconsistent results.
 *
 * Spec §Phase 1a: "run test suite 3x, identify inconsistent tests".
 *
 * The detector runs the test command N times, captures output, and diffs
 * the results. A test is "flaky" if it passes in some runs but fails in
 * others. The output is a set of flaky test identifiers that the
 * orchestrator can use to:
 *   1. Exclude flaky failures from blocking merges
 *   2. Report them for human attention
 */
import { execFile } from "child_process";
import { promisify } from "util";

const execFileAsync = promisify(execFile);

export interface FlakyDetectionResult {
  /** Total runs executed. */
  runs: number;
  /** Tests that passed in some runs but failed in others. */
  flaky_tests: string[];
  /** Tests that failed in ALL runs (consistently broken). */
  consistent_failures: string[];
  /** Whether the overall suite passed in at least one run. */
  suite_ever_passed: boolean;
  /** Duration of the full detection process. */
  duration_ms: number;
}

interface RunResult {
  passed: boolean;
  exit_code: number;
  stdout: string;
  stderr: string;
}

/**
 * Extract individual test names from test runner output.
 *
 * Supports Vitest/Jest output format:
 *   ✓ test name (5ms)
 *   ✗ test name (10ms)
 *   FAIL test name
 *   PASS test name
 */
function extractTestResults(output: string): Map<string, boolean> {
  const results = new Map<string, boolean>();
  const lines = output.split("\n");

  for (const line of lines) {
    const trimmed = line.trim();

    // Vitest/Jest: ✓ or √ for pass, ✗ or × or ✕ for fail
    const passMatch = trimmed.match(/^[✓√]\s+(.+?)(?:\s+\(\d+.*\))?$/);
    if (passMatch) {
      results.set(passMatch[1].trim(), true);
      continue;
    }

    const failMatch = trimmed.match(/^[✗×✕]\s+(.+?)(?:\s+\(\d+.*\))?$/);
    if (failMatch) {
      results.set(failMatch[1].trim(), false);
      continue;
    }

    // Jest verbose: PASS/FAIL prefix
    const jestPass = trimmed.match(/^PASS\s+(.+)$/);
    if (jestPass) {
      results.set(jestPass[1].trim(), true);
      continue;
    }

    const jestFail = trimmed.match(/^FAIL\s+(.+)$/);
    if (jestFail) {
      results.set(jestFail[1].trim(), false);
      continue;
    }
  }

  return results;
}

/** Run the test command once and capture output. */
async function runTests(
  command: string,
  args: string[],
  cwd: string,
  timeoutMs: number,
): Promise<RunResult> {
  try {
    const { stdout, stderr } = await execFileAsync(command, args, {
      cwd,
      timeout: timeoutMs,
      maxBuffer: 10 * 1024 * 1024,
      env: { ...process.env, FORCE_COLOR: "0", CI: "true" },
    });
    return { passed: true, exit_code: 0, stdout, stderr };
  } catch (err: any) {
    return {
      passed: false,
      exit_code: err.code ?? 1,
      stdout: err.stdout ?? "",
      stderr: err.stderr ?? "",
    };
  }
}

/**
 * Detect flaky tests by running the test suite multiple times.
 *
 * @param command - Test command (e.g., "npm")
 * @param args - Test arguments (e.g., ["test"])
 * @param cwd - Working directory
 * @param runs - Number of runs (default: 3)
 * @param timeoutMs - Timeout per run in ms (default: 5 minutes)
 */
export async function detectFlakyTests(
  command: string,
  args: string[],
  cwd: string,
  runs: number = 3,
  timeoutMs: number = 300_000,
): Promise<FlakyDetectionResult> {
  const start = Date.now();
  const allRunResults: RunResult[] = [];

  for (let i = 0; i < runs; i++) {
    const result = await runTests(command, args, cwd, timeoutMs);
    allRunResults.push(result);
  }

  // Aggregate test-level results across runs
  // Key: test name, Value: array of pass/fail per run
  const testOutcomes = new Map<string, boolean[]>();

  for (const run of allRunResults) {
    const output = run.stdout + "\n" + run.stderr;
    const testResults = extractTestResults(output);

    for (const [name, passed] of testResults) {
      if (!testOutcomes.has(name)) {
        testOutcomes.set(name, []);
      }
      testOutcomes.get(name)!.push(passed);
    }
  }

  // Classify tests
  const flaky: string[] = [];
  const consistentFailures: string[] = [];

  for (const [name, outcomes] of testOutcomes) {
    if (outcomes.length === 0) continue;

    // Test not seen in all runs — treat as flaky (intermittently skipped)
    if (outcomes.length < runs) {
      flaky.push(name);
      continue;
    }

    const allPassed = outcomes.every(Boolean);
    const allFailed = outcomes.every((o) => !o);

    if (!allPassed && !allFailed) {
      flaky.push(name);
    } else if (allFailed) {
      consistentFailures.push(name);
    }
  }

  // If we couldn't extract individual test names, fall back to
  // suite-level flakiness detection
  const suiteEverPassed = allRunResults.some((r) => r.passed);
  if (testOutcomes.size === 0 && !allRunResults.every((r) => r.passed) && suiteEverPassed) {
    // Suite is flaky but we can't identify which tests
    // Return empty flaky_tests — caller should handle this case
  }

  return {
    runs,
    flaky_tests: flaky.sort(),
    consistent_failures: consistentFailures.sort(),
    suite_ever_passed: suiteEverPassed,
    duration_ms: Date.now() - start,
  };
}

/**
 * Check if a verification failure might be due to a known flaky test.
 *
 * Compares the failing output against the list of known flaky test names.
 * Returns true if ALL failures are from known flaky tests.
 */
export function isOnlyFlakyFailures(
  output: string,
  knownFlaky: Set<string>,
): boolean {
  if (knownFlaky.size === 0) return false;

  const testResults = extractTestResults(output);
  const failures: string[] = [];

  for (const [name, passed] of testResults) {
    if (!passed) {
      failures.push(name);
    }
  }

  if (failures.length === 0) return false;

  return failures.every((name) => knownFlaky.has(name));
}
