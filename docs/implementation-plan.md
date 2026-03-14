# Conductor: Implementation Plan

**Version:** 1.0
**Date:** 2026-03-13
**Companion to:** `orchestrator-spec-v0.2.md`

---

## Phase 0: Foundation (MVO)

**Goal:** A working orchestrator that can process a linear sequence of tasks against a local repository. Manual task creation, sequential execution, no review subagent.

**Can use Conductor itself:** No. This phase must be built manually or with a single Claude Code session.

### Phase 0a: Task Store and State Machine

**Deliverables:**
1. SQLite schema (`tasks`, `task_dependencies`, `task_logs`) with migration runner.
2. Task state machine: valid transitions, `getNextStates()`, `isValidTransition()`.
3. Task CRUD operations: `createTask()`, `updateTaskStatus()`, `getReadyTasks()`, `getTask()`.
4. Dependency management: `insertDependency()` with cycle detection CTE.
5. Unit tests for all of the above.

**Extraction source:** Aviary `src/lib/db/schema.ts` (migration pattern), `src/lib/db/dependencies.ts` (cycle detection), `src/lib/agents/workflow.ts` (state machine pattern).

**Relative complexity:** Low.

**Riskiest assumption:** The task schema captures all state needed for crash recovery. **Test early:** Manually kill the process mid-task and verify recovery.

### Phase 0b: Worker Spawning and Verification

**Deliverables:**
1. Worker spawner: SDK `query()` call with structured task context template.
2. Context builder: given a task + repo, produce the structured context JSON.
3. Verification runner: execute build/typecheck/lint/test commands and parse results.
4. Result parser: extract structured output from worker response via `--json-schema`.
5. Integration test: spawn a worker on a trivial task in a test repo.

**Extraction source:** Aviary `src/lib/agents/claude-md.ts` (tech stack detection, context building), `src/lib/agents/orchestrator-prompts.ts` (prompt structure), `src/lib/agents/orchestrator.ts` (`parseClaudeJsonOutput()`).

**Relative complexity:** Medium. The SDK integration is the first point of real complexity.

**Riskiest assumption:** SDK `query()` provides sufficient control over worker behavior (tool restrictions, cost caps, structured output). **Test early:** Build a minimal "hello world" worker before building the full context pipeline.

### Phase 0c: Merge and Recovery

**Deliverables:**
1. Merge handler: rebase on main, re-run fast verification, merge, cleanup worktree.
2. Crash recovery: on startup, reconcile task store with git/process state.
3. Worktree management: create, cleanup, orphan detection.
4. Graceful shutdown: wait for in-flight workers, close DB.

**Extraction source:** Aviary `src/lib/agents/worktree.ts` (worktree CRUD, orphan cleanup), `src/lib/agents/recovery.ts` (PID-based process detection, exit code reading), `src/lib/agents/cleanup.ts` (merge and cleanup), `src/lib/agents/workflow-tracker.ts` (graceful shutdown).

**Relative complexity:** Medium. Merge conflict handling is the hardest part.

**Riskiest assumption:** Serialized merge queue does not become a bottleneck. **Test early:** Run 3 sequential tasks that touch different files and verify the merge queue processes them correctly.

### Phase 0d: Main Loop

**Deliverables:**
1. Main orchestrator loop: pull ready task -> spawn worker -> verify -> merge -> repeat.
2. Basic anomaly detection: timeout and token budget.
3. CLI interface: `conductor run <repo-path> --tasks <task-file>` reads tasks from JSON, processes them.
4. Simple status output: log to stdout with task progress.

**Dependencies:** 0a, 0b, 0c.

**Relative complexity:** Low (glue code connecting the above components).

**Riskiest assumption:** The main loop can recover from arbitrary worker failures. **Test early:** Deliberately make a worker fail (bad task spec) and verify the loop continues.

### Phase 0 Validation

Run the MVO against a real (small) project:
1. Create 5-10 tasks manually for a ~500 LOC project.
2. Run `conductor run` and verify it completes all tasks.
3. Verify crash recovery by killing the process mid-task and restarting.
4. Verify the final state of the repo is correct (all changes merged, tests pass).

---

## Phase 1: Quality and Robustness

**Goal:** Add review subagent, scope enforcement, and baseline verification. The orchestrator can now catch semantic errors, not just test failures.

**Can use Conductor itself:** Partially. Use the MVO to implement some of these features, but review manually since the review subagent does not exist yet.

### Phase 1a: Verification Infrastructure

**Deliverables:**
1. Baseline verification runner: run full pipeline on main before work begins, record results.
2. Flaky test detection: run test suite 3x, identify inconsistent tests.
3. Tiered verification: per-task (fast) vs. per-merge (full) vs. periodic (comprehensive).
4. Test impact analysis integration: detect framework-specific features (`--changedSince`, `--testmon`).

**Relative complexity:** Medium.

**Dependencies:** Phase 0.

### Phase 1b: Review Subagent

**Deliverables:**
1. Review subagent definition with read-only tools, structured JSON output.
2. Four-layer review: scope check (deterministic) + diff review (LLM) + integration review (LLM) + proposed issues.
3. Review verdict parsing and feedback loop back to worker.
4. Review retry logic (max 2 review attempts before treating as pass-with-warning).

**Extraction source:** Aviary `src/lib/agents/orchestrator-prompts.ts` (review prompt structure, verdict JSON schema), `src/lib/agents/orchestrator.ts` (`runReview()`, `parseVerdict()`).

**Relative complexity:** Medium.

**Dependencies:** Phase 0.

### Phase 1c: Scope Enforcement

**Deliverables:**
1. `PreToolUse` hook script that denies `Edit`/`Write` calls outside `allowed_paths`.
2. Hook installation mechanism (write to `.claude/settings.json` before spawning worker).
3. Scope violation detection and response (revert + re-prompt).

**Relative complexity:** Low.

**Dependencies:** Phase 0b (worker spawning must support hooks).

### Phase 1d: Contract Validation

**Deliverables:**
1. Precondition checker: verify branch clean, tests pass, required files exist before spawning worker.
2. Postcondition checker: verify all tests pass, no out-of-scope changes, lint clean after worker completes.
3. Contract definition format (YAML per task, or inline in task JSON).
4. Governance enforcement: cost budget, retry limits, forbidden operations.

**Relative complexity:** Low-Medium.

**Dependencies:** Phase 1a (baseline verification), Phase 1c (scope enforcement).

---

## Phase 2: Intelligence and UX

**Goal:** Task decomposition, parallel execution, dashboard, and human interaction. The orchestrator can now take a high-level goal and decompose it into tasks autonomously.

**Can use Conductor itself:** Yes. Use the Phase 1 orchestrator (with review subagent) to build Phase 2 features. This is the first self-bootstrapping validation.

### Phase 2a: Task Decomposition

**Deliverables:**
1. Decomposition subagent: takes a high-level goal + repo context, produces a task graph.
2. Task graph validation: cycle detection, hierarchy depth check, scope analysis.
3. Intent confirmation UI: present decomposition to user for approval before work begins.
4. Iterative decomposition: decompose large tasks into smaller ones recursively (up to 4 levels).

**Extraction source:** Aviary `src/lib/agents/orchestrator.ts` (`createChildIssues()`, decomposition JSON format), `src/lib/agents/auto-selector.ts` (eligibility query with dependency checking).

**Relative complexity:** High. This is where the orchestrator's judgment is most critical.

**Riskiest assumption:** LLM-generated decompositions produce tasks that are actually independent and correctly scoped. **Test early:** Decompose a well-understood feature and manually verify the task graph before executing it.

### Phase 2b: Parallel Execution

**Deliverables:**
1. Independence verification: check that concurrent tasks have no overlapping `allowed_paths`.
2. Concurrent worker management: spawn multiple SDK `query()` calls, track all.
3. Serialized merge queue with proper locking for concurrent completions.
4. Codebase-area overlap detection (borrowed from aviary's auto-selector).

**Extraction source:** Aviary `src/lib/agents/auto-selector.ts` (codebase area overlap check, max concurrent agent limit, transactional claim pattern).

**Relative complexity:** High. Correct concurrent execution with shared state is inherently hard.

**Dependencies:** Phase 2a (decomposition must produce independence metadata).

**Riskiest assumption:** Independence verification catches all conflicts. **Test early:** Run 2 parallel tasks on a test repo where they have a hidden dependency (shared utility function). Verify the system catches it.

### Phase 2c: Dashboard

**Deliverables:**
1. Terminal-based status display: task tree with progress, active workers, recent completions.
2. Web dashboard (optional): lightweight HTML + polling reads SQLite directly.
3. Real-time updates: file watcher on SQLite WAL or polling.
4. Anomaly alerts displayed in dashboard.

**Relative complexity:** Low-Medium. Do not over-engineer this.

**Dependencies:** Phase 0 (task store).

### Phase 2d: GitHub Integration

**Deliverables:**
1. Import GitHub issues as tasks (using `gh issue list` + analysis).
2. Create PRs from completed work (using `gh pr create`).
3. Sync task status with GitHub issues.
4. Post review comments on PRs.

**Extraction source:** Aviary `src/lib/agents/orchestrator-git.ts` (PR lifecycle), `src/lib/db/issues.ts` (issue sync).

**Relative complexity:** Medium. GitHub API interactions are well-understood but have edge cases.

**Dependencies:** Phase 0 (core orchestrator).

---

## Phase 3: Self-Improvement

**Goal:** The orchestrator proposes, tests, and adopts its own improvements, gated by measured metrics.

**Can use Conductor itself:** Yes, for implementation. The self-improvement framework evaluates changes to the orchestrator's own configuration.

### Phase 3a: Metrics Collection

**Deliverables:**
1. Automatic collection of all 8 metrics (completion rate, tokens, cost, duration, retry rate, review pass rate, escalation rate, post-merge defect rate).
2. Per-task-type baselines computed from historical data.
3. Metrics query API: `getBaseline(taskType, metric)`, `getExperimentResults(experimentId)`.

**Relative complexity:** Low.

**Dependencies:** Phase 0 (task_logs), Phase 1b (review subagent for review pass rate).

### Phase 3b: Experiment Framework

**Deliverables:**
1. Experiment log table and CRUD operations.
2. A/B test mechanism: run N tasks with change, compare against baseline.
3. Statistical comparison: 2-sigma improvement threshold.
4. Automatic revert on regression.
5. Abort condition: 5 consecutive failed experiments stops self-improvement.

**Relative complexity:** Medium.

**Dependencies:** Phase 3a.

### Phase 3c: Self-Improvement Agent

**Deliverables:**
1. Observation agent: analyzes task_logs for patterns (high failure rate, token waste, slow tasks).
2. Hypothesis generator: proposes specific, testable changes (prompt modifications, tool restrictions, model routing).
3. Integration with experiment framework: proposed changes are tested automatically.
4. Human approval gate: proposed structural changes require human sign-off before permanent adoption.

**Relative complexity:** High. The self-improvement agent's quality determines the system's long-term trajectory.

**Dependencies:** Phase 3b.

**Riskiest assumption:** The self-improvement agent generates useful hypotheses. Research (SICA) shows agents struggle to generate truly novel ideas. **Test early:** Run the observation agent on a set of task logs and evaluate whether its hypotheses are actionable.

---

## Phase Dependencies

```
Phase 0a (Task Store) ──────────┐
Phase 0b (Worker Spawning) ─────┤
Phase 0c (Merge & Recovery) ────┤
                                v
                         Phase 0d (Main Loop)
                                │
              ┌─────────────────┼─────────────────┐
              v                 v                  v
      Phase 1a (Verification) Phase 1b (Review) Phase 1c (Scope)
              │                 │                  │
              └────────┬────────┘                  │
                       v                           │
                Phase 1d (Contracts) ──────────────┘
                       │
         ┌─────────────┼────────────────┐
         v             v                v
  Phase 2a (Decomp) Phase 2c (Dashboard) Phase 2d (GitHub)
         │
         v
  Phase 2b (Parallel)
         │
         v
  Phase 3a (Metrics) -> Phase 3b (Experiments) -> Phase 3c (Self-Improvement)
```

---

## Risk Register

### Risk 1: SDK limitations
**What:** The Claude Agent SDK may not support all features needed (e.g., worktree isolation, hook callbacks, structured output in subagents).
**Likelihood:** Medium. The SDK is relatively new (renamed September 2025).
**Impact:** High. Would require falling back to CLI subprocess management (which aviary already does successfully).
**Mitigation:** Build a minimal SDK integration test in Phase 0b before committing to the SDK approach. Have CLI subprocess management as a documented fallback.

### Risk 2: Merge queue throughput
**What:** Serialized merge queue becomes a bottleneck with many parallel workers.
**Likelihood:** Low (default is sequential execution, max 3 parallel workers).
**Impact:** Medium. Would slow down parallel execution.
**Mitigation:** Monitor merge queue wait times. If consistently > 5 minutes, upgrade to optimistic rebase.

### Risk 3: Task decomposition quality
**What:** LLM-generated task decompositions produce tasks that are too large, too small, or incorrectly scoped.
**Likelihood:** High. This is a known hard problem.
**Impact:** High. Bad decomposition cascades into failed tasks, wasted tokens, wrong results.
**Mitigation:** Mandatory human review of decomposition before execution (intent confirmation). Track decomposition quality metrics. Start with human-created task lists and gradually introduce automated decomposition.

### Risk 4: Verification false positives/negatives
**What:** Tests pass but code is wrong (false positive), or tests fail spuriously (false negative).
**Likelihood:** Medium. Flaky tests are endemic.
**Impact:** Medium. False positives let bad code through; false negatives waste retries.
**Mitigation:** Baseline verification + flaky test detection (Phase 1a). Layered verification with LLM review (Phase 1b).

### Risk 5: Self-improvement convergence
**What:** The self-improvement system either proposes useless changes or converges on a local optimum.
**Likelihood:** High (research shows agents struggle with novel ideas).
**Impact:** Low (self-improvement is Phase 3 and explicitly gated by abort conditions).
**Mitigation:** Define concrete success criteria (Section 10.4 of spec). Abort after 5 failed experiments. Human review of all proposed structural changes.

### Risk 6: Aviary extraction drift
**What:** Extracted aviary code diverges from the original, losing the benefit of aviary's battle-tested patterns.
**Likelihood:** Medium. One-time extraction means no upstream sync.
**Impact:** Low. The extraction is for patterns, not exact code. Aviary continues to be a reference.
**Mitigation:** Document which aviary patterns were extracted and why. When aviary solves a new problem well, manually port the pattern.

---

## Effort Estimates (Relative)

| Phase | Relative Complexity | Notes |
|-------|-------------------|-------|
| 0a: Task Store | 1x | Straightforward SQLite + state machine |
| 0b: Worker Spawning | 2x | SDK integration is the first real complexity |
| 0c: Merge & Recovery | 2x | Merge conflicts are inherently tricky |
| 0d: Main Loop | 1x | Glue code |
| 1a: Verification | 2x | Framework-specific test impact analysis |
| 1b: Review Subagent | 2x | Prompt engineering + verdict parsing |
| 1c: Scope Enforcement | 1x | Hook script is simple |
| 1d: Contracts | 1.5x | Integration of multiple subsystems |
| 2a: Decomposition | 3x | Hardest judgment problem |
| 2b: Parallel Execution | 3x | Concurrent correctness |
| 2c: Dashboard | 1.5x | If kept simple |
| 2d: GitHub Integration | 2x | API edge cases |
| 3a: Metrics | 1x | Straightforward data collection |
| 3b: Experiments | 2x | Statistical comparison framework |
| 3c: Self-Improvement | 3x | Open-ended agent quality |

**Total estimated complexity units:** ~25x (where 1x is roughly "one focused development session").
