import { describe, it, expect } from "vitest";
import { pathsOverlap } from "../orchestrator.js";

describe("pathsOverlap", () => {
  it("detects identical paths", () => {
    expect(pathsOverlap(["src/auth"], ["src/auth"])).toBe(true);
  });

  it("detects nested paths", () => {
    expect(pathsOverlap(["src"], ["src/auth"])).toBe(true);
    expect(pathsOverlap(["src/auth"], ["src"])).toBe(true);
  });

  it("returns false for disjoint paths", () => {
    expect(pathsOverlap(["src/auth"], ["src/billing"])).toBe(false);
  });

  it("returns true when either has no scope (null)", () => {
    expect(pathsOverlap(null, ["src/auth"])).toBe(true);
    expect(pathsOverlap(["src/auth"], null)).toBe(true);
    expect(pathsOverlap(null, null)).toBe(true);
  });

  it("returns true when either has empty scope", () => {
    expect(pathsOverlap([], ["src/auth"])).toBe(true);
    expect(pathsOverlap(["src/auth"], [])).toBe(true);
  });

  it("handles multiple paths per task", () => {
    expect(pathsOverlap(["src/auth", "src/config"], ["src/billing", "src/db"])).toBe(false);
    expect(pathsOverlap(["src/auth", "src/config"], ["src/billing", "src/auth"])).toBe(true);
  });

  it("handles trailing slashes via normalization", () => {
    expect(pathsOverlap(["src/auth/"], ["src/auth"])).toBe(true);
  });

  it("handles relative path components", () => {
    expect(pathsOverlap(["src/auth"], ["src/auth/../billing"])).toBe(false);
    expect(pathsOverlap(["src/auth"], ["src/./auth"])).toBe(true);
  });
});
