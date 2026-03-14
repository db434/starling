import { describe, it, expect } from "vitest";
import { isOnlyFlakyFailures } from "../flaky-detect.js";

describe("isOnlyFlakyFailures", () => {
  const knownFlaky = new Set(["should handle timeout", "flaky network test"]);

  it("returns true when all failures are known flaky", () => {
    const output = [
      "✓ should add numbers (2ms)",
      "✗ should handle timeout (15ms)",
      "✓ should subtract (1ms)",
    ].join("\n");

    expect(isOnlyFlakyFailures(output, knownFlaky)).toBe(true);
  });

  it("returns false when there are non-flaky failures", () => {
    const output = [
      "✓ should add numbers (2ms)",
      "✗ should handle timeout (15ms)",
      "✗ real bug here (5ms)",
    ].join("\n");

    expect(isOnlyFlakyFailures(output, knownFlaky)).toBe(false);
  });

  it("returns false when no failures found", () => {
    const output = [
      "✓ should add numbers (2ms)",
      "✓ should subtract (1ms)",
    ].join("\n");

    expect(isOnlyFlakyFailures(output, knownFlaky)).toBe(false);
  });

  it("returns false with empty flaky set", () => {
    const output = "✗ some failure (5ms)";
    expect(isOnlyFlakyFailures(output, new Set())).toBe(false);
  });

  it("handles multiple known flaky failures", () => {
    const output = [
      "✗ should handle timeout (15ms)",
      "✗ flaky network test (30ms)",
    ].join("\n");

    expect(isOnlyFlakyFailures(output, knownFlaky)).toBe(true);
  });

  it("handles Jest-style FAIL markers", () => {
    const flakySet = new Set(["src/auth.test.ts"]);
    const output = [
      "PASS src/utils.test.ts",
      "FAIL src/auth.test.ts",
    ].join("\n");

    expect(isOnlyFlakyFailures(output, flakySet)).toBe(true);
  });
});
