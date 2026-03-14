import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "fs";
import path from "path";
import os from "os";
import { generateClaudeMd, initClaudeMd } from "../claudemd.js";

describe("generateClaudeMd", () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "claudemd-test-"));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("generates basic content for a minimal repo", () => {
    const content = generateClaudeMd(tmpDir);
    expect(content).toContain("# Project Conventions");
    expect(content).toContain("## Rules");
    expect(content).toContain("Do not disable or skip existing tests");
  });

  it("detects tech stack from package.json", () => {
    fs.writeFileSync(
      path.join(tmpDir, "package.json"),
      JSON.stringify({
        dependencies: { react: "^18.0.0" },
        devDependencies: { typescript: "^5.0.0", vitest: "^1.0.0" },
      }),
    );

    const content = generateClaudeMd(tmpDir);
    expect(content).toContain("## Tech Stack");
    expect(content).toContain("React");
    expect(content).toContain("TypeScript");
    expect(content).toContain("Vitest");
  });

  it("includes verification commands", () => {
    fs.writeFileSync(
      path.join(tmpDir, "package.json"),
      JSON.stringify({
        dependencies: {},
        devDependencies: {},
        scripts: { build: "tsc", test: "vitest", lint: "eslint ." },
      }),
    );

    const content = generateClaudeMd(tmpDir);
    expect(content).toContain("## Commands");
    expect(content).toContain("npm run build");
    expect(content).toContain("npm test");
    expect(content).toContain("npm run lint");
  });

  it("detects TypeScript strict mode", () => {
    fs.writeFileSync(
      path.join(tmpDir, "package.json"),
      JSON.stringify({
        dependencies: {},
        devDependencies: { typescript: "^5.0.0" },
      }),
    );
    fs.writeFileSync(
      path.join(tmpDir, "tsconfig.json"),
      JSON.stringify({ compilerOptions: { strict: true, target: "ES2022" } }),
    );

    const content = generateClaudeMd(tmpDir);
    expect(content).toContain("## TypeScript");
    expect(content).toContain("Strict mode is enabled");
    expect(content).toContain("ES2022");
  });

  it("detects source directories", () => {
    fs.mkdirSync(path.join(tmpDir, "src"));
    fs.mkdirSync(path.join(tmpDir, "lib"));

    const content = generateClaudeMd(tmpDir);
    expect(content).toContain("## Structure");
    expect(content).toContain("`src/`");
    expect(content).toContain("`lib/`");
  });

  it("detects package manager from lock files", () => {
    fs.writeFileSync(path.join(tmpDir, "pnpm-lock.yaml"), "");

    const content = generateClaudeMd(tmpDir);
    expect(content).toContain("## Package Manager");
    expect(content).toContain("**pnpm**");
  });

  it("detects code style tools", () => {
    fs.writeFileSync(
      path.join(tmpDir, "package.json"),
      JSON.stringify({
        dependencies: {},
        devDependencies: { eslint: "^8.0.0", prettier: "^3.0.0" },
      }),
    );

    const content = generateClaudeMd(tmpDir);
    expect(content).toContain("## Code Style");
    expect(content).toContain("ESLint");
    expect(content).toContain("Prettier");
  });

  it("detects test directories", () => {
    fs.mkdirSync(path.join(tmpDir, "src"));
    fs.mkdirSync(path.join(tmpDir, "src", "__tests__"));

    const content = generateClaudeMd(tmpDir);
    expect(content).toContain("src/__tests__/");
  });
});

describe("initClaudeMd", () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "claudemd-init-"));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("creates CLAUDE.md when it does not exist", () => {
    const result = initClaudeMd(tmpDir);
    expect(result).toBe(path.join(tmpDir, "CLAUDE.md"));
    expect(fs.existsSync(path.join(tmpDir, "CLAUDE.md"))).toBe(true);
  });

  it("skips when CLAUDE.md already exists", () => {
    fs.writeFileSync(path.join(tmpDir, "CLAUDE.md"), "existing");
    const result = initClaudeMd(tmpDir);
    expect(result).toBeNull();
    expect(fs.readFileSync(path.join(tmpDir, "CLAUDE.md"), "utf8")).toBe("existing");
  });

  it("overwrites when force is true", () => {
    fs.writeFileSync(path.join(tmpDir, "CLAUDE.md"), "existing");
    const result = initClaudeMd(tmpDir, true);
    expect(result).toBe(path.join(tmpDir, "CLAUDE.md"));
    const content = fs.readFileSync(path.join(tmpDir, "CLAUDE.md"), "utf8");
    expect(content).toContain("# Project Conventions");
  });
});
