# Starling

Agent orchestrator for software engineering tasks. A thin coordination layer on the [Claude Agent SDK](https://github.com/anthropics/claude-agent-sdk) and Claude Code that handles task decomposition, parallel worker execution, automated review, merge sequencing, crash recovery, and observability.

Built for medium-to-large codebases (10K–1M LOC).

## How it works

1. **Plan** — An Opus-powered planner decomposes a high-level goal into a dependency graph of concrete tasks with acceptance criteria and file-scope constraints.
2. **Execute** — Isolated Claude Code agents implement tasks in parallel git worktrees, each with per-task budgets and model routing (Haiku/Sonnet/Opus based on complexity).
3. **Verify** — Two-tier deterministic checks: fast (lint, typecheck) and full (tests, build). Optional flaky test detection via baseline runs.
4. **Review** — An LLM review agent evaluates diffs against specs and acceptance criteria, returning structured verdicts with severity-graded issues.
5. **Merge** — Serialized merge queue: rebase on latest `origin/main` → re-verify → squash merge. An automated conflict resolution agent handles rebase failures.
6. **Repeat** — Failed tasks retry with model escalation (Sonnet → Opus). Context rotates after N tasks or M tokens to prevent degradation.

## Features

- **Crash recovery** — On startup, reconciles task state with git; advances in-progress tasks with commits, resets orphans, cleans up worktrees.
- **Anomaly detection & watchdog** — Deterministic checks (duration outliers, retry loops, escalation rate) plus a periodic LLM watchdog that reviews logs for novel issues.
- **Self-improvement** — An observer agent analyzes run patterns and tests hypotheses via an experiment framework (observe → hypothesize → predict → experiment → measure → decide).
- **Model routing** — Automatic Haiku/Sonnet/Opus selection based on task priority, complexity signals, and retry count.
- **Observability** — Per-task logs, progress checkpoints, aggregate run metrics (completion rate, cost, tokens, retry rate, review pass rate), and a live watch dashboard.
- **GitHub integration** — Import issues as tasks, create PRs on completion.

## Install

```bash
npm install
npm run build
```

Requires Node.js and the `gh` CLI for GitHub features.

## Usage

### Initialize a project

Bootstrap a `CLAUDE.md` with detected project conventions:

```bash
starling init <repo-path>
```

### Plan tasks

Decompose a goal into a task graph:

```bash
starling plan <repo-path> --goal "Add authentication to the API"
starling plan <repo-path> --goal "Fix all open bugs" --from-issues --run
```

### Run tasks

Execute tasks from a JSON file:

```bash
starling run <repo-path> --tasks tasks.json
```

Options:

| Flag | Default | Description |
|------|---------|-------------|
| `--model <model>` | auto-routed | Worker model override |
| `--budget <usd>` | 5.0 | Max budget per task (USD) |
| `--max-turns <n>` | 100 | Max turns per worker |
| `--max-iterations <n>` | 50 | Max orchestrator iterations |
| `--concurrency <n>` | 1 | Parallel workers |
| `--detect-flaky` | off | Run flaky test detection at startup |
| `--no-recovery` | | Skip crash recovery |
| `--no-scope` | | Don't enforce file-scope constraints |
| `--no-review` | | Skip LLM review before merge |
| `--no-watchdog` | | Disable periodic watchdog agent |

### Resume an interrupted run

```bash
starling resume <repo-path>
starling resume <repo-path> --extra-retries 2
```

### Monitor progress

```bash
starling status <repo-path>          # snapshot
starling status <repo-path> -v       # verbose with per-attempt logs
starling watch <repo-path>           # live dashboard
starling metrics <repo-path>         # aggregate run metrics
```

### Import GitHub issues

```bash
starling import <repo-path> --output tasks.json
starling import <repo-path> --label bug --limit 10 --output tasks.json
```

## Task file format

```json
[
  {
    "title": "Add rate limiting middleware",
    "description": "Implement token-bucket rate limiting on all API routes",
    "acceptance_criteria": ["Rate limit returns 429", "Configurable per-route limits"],
    "priority": "important",
    "allowed_paths": ["src/middleware/", "src/routes/"],
    "max_attempts": 3
  },
  {
    "title": "Add rate limit tests",
    "depends_on": [0],
    "description": "Integration tests for rate limiting",
    "acceptance_criteria": ["Tests cover 429 responses", "Tests cover limit reset"]
  }
]
```

`depends_on` references tasks by their array index.

## Architecture

```
CLI (cli.ts)
 └─ Orchestrator (orchestrator.ts)     ← main loop: ready → spawn → verify → review → merge
     ├─ Planner (planner.ts)           ← goal → task dependency graph
     ├─ Worker (worker.ts)             ← spawns Claude Code agents in worktrees
     ├─ Verification (verification.ts) ← lint, typecheck, test, build
     ├─ Review (review.ts)             ← LLM diff review against spec
     ├─ Merge (merge.ts)               ← serialized rebase + squash merge
     │   └─ Conflict Resolver          ← automated git conflict resolution
     ├─ Recovery (recovery.ts)         ← startup state reconciliation
     ├─ Watchdog (watchdog.ts)         ← periodic LLM health checks
     ├─ Self-Improvement               ← observer agent + experiment framework
     ├─ Anomaly Detection (anomaly.ts) ← deterministic threshold checks
     └─ Model Router                   ← Haiku / Sonnet / Opus selection
```

State is stored in SQLite (`<repo>/.starling/starling.db`). Tasks follow a state machine: `pending → ready → in_progress → in_review → in_merge_queue → done` (with `failed`, `blocked`, `skipped` branches).

## Tech stack

- TypeScript / Node.js (ESM)
- `@anthropic-ai/claude-agent-sdk` — agent orchestration
- `better-sqlite3` — task state, metrics, experiments
- `vitest` — tests
- `gh` CLI — GitHub integration
