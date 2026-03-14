/**
 * CLAUDE.md generation — analyze a repo and produce project conventions.
 *
 * Used by `conductor init` to bootstrap a CLAUDE.md so workers
 * understand project conventions from the first task.
 */
import fs from "fs";
import path from "path";
import { detectTechStack, detectVerificationCommands } from "./context-builder.js";

interface RepoAnalysis {
  techStack: string[];
  verificationCommands: { name: string; command: string; args: string[] }[];
  srcDirs: string[];
  testPattern: string | null;
  hasEslint: boolean;
  hasPrettier: boolean;
  hasBiome: boolean;
  tsConfig: TsConfigInfo | null;
  packageManager: "npm" | "yarn" | "pnpm" | "bun";
}

interface TsConfigInfo {
  strict: boolean;
  target: string | null;
  moduleResolution: string | null;
}

function detectPackageManager(repoPath: string): "npm" | "yarn" | "pnpm" | "bun" {
  if (fs.existsSync(path.join(repoPath, "bun.lockb")) || fs.existsSync(path.join(repoPath, "bun.lock"))) return "bun";
  if (fs.existsSync(path.join(repoPath, "pnpm-lock.yaml"))) return "pnpm";
  if (fs.existsSync(path.join(repoPath, "yarn.lock"))) return "yarn";
  return "npm";
}

function detectSrcDirs(repoPath: string): string[] {
  const candidates = ["src", "lib", "app", "pages", "components", "server", "client"];
  return candidates.filter(d => fs.existsSync(path.join(repoPath, d)));
}

function detectTestPattern(repoPath: string): string | null {
  const testDirs = ["__tests__", "test", "tests", "spec"];
  for (const d of testDirs) {
    if (fs.existsSync(path.join(repoPath, d))) return d;
    // Check inside src/
    if (fs.existsSync(path.join(repoPath, "src", d))) return `src/${d}`;
  }
  return null;
}

function readTsConfig(repoPath: string): TsConfigInfo | null {
  const tsConfigPath = path.join(repoPath, "tsconfig.json");
  if (!fs.existsSync(tsConfigPath)) return null;
  try {
    const raw = fs.readFileSync(tsConfigPath, "utf8");
    // Strip comments (// and /* */) for JSON.parse
    const cleaned = raw
      .replace(/\/\/.*$/gm, "")
      .replace(/\/\*[\s\S]*?\*\//g, "");
    const config = JSON.parse(cleaned);
    const opts = config.compilerOptions || {};
    return {
      strict: opts.strict === true,
      target: opts.target ?? null,
      moduleResolution: opts.moduleResolution ?? null,
    };
  } catch {
    return null;
  }
}

function analyzeRepo(repoPath: string): RepoAnalysis {
  const techStack = detectTechStack(repoPath);
  const verificationCommands = detectVerificationCommands(repoPath);
  return {
    techStack,
    verificationCommands,
    srcDirs: detectSrcDirs(repoPath),
    testPattern: detectTestPattern(repoPath),
    hasEslint: techStack.includes("ESLint"),
    hasPrettier: techStack.includes("Prettier"),
    hasBiome: techStack.includes("Biome"),
    tsConfig: readTsConfig(repoPath),
    packageManager: detectPackageManager(repoPath),
  };
}

/** Generate CLAUDE.md content from repo analysis. */
export function generateClaudeMd(repoPath: string): string {
  const analysis = analyzeRepo(repoPath);
  const lines: string[] = [];

  lines.push("# Project Conventions");
  lines.push("");

  // Tech stack
  if (analysis.techStack.length > 0) {
    lines.push("## Tech Stack");
    lines.push("");
    lines.push(analysis.techStack.join(", "));
    lines.push("");
  }

  // Build & test commands
  if (analysis.verificationCommands.length > 0) {
    lines.push("## Commands");
    lines.push("");
    for (const cmd of analysis.verificationCommands) {
      const full = `${cmd.command} ${cmd.args.join(" ")}`;
      lines.push(`- **${cmd.name}**: \`${full}\``);
    }
    lines.push("");
  }

  // Package manager
  if (analysis.packageManager !== "npm") {
    lines.push(`## Package Manager`);
    lines.push("");
    lines.push(`This project uses **${analysis.packageManager}**. Use \`${analysis.packageManager}\` instead of \`npm\`.`);
    lines.push("");
  }

  // TypeScript
  if (analysis.tsConfig) {
    lines.push("## TypeScript");
    lines.push("");
    if (analysis.tsConfig.strict) {
      lines.push("- Strict mode is enabled");
    }
    if (analysis.tsConfig.target) {
      lines.push(`- Target: ${analysis.tsConfig.target}`);
    }
    lines.push("");
  }

  // Source structure
  if (analysis.srcDirs.length > 0) {
    lines.push("## Structure");
    lines.push("");
    lines.push(`Source directories: ${analysis.srcDirs.map(d => `\`${d}/\``).join(", ")}`);
    if (analysis.testPattern) {
      lines.push(`Test directory: \`${analysis.testPattern}/\``);
    }
    lines.push("");
  }

  // Linting / formatting
  if (analysis.hasEslint || analysis.hasPrettier || analysis.hasBiome) {
    lines.push("## Code Style");
    lines.push("");
    if (analysis.hasBiome) {
      lines.push("- Format and lint with Biome");
    } else {
      if (analysis.hasEslint) lines.push("- Lint with ESLint");
      if (analysis.hasPrettier) lines.push("- Format with Prettier");
    }
    lines.push("");
  }

  // General rules
  lines.push("## Rules");
  lines.push("");
  lines.push("- Do not disable or skip existing tests");
  lines.push("- Do not add dependencies without justification");
  lines.push("- Do not use `--force` or `--no-verify` flags");
  lines.push("- Keep changes focused and minimal");
  lines.push("");

  return lines.join("\n");
}

/** Write CLAUDE.md to a repo if it doesn't already exist. Returns the path if written, null if skipped. */
export function initClaudeMd(repoPath: string, force = false): string | null {
  const claudePath = path.join(repoPath, "CLAUDE.md");
  if (fs.existsSync(claudePath) && !force) {
    return null;
  }
  const content = generateClaudeMd(repoPath);
  fs.writeFileSync(claudePath, content);
  return claudePath;
}
