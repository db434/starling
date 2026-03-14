import { execFileSync } from "child_process";
import fs from "fs";
import path from "path";
import type { Task } from "./types.js";

/** Structured context passed to every worker (spec §4.3). */
export interface TaskContext {
  task: {
    id: string;
    title: string;
    description: string | null;
    acceptance_criteria: string[] | null;
    parent_task_id: string | null;
    priority: string;
  };
  scope: {
    allowed_paths: string[] | null;
    relevant_files: string[];
    relevant_test_files: string[];
  };
  constraints: {
    must_not: string[];
    verification_commands: VerificationCommand[];
  };
  context: {
    tech_stack: string[];
    project_conventions: string | null;
    prior_feedback: string | null;
    repo_map: string | null;
  };
}

export type VerificationTier = "fast" | "full";

export interface VerificationCommand {
  name: string;
  command: string;
  args: string[];
  /** Which tier this command belongs to. "fast" = typecheck/lint, "full" = build/test. */
  tier: VerificationTier;
}

interface PackageInfo {
  dependencies: string[];
  devDependencies: string[];
  scripts: Record<string, string>;
}

function readPackageJson(repoPath: string): PackageInfo | null {
  const pkgPath = path.join(repoPath, "package.json");
  if (!fs.existsSync(pkgPath)) return null;
  try {
    const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8"));
    return {
      dependencies: Object.keys(pkg.dependencies || {}),
      devDependencies: Object.keys(pkg.devDependencies || {}),
      scripts: pkg.scripts || {},
    };
  } catch {
    return null;
  }
}

/** Detect tech stack from package.json dependencies (extracted from aviary). */
export function detectTechStack(repoPath: string): string[] {
  const pkg = readPackageJson(repoPath);
  if (!pkg) return [];

  const stack: string[] = [];
  const allDeps = [...pkg.dependencies, ...pkg.devDependencies];
  const has = (name: string) => allDeps.includes(name);

  // Framework
  if (has("next")) stack.push("Next.js");
  else if (has("react")) stack.push("React");
  else if (has("vue")) stack.push("Vue.js");
  else if (has("express")) stack.push("Express.js");
  else if (has("fastify")) stack.push("Fastify");

  // Language
  if (has("typescript")) stack.push("TypeScript");

  // Database
  if (has("better-sqlite3")) stack.push("SQLite");
  else if (has("pg") || has("postgres")) stack.push("PostgreSQL");
  else if (has("mysql2")) stack.push("MySQL");
  if (has("prisma")) stack.push("Prisma");
  if (has("drizzle-orm")) stack.push("Drizzle ORM");

  // Test runner
  if (has("vitest")) stack.push("Vitest");
  else if (has("jest")) stack.push("Jest");
  else if (has("mocha")) stack.push("Mocha");

  // Linting / formatting
  if (has("eslint")) stack.push("ESLint");
  if (has("prettier")) stack.push("Prettier");
  if (has("biome") || has("@biomejs/biome")) stack.push("Biome");

  // Bundler
  if (has("tailwindcss")) stack.push("Tailwind CSS");

  return stack;
}

/** Detect verification commands from package.json scripts. */
export function detectVerificationCommands(
  repoPath: string,
): VerificationCommand[] {
  const pkg = readPackageJson(repoPath);
  if (!pkg) return [];

  const commands: VerificationCommand[] = [];
  const scripts = pkg.scripts;

  // Order matters: build first, then typecheck, then lint, then test
  if (scripts.build) {
    commands.push({ name: "build", command: "npm", args: ["run", "build"], tier: "full" });
  }
  if (scripts.lint || scripts.typecheck) {
    if (scripts.typecheck) {
      commands.push({
        name: "typecheck",
        command: "npm",
        args: ["run", "typecheck"],
        tier: "fast",
      });
    }
    if (scripts.lint) {
      commands.push({ name: "lint", command: "npm", args: ["run", "lint"], tier: "fast" });
    }
  }
  if (scripts.test) {
    commands.push({ name: "test", command: "npm", args: ["test"], tier: "full" });
  }

  return commands;
}

/** Filter commands by tier. "fast" returns only fast commands. "full" returns all. */
export function filterByTier(
  commands: VerificationCommand[],
  tier: VerificationTier,
): VerificationCommand[] {
  if (tier === "full") return commands;
  return commands.filter((c) => c.tier === "fast");
}

/** Find files matching allowed_paths patterns in the repo. */
function findRelevantFiles(
  repoPath: string,
  allowedPaths: string[] | null,
): string[] {
  if (!allowedPaths || allowedPaths.length === 0) return [];

  const files: string[] = [];
  for (const pattern of allowedPaths) {
    const fullPath = path.join(repoPath, pattern);
    try {
      const stat = fs.statSync(fullPath);
      if (stat.isDirectory()) {
        // Collect files in directory (shallow — deep listing would be too expensive)
        const entries = fs.readdirSync(fullPath, { recursive: true });
        for (const entry of entries) {
          const entryPath = path.join(fullPath, String(entry));
          try {
            if (fs.statSync(entryPath).isFile()) {
              files.push(path.relative(repoPath, entryPath));
            }
          } catch {
            // skip inaccessible
          }
        }
      } else if (stat.isFile()) {
        files.push(path.relative(repoPath, fullPath));
      }
    } catch {
      // Path doesn't exist yet — that's fine for new files
    }
  }
  return files;
}

/** Find test files related to allowed_paths. */
function findRelevantTestFiles(
  repoPath: string,
  allowedPaths: string[] | null,
): string[] {
  if (!allowedPaths || allowedPaths.length === 0) return [];

  const testFiles: string[] = [];
  for (const pattern of allowedPaths) {
    // Check for co-located __tests__ directory
    const dir = pattern.endsWith("/") ? pattern.slice(0, -1) : pattern;
    const parentDir = path.dirname(dir);
    const testDir = path.join(repoPath, parentDir, "__tests__");
    if (fs.existsSync(testDir)) {
      try {
        const entries = fs.readdirSync(testDir);
        for (const entry of entries) {
          if (
            entry.endsWith(".test.ts") ||
            entry.endsWith(".test.js") ||
            entry.endsWith(".spec.ts") ||
            entry.endsWith(".spec.js")
          ) {
            testFiles.push(
              path.relative(repoPath, path.join(testDir, entry)),
            );
          }
        }
      } catch {
        // skip
      }
    }

    // Check for .test.ts sibling
    if (!pattern.endsWith("/")) {
      const base = pattern.replace(/\.(ts|js|tsx|jsx)$/, "");
      for (const ext of [".test.ts", ".test.js", ".spec.ts", ".spec.js"]) {
        const testPath = path.join(repoPath, base + ext);
        if (fs.existsSync(testPath)) {
          testFiles.push(path.relative(repoPath, testPath));
        }
      }
    }
  }
  return [...new Set(testFiles)];
}

/** Read CLAUDE.md from repo root if it exists. */
function readProjectConventions(repoPath: string): string | null {
  const claudeMdPath = path.join(repoPath, "CLAUDE.md");
  try {
    return fs.readFileSync(claudeMdPath, "utf8");
  } catch {
    return null;
  }
}

/**
 * Generate a high-level repo map — a tree of source directories and key files.
 * Gives workers architectural context without overwhelming them with details.
 * Spec §4.3, §8.4: "Repo map cached and included in worker context."
 */
export function generateRepoMap(repoPath: string, maxDepth: number = 3): string | null {
  try {
    const lines: string[] = [];
    buildTree(repoPath, repoPath, 0, maxDepth, lines);
    return lines.length > 0 ? lines.join("\n") : null;
  } catch {
    return null;
  }
}

const IGNORED_DIRS = new Set([
  "node_modules", ".git", ".conductor", "dist", "build", "coverage",
  ".next", ".nuxt", ".cache", "__pycache__", ".venv", "venv",
]);

const SOURCE_EXTENSIONS = new Set([
  ".ts", ".tsx", ".js", ".jsx", ".py", ".go", ".rs", ".java",
  ".vue", ".svelte", ".css", ".scss", ".sql", ".graphql", ".proto",
]);

function buildTree(
  rootPath: string,
  currentPath: string,
  depth: number,
  maxDepth: number,
  lines: string[],
): void {
  if (depth >= maxDepth) return;

  let entries: string[];
  try {
    entries = fs.readdirSync(currentPath);
  } catch {
    return;
  }

  const indent = "  ".repeat(depth);
  const dirs: string[] = [];
  const files: string[] = [];

  for (const entry of entries) {
    if (entry.startsWith(".") && depth === 0 && entry !== ".github") continue;
    if (IGNORED_DIRS.has(entry)) continue;

    const fullPath = path.join(currentPath, entry);
    try {
      const stat = fs.statSync(fullPath);
      if (stat.isDirectory()) {
        dirs.push(entry);
      } else if (stat.isFile()) {
        const ext = path.extname(entry);
        // At root level, show config files. At deeper levels, only source files
        if (depth === 0 || SOURCE_EXTENSIONS.has(ext)) {
          files.push(entry);
        }
      }
    } catch {
      // Skip inaccessible
    }
  }

  dirs.sort();
  files.sort();

  for (const dir of dirs) {
    lines.push(`${indent}${dir}/`);
    buildTree(rootPath, path.join(currentPath, dir), depth + 1, maxDepth, lines);
  }

  // Only show files at depth 0 (root config) and leaf directories
  if (depth === 0 || files.length <= 15) {
    for (const file of files) {
      lines.push(`${indent}${file}`);
    }
  } else if (files.length > 15) {
    // Too many files — just show count
    lines.push(`${indent}(${files.length} files)`);
  }
}

/** Default constraints applied to every worker. */
const DEFAULT_MUST_NOT = [
  "Refactor code outside the allowed paths",
  "Disable or skip existing tests",
  "Delete test files",
  "Add new dependencies without justification",
  "Use force push or --no-verify",
  "Modify CLAUDE.md",
];

/** Build the structured task context for a worker. */
export function buildTaskContext(
  task: Task,
  repoPath: string,
  priorFeedback?: string | null,
): TaskContext {
  return {
    task: {
      id: task.id,
      title: task.title,
      description: task.description,
      acceptance_criteria: task.acceptance_criteria,
      parent_task_id: task.parent_id,
      priority: task.priority,
    },
    scope: {
      allowed_paths: task.allowed_paths,
      relevant_files: findRelevantFiles(repoPath, task.allowed_paths),
      relevant_test_files: findRelevantTestFiles(repoPath, task.allowed_paths),
    },
    constraints: {
      must_not: DEFAULT_MUST_NOT,
      verification_commands: detectVerificationCommands(repoPath),
    },
    context: {
      tech_stack: detectTechStack(repoPath),
      project_conventions: readProjectConventions(repoPath),
      prior_feedback: priorFeedback ?? null,
      repo_map: generateRepoMap(repoPath),
    },
  };
}
