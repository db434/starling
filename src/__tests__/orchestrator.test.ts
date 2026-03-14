import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "fs";
import path from "path";
import os from "os";
import { pathsOverlap, estimateScopeSize } from "../orchestrator.js";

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

describe("estimateScopeSize", () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "conductor-scope-"));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("counts files in a directory", () => {
    const dir = path.join(tmpDir, "src", "auth");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "handler.ts"), "");
    fs.writeFileSync(path.join(dir, "types.ts"), "");
    fs.writeFileSync(path.join(dir, "utils.ts"), "");

    expect(estimateScopeSize(tmpDir, ["src/auth"])).toBe(3);
  });

  it("counts files recursively", () => {
    const dir = path.join(tmpDir, "src");
    fs.mkdirSync(path.join(dir, "a"), { recursive: true });
    fs.mkdirSync(path.join(dir, "b"), { recursive: true });
    fs.writeFileSync(path.join(dir, "a", "file1.ts"), "");
    fs.writeFileSync(path.join(dir, "b", "file2.ts"), "");
    fs.writeFileSync(path.join(dir, "index.ts"), "");

    expect(estimateScopeSize(tmpDir, ["src"])).toBe(3);
  });

  it("counts single files", () => {
    fs.writeFileSync(path.join(tmpDir, "config.ts"), "");
    expect(estimateScopeSize(tmpDir, ["config.ts"])).toBe(1);
  });

  it("returns 0 for null or empty paths", () => {
    expect(estimateScopeSize(tmpDir, null)).toBe(0);
    expect(estimateScopeSize(tmpDir, [])).toBe(0);
  });

  it("returns 0 for non-existent paths", () => {
    expect(estimateScopeSize(tmpDir, ["does/not/exist"])).toBe(0);
  });

  it("sums across multiple allowed paths", () => {
    fs.mkdirSync(path.join(tmpDir, "src", "a"), { recursive: true });
    fs.mkdirSync(path.join(tmpDir, "src", "b"), { recursive: true });
    fs.writeFileSync(path.join(tmpDir, "src", "a", "file.ts"), "");
    fs.writeFileSync(path.join(tmpDir, "src", "b", "file.ts"), "");

    expect(estimateScopeSize(tmpDir, ["src/a", "src/b"])).toBe(2);
  });
});
