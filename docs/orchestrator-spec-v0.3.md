# Agent Orchestrator Spec -- v0.3

**Working name: Conductor**

_Updated 2026-03-14. Synthesized from: v0.1 spec, research report, spec review (32 issues), Claude Code extension point analysis, alternative approaches research, aviary codebase audit, and user feedback on v0.2._

---

## 1. Vision

A thin orchestration layer on top of Claude Code for medium-to-large coding projects (10K-1M LOC). Built using the Claude Agent SDK, Claude Code skills, hooks, subagent definitions, and CLAUDE.md rules -- not a framework. The orchestrator coordinates; Claude Code does the work.

**Thin-layer principle:** If Claude Code provides a capability natively, use it. Only build what is genuinely missing. What is missing: task coordination across sessions, crash recovery, merge sequencing, structured verification, and observability.

---

## 2. Priorities (ordered)

1. **Correctness** -- Agents never self-judge. Deterministic verification gates (tests, lint, typecheck, build) plus LLM-as-judge for semantic review. Pre-existing tests are trusted; worker-written tests are suspect. Spec-derived acceptance criteria are the oracle.
2. **Autonomy** -- Proceed without human intervention for long periods. Mandatory intent confirmation before starting. Progress checkpoints surface summaries at milestones. Only escalate on ambiguity, repeated failure, or irreversible actions.
3. **Token efficiency** -- Fresh context per task. Prompt caching for static context (system prompt, tool definitions, repo map). Model routing: Haiku for simple tasks, Sonnet for standard work, Opus for complex decomposition.
4. **Speed of progress** -- Fast feedback loops. Sequential execution by default; parallel work only when task independence is verified.
5. **Self-improvement** (experiment log) -- Observe, hypothesize, predict, experiment, measure, keep or revert. Gated by external verification. Abort after N failed improvement attempts.

---

## 3. Architecture

### 3.1 Technology choice: Claude Agent SDK

The orchestrator is a TypeScript program using `@anthropic-ai/claude-agent-sdk`. This is preferred over CLI subprocess management because:
- Native callback-based hooks (no shell command overhead).
- Programmatic session management (capture `session_id`, resume, fork).
- Structured output via `--json-schema` for machine-readable inter-step communication.
- Subagent definitions via `AgentDefinition` without filesystem setup.
- Cost control via `max_budget_usd` and `max_turns` per worker.

The CLI (`claude -p`) is used only for ad-hoc debugging and manual intervention.

### 3.2 System layers

```
+------------------------------------------------------------------+
|                     CONDUCTOR (TypeScript)                         |
|  Claude Agent SDK orchestrator process                             |
|  - Task decomposition & scheduling     - Cost tracking             |
|  - Worker lifecycle management         - State machine             |
|  - Result aggregation                  - Error recovery             |
|  - Merge sequencing                    - Observability             |
+------------------------------------------------------------------+
         |              |                |              |
    +---------+   +---------+   +------------+   +----------+
    | Worker  |   | Worker  |   |  Reviewer  |   | Worker   |
    | (query) |   | (query) |   |  (query)   |   | (query)  |
    +---------+   +---------+   +------------+   +----------+
         |              |                |              |
    Worktree       Worktree        Read-only        Worktree
    + Skills       + Skills        + Skills         + Skills
    + Hooks        + Hooks         + Hooks          + Hooks
    + CLAUDE.md    + CLAUDE.md     + CLAUDE.md      + CLAUDE.md
```

### 3.3 Component-to-primitive mapping

| Component | Claude Code Primitive | Custom Code Needed |
|-----------|----------------------|-------------------|
| Orchestrator main loop | SDK `query()` calls | Yes -- sequencing logic, state machine |
| Worker execution | Subagent with `isolation: worktree` | No -- native |
| Review execution | Subagent with read-only tools | No -- native |
| Worker isolation | Git worktrees (`isolation: worktree`) | No -- native |
| Tool access control | `allowedTools` / `disallowedTools` | No -- native |
| Quality gates (lint, test) | Hooks (`PostToolUse`, `Stop`) | Minimal -- hook scripts |
| Scope enforcement | `PreToolUse` hook (deny edits outside task scope) | Yes -- hook script |
| Task state management | SQLite database (extracted from aviary) | Yes -- task store |
| Task graph queries | Deterministic tools (`get_ready_tasks`, etc.) | Yes -- query functions |
| Merge sequencing | Serialized merge queue | Yes -- merge lock |
| Crash recovery | Startup state reconciliation | Yes -- recovery logic |
| Context handoff | Structured task context template | Yes -- context builder |
| Dashboard | Lightweight web UI (optional) | Yes -- extracted from aviary |
| Anomaly detection | Deterministic threshold checks | Yes -- monitor functions |
| Observability | Hook-based event logging + file watchers | Partial -- log aggregation |
| Cost tracking | SDK `max_budget_usd` + per-task cost logging | Partial -- aggregation |
| Behavioral conventions | CLAUDE.md + `.claude/rules/` | No -- native |
| Workflow definitions | Skills (`.claude/skills/`) | Minimal -- skill files |
| GitHub integration | `gh` CLI + GitHub MCP server | No -- existing tools |

### 3.4 What NOT to build

- Custom agent spawning infrastructure (use SDK `query()` + subagents)
- Custom worktree management (use Claude Code `isolation: worktree`)
- Custom LLM routing or model selection (use SDK `model` field)
- Custom retry/backoff infrastructure (use simple counted loops)
- Custom logging framework (use structured JSON files + SQLite)
- Custom diff/merge tooling (use `git`)
- SDLC role hierarchy (analyst/PM/architect) -- use operational roles only
- Multi-agent swarm -- use single orchestrator + surgical subagents
- Custom inter-agent messaging (use filesystem + task store)
- Full event-driven infrastructure (message broker, schema registry) -- overkill at our scale

---

## 4. Core Work Loop

### 4.1 Per-task loop

```
1. Orchestrator pulls next ready task from task store (deterministic query)
2. Check preconditions:
   a. All dependencies satisfied (deterministic -- task graph query)
   b. Branch is clean (deterministic -- git status)
   c. All existing tests pass on main (deterministic -- baseline check)
3. Build task context (structured template -- see 4.3)
4. Spawn worker subagent in worktree with task context
5. Worker: validate spec feasibility -> implement -> run verification
   - If spec is infeasible: report "blocked: spec issue" immediately
6. If verification passes:
   a. Spawn review subagent (separate context, diff + task spec + affected files)
   b. If review passes: enter merge queue (see 4.2)
   c. If review fails: feed critical issues back to worker, retry
7. If verification fails: feed errors back to worker, retry with escalation strategy:
   - Retry 1: specific error output fed back to the same worker
   - Retry 2: simplified scope ("implement only X, leave Y for a follow-up task")
   - Retry 3: fresh worker with approach hint ("previous failed because X; try Y instead")
   - Retry 4: fresh worker with enhanced context (more relevant files, architectural notes)
   - Retry 5: decompose the task further into smaller subtasks
   - Retries exhausted (configurable, default 5): escalate to orchestrator for replanning
   The retry strategy tracks what was tried so later attempts explicitly avoid repeating failed approaches.
8. Never retry with identical inputs.
9. Update task state, log metrics (tokens, duration, cost, outcome)
```

### 4.2 Merge strategy: serialized merge queue

Chosen over pessimistic partitioning (too limiting) and optimistic rebase (too complex for v0). Rationale: simplest correctness guarantee; can upgrade to optimistic rebase as the system matures.

```
Merge queue:
1. Worker completes and verification passes -> task enters merge queue
2. Queue is processed sequentially (FIFO with priority override)
3. Before merge:
   a. Rebase worker branch on latest main
   b. Re-run fast verification (build, typecheck, unit tests for changed files)
   c. If rebase conflicts: spawn conflict-resolution agent (see below)
   d. If re-verification fails: return to worker for fix
4. Merge to main via squash merge
5. Clean up worktree and branch
6. Mark task complete
7. Process next item in queue
```

**Conflict-resolution agent:** Each invocation is a fresh agent (no context rot risk), but it reads from a persistent **codebase conventions file** (`conventions.md`) that accumulates knowledge over time — architectural patterns, naming conventions, style decisions, module boundaries. The agent is ephemeral; the knowledge is durable. After resolving a conflict, the agent may propose updates to the conventions file, which are reviewed before merging.

Merge lock implementation: a simple mutex file or SQLite row lock. Only one merge proceeds at a time.

### 4.3 Task context template

Every worker receives a structured context containing exactly what it needs:

```json
{
  "task": {
    "id": "task-uuid",
    "title": "Implement user authentication endpoint",
    "description": "Full task description with requirements",
    "acceptance_criteria": ["List of machine-checkable criteria"],
    "parent_task_id": "parent-uuid or null",
    "priority": "critical | important | nice-to-have"
  },
  "scope": {
    "allowed_paths": ["src/auth/", "src/middleware/auth.ts"],
    "forbidden_paths": ["src/database/migrations/"],
    "relevant_files": ["src/auth/types.ts", "src/auth/handler.ts"],
    "relevant_test_files": ["src/__tests__/auth.test.ts"]
  },
  "constraints": {
    "must_not": [
      "Refactor code outside the allowed paths",
      "Disable or skip existing tests",
      "Add new dependencies without justification"
    ],
    "verification_commands": ["npm test", "npm run typecheck", "npm run lint"]
  },
  "context": {
    "project_conventions": "Loaded from CLAUDE.md",
    "repo_map": "File tree + key signatures (cached)",
    "prior_feedback": "Feedback from previous attempts, if any"
  }
}
```

The `scope.allowed_paths` field is enforced deterministically by a `PreToolUse` hook that denies `Edit`/`Write` calls targeting files outside the allowed scope.

### 4.4 Review specification

Reviews are layered, not monolithic:

1. **Deterministic checks** (in verification pipeline, before review):
   - Build/compile
   - Type check
   - Lint
   - Run tests (existing + worker-written)
   - Static analysis (security, complexity)

2. **Scope check** (deterministic, in review):
   - Compare changed file paths against `scope.allowed_paths`
   - Flag any out-of-scope modifications

3. **Diff-level review** (LLM, review subagent):
   - Does the diff address the task spec and acceptance criteria?
   - Any obvious bugs, logic errors, or style violations?
   - Are worker-written tests meaningful (not vacuous)?

4. **Integration review** (LLM, review subagent, for non-trivial tasks):
   - Does this change break assumptions in affected files?
   - Is the approach consistent with project architecture?
   - Requires diff + affected file contexts (not diff-only)

5. **No "pre-existing issues" escape hatch:**
   - **Invariant: main has zero known issues at all times.** If the process is followed correctly and code is only merged when there are zero issues, then pre-existing issues are impossible.
   - All failures after a merge are regressions. The most recent merge is responsible until proven otherwise.
   - Reviewers are never allowed to classify an issue as "pre-existing." If a change to an interface causes errors in untouched files, those are regressions caused by the interface change, not pre-existing problems.
   - If a reviewer spots a genuine issue outside the diff scope (e.g., unrelated tech debt), it may be logged as a separate task for future work — but never used to excuse the current task's failures.

Review subagent is configured with:
- Read-only tools (`Read`, `Bash`, `Glob`, `Grep`)
- `permissionMode: default`
- `model: sonnet` (cheaper than implementation model)
- `maxTurns: 20` (budget cap)
- Structured JSON output via `--json-schema` for verdict parsing

### 4.5 Tiered verification strategy

| Level | Trigger | Checks | Duration |
|-------|---------|--------|----------|
| Per-task | After each worker completes | Build, typecheck, lint, unit tests for changed files | Fast (seconds-minutes) |
| Per-merge | Before each merge to main | Above + affected module tests, integration tests | Medium (minutes) |
| Periodic | Every N merges or on schedule | Full regression suite, performance tests, security scans | Slow (minutes-hours) |

Test impact analysis: use framework-specific features (`jest --changedSince`, `pytest-testmon`) to identify affected tests. Fall back to full suite when impact cannot be determined.

### 4.6 Baseline verification

Before the orchestrator begins any work:
1. Run full verification pipeline on current main branch.
2. Record baseline results (which tests pass, lint status, build status).
3. **Main must be clean.** If baseline verification reveals failures, the orchestrator's first task is to fix them. Work does not proceed on a broken main — this upholds the invariant that main has zero known issues at all times.
4. Flaky test detection: run test suite 3 times on unchanged main. Tests with inconsistent results are marked flaky and fixing them is prioritized as an early task.

---

## 5. Task Management

### 5.1 Task store

SQLite database (single file, no server process, extracted pattern from aviary). The task store is the single source of truth for orchestrator state.

```sql
CREATE TABLE tasks (
  id TEXT PRIMARY KEY,           -- UUID
  parent_id TEXT REFERENCES tasks(id),
  title TEXT NOT NULL,
  description TEXT,
  acceptance_criteria TEXT,       -- JSON array of strings
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK(status IN ('pending', 'ready', 'in_progress', 'in_review',
                     'in_merge_queue', 'done', 'failed', 'blocked', 'skipped')),
  priority TEXT NOT NULL DEFAULT 'important'
    CHECK(priority IN ('critical', 'important', 'nice_to_have')),
  allowed_paths TEXT,             -- JSON array of path patterns
  assignee_agent_id TEXT,
  attempt_count INTEGER DEFAULT 0,
  max_attempts INTEGER DEFAULT 5,
  worktree_path TEXT,
  branch_name TEXT,
  commit_sha TEXT,
  tokens_used INTEGER DEFAULT 0,
  cost_usd REAL DEFAULT 0.0,
  duration_ms INTEGER DEFAULT 0,
  error_summary TEXT,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  completed_at DATETIME
);

CREATE TABLE task_dependencies (
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  depends_on_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  PRIMARY KEY (task_id, depends_on_id),
  CHECK(task_id != depends_on_id)
);

CREATE TABLE task_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  stage TEXT NOT NULL,  -- 'implement', 'verify', 'review', 'merge'
  attempt INTEGER NOT NULL,
  exit_code INTEGER,
  verdict TEXT,
  feedback TEXT,
  input_tokens INTEGER,
  output_tokens INTEGER,
  cost_usd REAL,
  duration_ms INTEGER,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE experiment_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  observation TEXT NOT NULL,
  hypothesis TEXT NOT NULL,
  prediction TEXT NOT NULL,
  change_description TEXT NOT NULL,
  baseline_metrics TEXT,         -- JSON
  experiment_metrics TEXT,       -- JSON
  outcome TEXT CHECK(outcome IN ('pending', 'improved', 'neutral', 'regressed', 'aborted')),
  kept INTEGER DEFAULT 0,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  completed_at DATETIME
);
```

### 5.2 Task graph properties

- **Maximum hierarchy depth:** 7 levels (e.g., project -> epic -> feature -> component -> task -> subtask -> micro-task). This supports the goal of generating entire codebases (10K-1M LOC) from a single high-level spec.
- **Decomposition review gate:** When the orchestrator decomposes a task below depth 4, a review agent verifies the decomposition against the parent spec. This catches misunderstanding that accumulates across layers of decomposition. Each decomposed level must have clear acceptance criteria verifiable independently of its children.
- **Cycle detection:** `insertDependency()` runs a recursive CTE reachability check before inserting (extracted from aviary's `dependencies.ts`). Cycles are rejected immediately.
- **Ready task query:** `get_ready_tasks()` returns tasks where status = 'pending' AND all dependencies have status = 'done'. This is a deterministic SQL query, not orchestrator judgment.
- **Progress rollup:** Parent completion = completed children / total children. Computed by SQL aggregate.
- **Blocked task detection:** Anomaly triggers if no ready tasks exist but incomplete tasks remain ("likely circular dependency or unsatisfiable dependency").
- **Task size budget:** Tasks with estimated scope > 50 files or needing > 200K tokens trigger decomposition. If decomposition fails (task is inherently atomic), the orchestrator allocates enhanced context and monitors closely.

### 5.3 Task states and transitions

```
pending -> ready       (dependencies satisfied)
ready -> in_progress   (worker assigned)
in_progress -> in_review  (verification passed)
in_progress -> failed  (retries exhausted or unrecoverable error)
in_review -> in_merge_queue  (review passed)
in_review -> in_progress  (review failed, retry)
in_merge_queue -> done  (merged to main)
in_merge_queue -> in_progress  (merge verification failed)
failed -> pending      (orchestrator replans and requeues)
pending -> skipped     (nice-to-have task deprioritized)
any -> blocked         (spec issue reported by worker)
blocked -> pending     (spec issue resolved by orchestrator/user)
```

---

## 6. Orchestrator Lifecycle

### 6.1 Crash recovery

**Invariant:** The orchestrator can be killed and restarted at any time. All state is reconstructable from the task store (SQLite) and git history.

On startup:
1. Read all task states from SQLite.
2. For each `in_progress` task: check if the worker process is alive (PID check, borrowed from aviary's `recovery.ts`).
   - If alive: reattach to process, continue monitoring.
   - If dead with exit code 0: check for committed work, advance to review.
   - If dead with non-zero exit code: mark as failed, log error.
3. For each `in_merge_queue` task: check git log for merge evidence. If merged, mark done.
4. Clean up orphaned worktrees (borrowed from aviary's `worktree.ts`).
5. Resume normal operation from current task graph state.

### 6.2 Orchestrator context management

**Problem:** The orchestrator's own context degrades over long sessions (research documents "sudden performance drops").

**Solution:** Structured state externalization + orchestrator rotation.

- All orchestrator decisions are recorded in the task store, not held in conversation context.
- After N tasks (configurable, default 20) or M tokens (default 500K), the current orchestrator session terminates gracefully.
- A new orchestrator session starts, reads state from SQLite, and continues.
- The orchestrator is stateless -- its context is a performance optimization, not a requirement.

### 6.3 Concurrency model

- **Max concurrent workers:** Configurable, default 3.
- **Default mode:** Sequential (one worker at a time). Parallelism is opt-in.
- **Parallel mode criteria:** Orchestrator verifies task independence before parallel dispatch:
  - No shared files in `allowed_paths` between concurrent tasks.
  - No dependency relationship between tasks.
  - Project has sufficient test coverage to catch integration issues.
- **Resource-aware scheduling:** Heavy tasks (full test suite, large scope) get exclusive slots. Light tasks can run concurrently.
- Workers are queued when the concurrency limit is reached.

### 6.4 Error classification

| Error Type | Detection | Response |
|-----------|-----------|----------|
| Code error | Non-zero exit code, test failure, lint failure | Retry with error context (up to max_attempts) |
| Environment error | Network timeout, service unavailable, rate limit | Pause-and-retry with exponential backoff |
| Spec error | Worker reports "blocked: spec issue" | Escalate to orchestrator for replanning |
| Scope violation | PreToolUse hook denied an edit | Revert and re-prompt with stricter constraints |
| Budget exceeded | Token/cost limit reached | Escalate to human |
| Context degradation | Orchestrator self-check diverges from task graph | Rotate orchestrator session |

### 6.5 Graceful degradation

- Tasks have priority: `critical` (blocks project), `important` (degrades if missing), `nice_to_have` (skip if stuck).
- When stuck on a `nice_to_have` task after max retries, skip it and continue.
- At any point, the user can request "give me what you have" -- all merged work on main, plus a summary of remaining tasks.
- Repeated failures on related tasks trigger parent task replanning, not more retries on individual tasks.

---

## 7. Anomaly Detection

### 7.1 Deterministic anomaly checks

These are hard limits checked automatically:

| Anomaly | Detection Method | Response |
|---------|-----------------|----------|
| Task taking too long | Duration > 2x median for task type | Alert orchestrator; consider task decomposition |
| Token budget exceeded | Tokens > per-task budget | Terminate worker; escalate |
| No git commits in N iterations | Git log check | Alert orchestrator; check if worker is stuck |
| Same file edited repeatedly | Git diff pattern analysis | Suggest worker is in a loop; intervention |
| Reviewer finds many issues | Count critical_issues > threshold | Flag task quality; consider replanning |
| Reviewers finding the same issue repeatedly | Track review comments across tasks; detect duplicates | If one coder: coder not addressing feedback. If multiple coders: systemic issue (bad prompt, missing convention, wrong CLAUDE.md rule). Investigate root cause. |
| No ready tasks but incomplete remain | SQL query on task graph | Circular dependency or unsatisfiable constraint |
| External dependency unavailable | Environment error classification | Pause-and-retry with backoff |
| Escalation rate anomaly | Escalation count / task count | Auto-adjust thresholds or alert human |

### 7.2 Watchdog agent

It is impossible to enumerate every possible anomaly. The deterministic checks above catch known patterns, but novel problems require judgment. A lightweight **watchdog agent** is spawned periodically (every N tasks, configurable, default 10) to review recent activity:

- Reads the task_logs table and recent git history
- Looks for any suspicious patterns: repeated failures, circular work, token waste spikes, review comments being ignored, workers producing suspiciously similar code, declining first-attempt pass rates, etc.
- Reports findings to the orchestrator, which decides whether to intervene
- The watchdog does NOT have a predefined checklist — it uses judgment to spot anything that looks off
- The watchdog is a fresh agent each time (no context rot) but reads from persistent logs

---

## 8. Human-in-the-Loop Design

### 8.1 Escalation tiers

| Tier | Condition | Blocking? |
|------|-----------|-----------|
| Tier 0: No human | Tests pass, lint clean, within scope, review passes | No |
| Tier 1: Async notification | Task completed; summary available | No |
| Tier 2: Blocking review | Architectural changes, new dependencies, security-adjacent, database migrations | Yes |
| Tier 3: Active collaboration | Ambiguous requirements, novel domain, repeated failures (5+ on same task type) | Yes |

### 8.2 Intent confirmation

Before beginning work, the orchestrator presents its decomposition to the user for approval:
- Task graph with dependencies.
- Estimated scope (files, complexity).
- Identified risks and assumptions.
- Which tasks are candidates for parallel execution.

This is a one-time cost that prevents long wrong-direction runs.

### 8.3 Progress checkpoints

At defined milestones (every 10 tasks, or at phase boundaries), surface a non-blocking summary:
- Tasks completed, in progress, remaining.
- Token/cost usage.
- Any concerns or anomalies detected.
- Drift check: comparison of current trajectory against original user request.

### 8.4 Target escalation rate

**As low as possible.** The goal is to front-load human interaction into the spec and planning phases so that implementation can proceed autonomously:

- **A human interaction during implementation is a failure in planning.** The plan should have anticipated the ambiguity, dependency, or constraint that caused the escalation.
- **A human interaction during planning is a failure in specification.** The spec should have been clear enough that the planner could decompose without help.
- The system tracks escalation frequency by phase (spec, planning, implementation) and by cause. Recurring escalation causes should trigger self-improvement experiments to prevent them in future projects.
- Zero escalations during implementation is the aspirational target. Each escalation is logged with a root cause analysis: what could the spec or plan have included to prevent it?

The distinction between "I don't know what to do" (planning failure — should trend to zero) and "I found something the plan couldn't have anticipated" (legitimate discovery — genuinely useful information for the human) is important. The latter is not a failure; it's the system doing its job.

---

## 9. Contract-Based Task Validation

Inspired by Agent Behavioral Contracts (ABC) research and Kiro's spec-driven approach.

### 9.1 Task contract structure

Every task has a machine-checkable contract:

```yaml
preconditions:
  - branch is clean (git status --porcelain returns empty)
  - all existing tests pass (baseline verification)
  - required files exist (listed in scope.relevant_files)

postconditions:
  - all existing tests still pass
  - new tests cover the change (coverage delta > 0 for changed files)
  - no untracked files outside task scope
  - lint passes
  - typecheck passes
  - build succeeds

invariants:
  - no modifications outside scope.allowed_paths (enforced by PreToolUse hook)
  - no secret/credential files modified
  - no test files deleted or disabled (unless the task is explicitly scoped as a test cleanup/refactoring task; feature implementation and bug fix tasks may never delete tests)

governance:
  - max retry_count attempts
  - max cost_budget per task
  - no force pushes
  - no --no-verify flag on commits

recovery:
  - on test failure: worker gets error output, retries
  - on scope violation: revert changes, re-prompt with stricter constraints
  - on budget exceeded: escalate to human
  - on spec infeasibility: worker reports immediately, no retries consumed
```

### 9.2 Contract enforcement

- **Preconditions:** Checked by the orchestrator before spawning the worker. If preconditions fail, the task is not started.
- **Postconditions:** Checked by the verification pipeline after the worker completes.
- **Invariants:** Enforced in real-time by `PreToolUse` hooks during worker execution.
- **Governance:** Enforced by the orchestrator's lifecycle management (budget tracking, retry counting).
- **Recovery:** Defined in the contract and executed by the orchestrator.

---

## 10. Self-Improvement (Experiment Log)

### 10.1 Framework

```
1. OBSERVE: Log anomalies, failures, token waste, duration, escalation frequency.
   Source: task_logs table, anomaly detection system.

2. HYPOTHESIZE: Propose a specific change.
   Examples: "Adding a repo map to worker context will reduce search tokens by 30%."
   "Switching review model from Sonnet to Haiku will save 40% on review costs without quality loss."

3. PREDICT: Document the expected outcome with a measurable metric.
   Record in experiment_log table.

4. EXPERIMENT: Apply the change on a branch or in a separate config.
   Run N tasks (minimum 5) under the new condition.

5. MEASURE: Compare experiment metrics against baseline.
   Two-stage acceptance:
   - **Preliminary acceptance at 1-sigma:** Given non-deterministic agents and small sample sizes, 1-sigma is sufficient to adopt a change provisionally. The change is marked "preliminary" in the experiment log.
   - **Full confirmation at 2-sigma:** Continue monitoring the change's impact on subsequent tasks. Once cumulative data reaches 2-sigma significance, the change is promoted to "confirmed."
   - **Rollback on reversal:** If subsequent data shows the change is neutral or harmful, roll back even after preliminary acceptance.

6. KEEP OR REVERT: If preliminary improvement is measured (1-sigma), apply and continue monitoring.
   If neutral or regressed, revert and document why.
```

### 10.2 Metrics tracked

| Metric | Source | Baseline |
|--------|--------|----------|
| Task completion rate | task_logs | Per-task-type average |
| Tokens per completed task | task_logs | Per-task-type median |
| Cost per completed task | task_logs | Per-task-type median |
| Duration per completed task | task_logs | Per-task-type median |
| Retry rate | task_logs | Overall average |
| Review pass rate (first attempt) | task_logs | Overall average |
| Escalation rate | task_logs + human interaction log | Overall average |
| Post-merge defect rate | Post-merge test failures | Rolling 30-day average |

### 10.3 Code health management

Agent-generated code accumulates tech debt faster than human code (research: refactoring dropped from 25% to under 10%, copy-paste code increased from 8% to 12%). Rather than scheduled "implementation vacations," Conductor integrates code health as continuous work:

1. **Continuous measurement:** Track code health metrics as part of the verification pipeline (cheap deterministic checks):
   - Code duplication (percentage of duplicated blocks)
   - Cyclomatic complexity per module
   - Test coverage (line and branch)
   - Dead code detection
   - Dependency freshness (outdated packages)
   - File/function length outliers

2. **Threshold-triggered cleanup:** When metrics cross configurable thresholds (e.g., duplication > 10%, a module's complexity doubles, coverage drops below target), the orchestrator automatically creates cleanup tasks.

3. **Cleanup as regular work:** Cleanup tasks enter the same queue as feature tasks at a configurable priority (default: `important`). No special "vacation" mode needed — code health is just work. This ensures problems are addressed when they arise rather than accumulating until a scheduled cleanup.

4. **Health trend tracking:** The self-improvement system monitors code health trends. If metrics are consistently worsening despite cleanup tasks, it's a signal that agent prompts or conventions need adjustment (e.g., agents aren't refactoring enough, or are producing duplicated patterns).

### 10.4 Guardrails

- Never modify the system while it is processing tasks. Changes apply to the next batch.
- Abort self-improvement after 5 consecutive failed experiments.
- All structural changes (hooks, prompts, agent definitions) are version-controlled.
- The self-improvement agent cannot modify the experiment log framework itself.

### 10.5 Phase 3 success criteria

Self-improvement is considered working when:
- At least 3 out of 10 proposed improvements show measurable metric gains.
- No proposed improvement introduces a regression that escapes to main.
- The system correctly identifies and reverts changes that do not improve metrics.

---

## 11. Aviary Extraction Plan

### 11.1 Extraction approach

This is a one-time "copy and adapt" extraction, not an import dependency. Aviary files are copied into the orchestrator codebase and modified to remove aviary-specific dependencies (GitHub issue tracking, Next.js server, web dashboard) and adapt to the orchestrator's architecture (task store instead of issues DB, SDK-based workers instead of CLI subprocess management).

### 11.2 Specific files to extract

| Aviary File | Extract As | Modifications Required |
|-------------|-----------|----------------------|
| `src/lib/agents/worktree.ts` | `src/worktree.ts` | Remove aviary-specific paths (`.worktrees` convention). Add sparse checkout support for large repos. |
| `src/lib/agents/recovery.ts` | `src/recovery.ts` | Replace `agents` table with `tasks` table. Replace aviary state machine with task states. Keep PID-based process detection and exit code reading. |
| `src/lib/agents/workflow.ts` | `src/task-states.ts` | Replace aviary's state machine (planning/test_review/coding/etc.) with task states (pending/ready/in_progress/etc.). Keep `isValidTransition()` and `getNextStates()` pattern. |
| `src/lib/agents/claude-md.ts` | `src/context-builder.ts` | Keep `detectTechStack()`, `detectCommands()`, `getKeyDirectories()`. Replace `writeClaudeMd()` with a function that builds the task context template. Remove aviary-specific conventions. |
| `src/lib/agents/streaming.ts` | `src/streaming.ts` | Keep file-based streaming for detached process support. Replace WebSocket push with file-based log output. |
| `src/lib/agents/registry.ts` | `src/worker-registry.ts` | Direct adoption. Replace `AgentHandle` with SDK session handles. |
| `src/lib/agents/workflow-tracker.ts` | `src/workflow-tracker.ts` | Direct adoption. No changes needed -- tracks in-flight promises for graceful shutdown. |
| `src/lib/agents/cleanup.ts` | `src/merge.ts` | Replace `gh pr merge` with local merge strategy (serialized merge queue). Keep worktree cleanup and branch deletion. |
| `src/lib/db/schema.ts` | `src/db/schema.ts` | Direct adoption of migration pattern. Replace aviary schema with task store schema. |
| `src/lib/db/dependencies.ts` | `src/db/dependencies.ts` | Rename `issue_dependencies` to `task_dependencies`. Keep cycle detection CTE (excellent implementation). Direct adoption of `insertDependency()`. |
| `src/lib/agents/auto-selector.ts` | `src/scheduler.ts` | Extract the dependency-aware task selection query (ELIGIBILITY_QUERY). Replace issue/analysis joins with task table queries. Extract codebase-area overlap check for parallel safety. Keep the transactional claim pattern (double-check inside transaction). |
| `src/lib/agents/orchestrator-prompts.ts` | `src/prompts.ts` | Adapt work/review prompts for generic tasks (not GitHub issues). Keep review verdict JSON schema and structured review checklists. Replace aviary-specific instructions with generic task contract instructions. |
| `src/lib/agents/orchestrator.ts` | `src/orchestrator.ts` | Major restructuring. Extract: `parseClaudeJsonOutput()`, `parseVerdict()`, `isRateLimited()`, retry loop structure with escalation, conflict resolution flow. Remove: GitHub PR lifecycle, aviary DB operations, issue-specific logic. |
| `src/lib/db/repo-settings.ts` | `src/config.ts` | Adapt the cascading settings pattern (repo-level -> global default -> hardcoded default). Replace repo settings with orchestrator configuration. |

### 11.3 Files NOT to extract

| Aviary File | Reason |
|-------------|--------|
| `src/lib/agents/process.ts` | Replaced by SDK `query()` -- no need for CLI subprocess management |
| `src/lib/agents/orchestrator-git.ts` | Heavily GitHub-specific (PR creation, branch pushing). Merge strategy is different. |
| `src/lib/agents/approval-watcher.ts` | GitHub-specific (watches for PR approvals) |
| `src/components/*` | Dashboard is Phase 2+. When needed, build from scratch with simpler tech. |
| `src/lib/ws-server.ts` | WebSocket server is tied to aviary's Next.js architecture |
| `src/lib/db/issues.ts` | Issue management is GitHub-specific; replaced by task store |
| `src/lib/db/agents.ts` | Agent DB operations are aviary-specific; replaced by task store operations |

### 11.4 Priority order

1. **Schema + migrations** (foundation)
2. **Dependencies** (cycle detection)
3. **Recovery** (crash recovery)
4. **Worktree** (worker isolation)
5. **Context builder** (task context)
6. **Prompts** (worker/review prompts)
7. **Scheduler** (task selection)
8. **Orchestrator** (core loop)
9. **Streaming** (observability)

---

## 12. Resolved Open Questions

### 12.1 Naming

**Decision:** "Conductor." Rationale: evokes orchestration without implying a heavyweight framework. Short, memorable, not taken by a major competing project.

### 12.2 Projects without existing test infrastructure

**Decision:** The orchestrator's first task is always "establish verification pipeline." Before any feature work:
1. Detect existing test framework (if any).
2. If none: scaffold a minimal test framework appropriate to the project's language/stack.
3. Run baseline verification to establish the starting point.
4. All subsequent work builds on this foundation.

This is consistent with TDD-driven agent workflows (research Section 3.1).

### 12.3 Task granularity heuristic

**Decision:** Start with file-level granularity: one task should modify 1-5 files and produce a diff reviewable in < 5 minutes. Tasks that would modify > 10 files should be decomposed. Tasks that require atomic changes across > 10 files are flagged as "atomic-but-large" and get enhanced context and monitoring.

The orchestrator tracks task sizes and adjusts the heuristic based on observed success rates (self-improvement feedback loop).

### 12.4 Orchestrator's own context window

**Decision:** Orchestrator rotation after 20 tasks or 500K tokens. All state is externalized in SQLite. The orchestrator is stateless and can be killed/restarted at any time. See Section 6.2.

### 12.5 Dashboard: part of project or separate tool?

**Decision:** Separate tool, Phase 2+. The v0 dashboard is `sqlite3` queries or a simple terminal-based status display. A web dashboard is built only when the core orchestrator is stable. When built, it reads the SQLite task store directly (no server process needed for basic views).

### 12.6 Merge conflicts between workers

**Decision:** Serialized merge queue with rebase-before-merge. See Section 4.2. Conflict resolution agent borrowed from aviary when automatic rebase fails.

### 12.7 Self-improvement metrics

**Decision:** Eight metrics tracked (see Section 10.2). Primary optimization target: task completion rate. Secondary: tokens per completed task. The system never optimizes for speed at the expense of correctness.

### 12.8 Single-agent sequential vs. multi-agent parallel

**Decision:** Sequential by default. Parallel is opt-in when task independence is verified. For projects < 50K LOC, sequential is likely sufficient. For larger projects, the orchestrator assesses independence before enabling parallelism. See Section 6.3 and research warning that 41% of solo capability is lost under coordination.

---

## 13. Minimum Viable Orchestrator (MVO)

The absolute smallest set of components for a working v0 that can self-bootstrap:

### 13.1 MVO components

1. **Task store** -- SQLite schema with tasks, dependencies, and logs.
2. **Task state machine** -- Valid state transitions, ready task queries.
3. **Worker spawner** -- SDK `query()` call with structured task context.
4. **Verification runner** -- Run build/typecheck/lint/tests, parse results.
5. **Merge handler** -- Rebase on main, re-verify, merge, cleanup.
6. **Recovery handler** -- On startup, reconcile task store with git and process state.
7. **Main loop** -- Pull next ready task, spawn worker, verify, merge, repeat.
8. **Basic anomaly detection** -- Timeout and token budget only.

### 13.2 What the MVO does NOT include

- Review subagent (verification pipeline is the quality gate)
- Dashboard (use `sqlite3` queries)
- Self-improvement system (manual tuning only)
- GitHub integration (local repos only)
- Parallel execution (sequential only)
- Scope enforcement hooks (rely on CLAUDE.md instructions)
- Confidence-based escalation (binary succeed/fail only)
- Contract pre/postconditions beyond test pass/fail

### 13.3 MVO validation

The MVO is validated by using it to build its own Phase 2 components:
1. Decompose "add review subagent" into tasks.
2. Run the MVO to implement the review subagent.
3. If the MVO successfully builds the review subagent and it passes tests, the MVO works.

---

## 14. Spec Review Response

Every criticism from the v0.1 spec review is addressed below. Issues are referenced by their original numbering.

### Addressed by incorporating the fix

| Issue | Resolution |
|-------|-----------|
| 1.1 No merge strategy | Serialized merge queue (Section 4.2) |
| 1.2 No crash recovery | Startup reconciliation from SQLite + git (Section 6.1) |
| 1.3 No worker-to-orchestrator protocol | Workers update task store; orchestrator monitors via SDK callbacks + process exit; structured result via `--json-schema` (Sections 3.1, 4.1) |
| 1.4 No context handoff spec | Structured task context template (Section 4.3) |
| 1.5 Review subagent underspecified | Four-layer review specification (Section 4.4) |
| 1.6 No resource management | Concurrency model with defaults and resource-aware scheduling (Section 6.3) |
| 2.1 Verification cannot catch semantic errors | Layered verification: existing tests (trusted) + worker tests (suspect) + spec-derived acceptance criteria (oracle) + LLM-as-judge (Section 4.4) |
| 2.2 Verification pipeline bugs | Baseline verification before work begins (Section 4.6) |
| 2.3 No project-level correctness | Architectural invariants enforced via CLAUDE.md + periodic architecture review task |
| 2.4 Retry mechanism lacks learning | Escalation strategy with different approaches per retry (Section 4.1, step 7) |
| 2.5 Assumes correct specs | Workers can report "blocked: spec issue" without consuming retries. Repeated failures trigger parent replanning (Sections 4.1, 6.5) |
| 3.1 Circular dependencies | Cycle detection via recursive CTE (Section 5.2), borrowed from aviary |
| 3.2 Tasks too large to decompose | Task size budget with enhanced context fallback (Section 5.2) |
| 3.3 Orchestrator context degradation | Orchestrator rotation after 20 tasks / 500K tokens (Section 6.2) |
| 3.4 External dependencies unavailable | Environment error classification with pause-and-backoff (Section 6.4) |
| 3.5 Orchestrator misunderstanding intent | Mandatory intent confirmation + progress checkpoints + drift detection (Section 8) |
| 3.6 No graceful degradation | Task priority levels with skip/defer capability (Section 6.5) |
| 4.1 Not actually thin | MVO defined with 8 components. Dashboard, self-improvement, GitHub integration, and parallel execution are explicitly Phase 2+ (Section 13) |
| 4.2 "Not to build" list incomplete | Extended with 6 additional items (Section 3.4) |
| 5.1 Phase 0 underspecified | Phase 0 is now the MVO with explicit schema, state machine, and validation plan (Sections 5, 13) |
| 5.2 Chicken-and-egg testing | Phase 1a builds verification tools with manual testing; Phase 1b uses orchestrator + verification tools (implementation plan) |
| 5.3 Phase 3 aspirational | Concrete success criteria, abort conditions, and metrics defined (Section 10.4) |
| 6.1 Extraction plan is a wish list | Specific files, modifications, and priority order documented (Section 11) |
| 6.2 Dashboard may not need aviary | Dashboard deferred to Phase 2+. Start with sqlite3 queries (Section 12.5) |
| 7.1 Task graph size at scale | Max hierarchy depth, deterministic query tools, orchestrator works with summaries (Section 5.2) |
| 7.2 Verification time at scale | Tiered verification strategy (Section 4.5) |
| 7.3 Git worktree overhead | Max worktree count, immediate cleanup, sparse checkout for large repos (Section 6.3, 11.2) |
| 8.1 Sequential vs parallel not justified | Sequential by default, parallel opt-in (Section 12.8) |
| 8.2 No comparison with Composio | Composio's reconciler and auto-rebase studied; serialized merge queue chosen for simplicity (decision D-3 in decisions log) |
| 8.3 No comparison with Overstory | Overstory's SQLite mail system evaluated; simpler SDK-based approach chosen (decision D-4) |
| 8.4 No repository map pattern | Repo map cached and included in worker context (Section 4.3) |
| 8.5 SDD not integrated | Contract-based task validation integrates spec-driven principles (Section 9) |

---

## 15. Glossary

| Term | Definition |
|------|-----------|
| **Conductor** | This orchestrator system |
| **Worker** | A subagent spawned by the orchestrator to implement a single task |
| **Reviewer** | A read-only subagent that evaluates a worker's output |
| **Task store** | The SQLite database holding all task state |
| **Task contract** | Machine-checkable pre/postconditions for a task |
| **Merge queue** | Serialized queue ensuring only one merge proceeds at a time |
| **Orchestrator rotation** | Killing and restarting the orchestrator session to prevent context degradation |
| **Baseline verification** | Running the full verification pipeline on main before any work begins |
| **MVO** | Minimum Viable Orchestrator -- the smallest working v0 |
