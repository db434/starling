# Spec Review: Agent Orchestrator Draft v0.1

**Reviewer:** Claude Opus 4.6
**Date:** 2026-03-13
**Documents reviewed:** `orchestrator-spec-draft.md` (the spec), `agent-orchestrator-research-report.md` (the research)

---

## Executive Summary

The spec makes sound high-level choices --- hierarchical orchestration, deterministic verification, fresh context per task, git-based checkpointing --- all well-supported by the research. But it is dangerously underspecified in the areas that will actually determine success or failure. The architecture diagram shows three boxes and some arrows; the hardest problems live in the arrows. Below are 32 specific issues organized by the review categories requested.

---

## 1. Architectural Gaps

### 1.1 No merge strategy defined

The spec says workers operate in worktrees and commit to main on success (step 6 of the core work loop). It does not address what happens when Worker B's worktree has diverged from main because Worker A merged while B was running. The spec's own open questions list acknowledges this ("How to handle merge conflicts when multiple workers touch overlapping areas?") but leaves it unanswered.

This is not an edge case. It is the central coordination problem. The research documents that Cursor's initial equal-status agent approach failed twice on exactly this problem (Section 2.5), and Composio built an explicit reconciler and auto-rebase system for it.

**Proposed solution:** Define a concrete merge protocol. Options:
- **Pessimistic:** Partition the codebase by directory/module. Workers only touch their assigned partition. Orchestrator enforces this via file-path constraints in task definitions. Simple, limits parallelism.
- **Optimistic with rebase:** Worker completes, rebases on latest main, re-runs verification. If rebase conflicts, orchestrator re-queues the task. Composio does this.
- **Serialized merge queue:** Workers complete in parallel but merge sequentially through a lock. Each merge triggers re-verification against updated main. GitHub merge queues work this way.

The spec should pick one (or a combination) and specify it. I recommend starting with serialized merge queue (simplest correctness guarantee) with a path toward optimistic rebase as the system matures.

### 1.2 No state persistence or crash recovery

The spec mentions no mechanism for surviving an orchestrator crash, machine restart, or network interruption. "Long autonomous runs" (Priority 2) are meaningless without this. The research explicitly identifies crash recovery as an aviary extraction target ("stalled PID detection") but the spec has no design for it.

**Proposed solution:** The orchestrator's state must be fully reconstructable from the Tasks API files and git history. Define the invariant explicitly: the Tasks API JSON is the single source of truth, and any orchestrator session can resume from it. On startup, the orchestrator should:
1. Read all task states from the Tasks API.
2. Check git log for any completed-but-not-marked-done tasks.
3. Kill any orphaned worktree processes.
4. Resume from the current task graph state.

### 1.3 No worker-to-orchestrator communication protocol

Step 8 says "flag for orchestrator judgment" when retries are exhausted, and the diagram says workers "report results back to orchestrator." How? The spec does not define the communication mechanism. Are workers writing to a shared file? Updating the Tasks API directly? Sending structured JSON to stdout? The orchestrator is a Claude Code session --- how does it poll or receive notifications from concurrent workers?

**Proposed solution:** Define explicitly:
- Workers update task status in the Tasks API upon completion/failure.
- Workers write a structured result file (JSON) to a known location: `{worktree}/.agent-result.json` containing: status, verification results, commit SHA (if any), error summary, token count.
- The orchestrator polls task statuses on a defined interval or uses filesystem watches.

### 1.4 No context handoff between orchestrator and workers

The spec says workers get "task context" (step 3) but never defines what that context contains. This is critical because the research shows that context engineering is the primary determinant of agent success (Spotify, Osmani, Crawshaw). "Fresh context per task" is a principle, not a design.

**Proposed solution:** Define a task context template:
- The task description and acceptance criteria (from the task spec).
- Relevant file paths (from dependency analysis or explicit specification).
- Relevant CLAUDE.md rules.
- The verification commands to run.
- Constraints: which files/directories the worker may modify.
- What the worker must NOT do (no refactoring outside scope, no disabling tests).

### 1.5 The review subagent is underspecified

Step 5 says "spawn review subagent (separate context, diff-only)." This is one sentence for what the research identifies as one of the most critical components. The research (Section 3.4) describes 15+ types of specialized review checks. "Diff-only" review will miss architectural violations that are only visible in the broader context.

**Proposed solution:** Define review scope explicitly:
- **Deterministic checks** (already in verification pipeline): lint, typecheck, build, tests.
- **Diff-level review:** Does the diff match the task spec? Any obvious bugs? Any style violations? (LLM review of diff + task spec.)
- **Integration review:** Does this change break assumptions in other parts of the codebase? (LLM review of diff + affected file contexts.) This requires more than "diff-only."
- **Scope review:** Did the worker change anything outside its mandate? (Deterministic: compare changed file paths against allowed paths.)

### 1.6 No resource management or concurrency limits

The spec implies parallel workers ("parallel work where safe" in Priority 4) but never specifies:
- How many workers can run concurrently.
- How resource limits (CPU, memory, API rate limits) are managed.
- How the orchestrator decides between sequential and parallel execution.

At the upper end of the scale target (1M LOC), running many concurrent workers each spawning builds and test suites will saturate machine resources.

**Proposed solution:** Define a concurrency model:
- Max concurrent workers (configurable, default 3-5).
- Workers queued when limit reached.
- Resource-aware scheduling: heavy tasks (full test suite) get exclusive slots; light tasks (linting a single file) can run more concurrently.

---

## 2. Correctness Risks

### 2.1 The verification pipeline cannot catch semantic errors

The spec's verification pipeline (build, typecheck, lint, tests, static analysis) is necessary but not sufficient. The research documents that AI code has 75% more logic errors and 1.5-2x more security vulnerabilities (Section 2.2, 2.6). Tests only catch bugs they were written to catch. If the worker writes the implementation AND the tests (as implied by the spec), the tests will confirm the worker's understanding, not the user's intent. This is the test oracle problem, acknowledged by the research (Section 3.5) but not addressed in the spec.

**Proposed solution:** Layer the verification:
1. **Existing tests** (regression): Must pass. Not written by the worker.
2. **Worker-written tests**: Provide coverage but are suspect --- they verify the worker's interpretation.
3. **Spec-derived acceptance tests**: Written during planning (before implementation), ideally by a different agent or the user. These are the oracle.
4. **LLM-as-Judge**: As Spotify does --- a separate model reviews whether the output matches the spec intent, not just whether tests pass. The research shows this catches ~25% of sessions that pass tests but violate intent (Section 3.5).

The spec must make the distinction between "tests the worker writes" and "tests that existed before the worker" explicit, and weight them differently in verification.

### 2.2 What happens when the verification pipeline itself has bugs?

The spec treats the verification pipeline as a trusted oracle. But:
- A misconfigured linter could suppress real warnings.
- A test suite with flaky tests could cause spurious failures (or worse, spurious passes).
- A build script could silently skip steps.

The spec has no mechanism for verifying the verifiers.

**Proposed solution:**
- **Baseline verification:** Before the orchestrator begins work, run the entire verification pipeline on the current main branch and record the baseline. Any new failures are regressions; any disappeared failures are suspicious.
- **Flaky test detection:** Run the test suite N times on an unchanged codebase. Tests that produce different results are marked flaky and excluded from gate decisions (but logged for investigation).
- **Verification pipeline itself is a task:** The self-improvement system (Section on experiment log) should periodically audit the verification pipeline. Are there dead tests? Are there lint rules that never trigger? Is coverage actually measuring what we think?

### 2.3 No specification of what "correct" means at the project level

The spec focuses on per-task correctness but never defines project-level correctness. Individual tasks can each pass verification while the aggregate introduces:
- Architectural drift (each worker makes locally reasonable but globally inconsistent decisions).
- Convention divergence (the research calls this "convention drift" in Section 2.6).
- Implicit coupling between independently-verified components.

The research identifies cross-session coherence as an open problem (Section 5).

**Proposed solution:**
- **Architectural invariants file:** A machine-readable document (part of the spec/plan) defining project-level constraints: dependency rules (module A must not import module B), naming conventions, API contract schemas, performance budgets.
- **Integration verification stage:** After merging N tasks (or periodically), run a full integration test + architectural lint against the invariants file.
- **Architecture review agent:** Periodically (not per-task), spawn an agent that reviews the last N commits holistically for drift, duplication, and inconsistency.

### 2.4 The retry mechanism lacks a learning loop

Step 7 says "retry (up to N times)" when verification fails. But retrying with identical context and instructions is unlikely to produce different results. The research shows agents get worse, not better, as context accumulates errors (Section 2.1).

**Proposed solution:** Define an escalation strategy:
1. **First retry:** Feed the specific error output back to the worker. (This is implied but should be explicit.)
2. **Second retry:** Simplify the task. Ask the worker to implement a smaller subset.
3. **Third retry:** Spawn a fresh worker with a different approach hint (e.g., "the previous attempt failed because X; try Y instead").
4. **Retries exhausted:** Decompose the task further, or escalate to the orchestrator for replanning.

Never retry with identical inputs.

### 2.5 The spec assumes correct specs and plans

The entire architecture assumes the task decomposition is correct and the spec accurately reflects user intent. But the research documents that agents struggle with ambiguous requirements (Devin performance data, Section 1.4) and that the spec itself can be wrong.

There is no mechanism for a worker to signal "this task spec is contradictory" or "this task is impossible given the current codebase state." The only escape hatch is "flag for orchestrator judgment" after retries are exhausted --- which wastes N retries before the real problem is identified.

**Proposed solution:**
- Allow workers to report "blocked: spec issue" immediately, without consuming retries.
- Define a "spec validation" phase before implementation begins: the worker reads the task spec and the relevant code, then confirms feasibility or raises objections.
- The orchestrator should treat repeated failures on related tasks as a signal that the parent task or plan needs revision, not just that individual workers are failing.

---

## 3. Autonomy Risks

### 3.1 Circular dependencies in the task graph

The spec says dependencies are encoded "by convention (parent task ID in metadata)" and that `ready` queries surface unblocked leaf tasks. But there is no mechanism to detect or prevent circular dependencies. If Task A depends on Task B which depends on Task A, the system will deadlock silently --- no tasks will ever become `ready`, and the anomaly detection table has no entry for "no tasks available but project not complete."

**Proposed solution:**
- Run a topological sort on the task graph at plan time. If the sort fails, the graph has cycles. Report them immediately.
- Add an anomaly: "No ready tasks but incomplete tasks remain" -> likely circular dependency or unsatisfiable dependency.

### 3.2 Tasks that are too large but cannot be decomposed further

The spec's open questions ask "What's the right task granularity heuristic?" but this is not just a heuristic question. Some tasks are inherently large (e.g., "migrate the database schema" requires coordinated changes across many files that must be atomic). The spec has no concept of an atomic-but-large task.

**Proposed solution:**
- Define a task size budget (e.g., max expected tokens, max files changed).
- When a task exceeds the budget, the orchestrator attempts decomposition.
- If decomposition fails (the task is inherently atomic), the orchestrator allocates a larger context budget and runs the worker with enhanced context (more relevant files pre-loaded, detailed instructions).
- Define this as a known risk category in the anomaly table with specific monitoring.

### 3.3 The orchestrator's own context degradation

This is listed as an open question but it is an existential threat. The orchestrator is a Claude Code session. Over a long run managing 50+ tasks, its context will degrade (the research documents this thoroughly in Section 2.1: "sudden performance drops rather than gradual degradation"). When the orchestrator's judgment degrades, every decision downstream is compromised --- task decomposition, anomaly response, replanning. The thin-layer architecture amplifies this because the orchestrator makes all judgment calls.

**Proposed solution:** The orchestrator must periodically refresh itself:
- **Structured state externalization:** All orchestrator state lives in the Tasks API and external files, never only in the conversation context. The orchestrator should be able to be killed and restarted from external state at any time.
- **Orchestrator rotation:** After N tasks or M tokens, spawn a new orchestrator session that reads the current state from external files. The old session is terminated. This is the "stateless-but-iterative" pattern the research recommends (Osmani, Section 4.3).
- **Self-check:** Periodically, the orchestrator summarizes its understanding of the project state and compares it against the actual task graph. Divergence triggers a refresh.

### 3.4 External dependencies being unavailable

The spec assumes all verification can be done locally. Real projects depend on external services: package registries (npm, PyPI), APIs for integration tests, databases, CI services. If `npm install` fails because the registry is down, the worker will retry N times and escalate, wasting tokens and time.

**Proposed solution:**
- Categorize failures as "code errors" vs. "environment errors."
- Environment errors (network timeouts, service unavailable, rate limits) should trigger a pause-and-retry with backoff, not a task retry.
- Add "external dependency unavailable" to the anomaly table.

### 3.5 The orchestrator misunderstanding user intent

The spec says agents should "only surface to the user when goals are unclear." But who decides that goals are unclear? The orchestrator. If the orchestrator misunderstands the user's intent and is confident in its misunderstanding, it will proceed autonomously in the wrong direction for a long time.

The research documents this with Devin: it "performs worse when you keep telling it more after it starts" (Section 1.4), and the 39-point perception gap (Section 2.3) shows that both humans and agents are poor judges of whether things are going well.

**Proposed solution:**
- **Mandatory intent confirmation:** Before beginning work, the orchestrator presents its decomposition and plan to the user for approval. This is a one-time cost that prevents long wrong-direction runs.
- **Progress checkpoints:** At defined milestones (e.g., every 10 tasks, or at phase boundaries), surface a summary to the user: "Here's what was done, here's what's next, here's any concerns." Not blocking --- the user can dismiss it --- but visible.
- **Drift detection:** The anomaly "Agent not solving the right problem" should not only compare output against spec, but also periodically re-read the original user request and compare the current trajectory against it.

### 3.6 No graceful degradation or partial delivery

The spec has no concept of "good enough" or partial completion. If the system encounters a task it cannot solve, it escalates. If many tasks cannot be solved, the system is stuck in an escalation loop. There is no mechanism to:
- Deliver what is complete so far.
- Skip non-critical tasks and continue.
- Downgrade a task (e.g., implement a simpler version).

**Proposed solution:**
- Tasks should have a priority/criticality field: critical (blocks the project), important (degrades the project if missing), nice-to-have (skip if stuck).
- The orchestrator should be able to skip nice-to-have tasks and note them as deferred.
- At any point, the user should be able to ask "give me what you have" and get a coherent partial deliverable (all merged work on main, plus a summary of remaining tasks).

---

## 4. Thin Layer Claim

### 4.1 Is it actually thin?

The spec claims to be "not a framework" but it specifies: a task queue with hierarchical dependency resolution, a work loop with 9 steps, an anomaly detection system with 9 anomaly types, a verification pipeline with 5 stages, a review subagent, a web dashboard with real-time updates, a self-improvement system with 6 stages, and GitHub integration with 4 features. That is not thin. That is a framework.

The "thin layer" claim risks becoming a self-deception that prevents the team from allocating appropriate engineering effort to what is, in reality, a substantial system.

**Proposed solution:** Either:
- **Accept it is a framework** and plan accordingly (testing strategy, documentation, versioning, etc.).
- **Actually make it thin** by defining the minimum viable orchestrator: task queue + work loop + verification + git checkpointing. Cut the dashboard, self-improvement, anomaly detection (beyond basic timeouts), and GitHub integration from v1. These are all independently valuable and can be added incrementally.

I recommend the second option. The minimum viable orchestrator is:
1. Task queue (Tasks API).
2. Task decomposition (orchestrator judgment).
3. Worker spawning with context (subagents in worktrees).
4. Verification pipeline (deterministic).
5. Git commit/rollback.
6. Basic anomaly detection (timeout, token budget).

Everything else is Phase 2+.

### 4.2 The "What NOT to build" list is good but incomplete

The spec correctly says not to build custom agent spawning, worktree management, task database, or SDLC role hierarchy. But it should also explicitly say not to build:
- Custom LLM routing or model selection.
- Custom retry/backoff infrastructure (use simple loops).
- Custom logging framework (use structured files).
- Custom diff/merge tooling (use git).

Every "not to build" decision should have a corresponding "use X instead" decision.

---

## 5. Self-Bootstrapping Feasibility

### 5.1 Phase 0 is underspecified and critical

"Manual bootstrap --- task schema, core skill/hook structure, basic loop" is the entire foundation. If Phase 0 is wrong, everything built on top is wrong. Yet it gets one line.

**Proposed solution:** Phase 0 needs its own mini-spec:
- Define the task JSON schema explicitly (fields, states, transitions).
- Define the skill/hook file structure.
- Write the basic work loop as a concrete script or skill, not a description.
- Define the verification pipeline configuration format.
- Build and test Phase 0 manually with a trivial project (e.g., a 100-line CLI tool) before proceeding.

### 5.2 Chicken-and-egg: testing the orchestrator

Phase 1 says "use crude orchestrator to build dashboard and verification tools." But the crude orchestrator has no verification tools yet (those are being built in Phase 1). So the orchestrator is building its own verification pipeline without any verification pipeline. Code produced in Phase 1 has no correctness guarantees.

**Proposed solution:**
- Phase 1 must use external verification: manual review, or a separate pre-existing test suite for the orchestrator's own code.
- Better: split Phase 1 into Phase 1a (build verification tools, test them manually) and Phase 1b (use crude orchestrator + verification tools to build the dashboard).

### 5.3 Phase 3 is aspirational without a feedback mechanism

"System proposes its own improvements, gated by external verification" presupposes that the self-improvement system works, that the improvements are measurable, and that "external verification" is defined. None of these are specified.

The research on SICA (Section 4.1) shows that self-improving agents "struggled to generate truly novel ideas" and suffer from "path dependency." Phase 3 risks being a dead end.

**Proposed solution:** Define Phase 3 success criteria concretely:
- What metrics must improve? (Task completion rate, token efficiency, time per task, defect rate.)
- What is "external verification"? (The existing test suite? A human reviewer? A separate LLM judge?)
- What is the abort condition? (If N proposed improvements in a row fail to improve metrics, stop self-improvement and focus on manual tuning.)

---

## 6. Aviary Extraction

### 6.1 The extraction plan is a wish list, not a plan

The spec says to extract:
- Dashboard UI patterns (React components, WebSocket streaming)
- State machine definitions (workflow stages, transitions)
- GitHub integration (issue sync, PR creation, review comments)
- Crash recovery patterns (stalled PID detection)
- Config-driven stage skipping

But it does not specify:
- Which aviary files/modules contain these patterns.
- Whether these patterns are directly reusable or need significant adaptation.
- Whether aviary's architecture is compatible with the orchestrator's architecture.
- What the dependency relationship is (does the orchestrator need aviary as a dependency, or is this a one-time code extraction?).
- A priority order for extraction.

**Proposed solution:** Before extraction, conduct an aviary audit:
1. Identify the specific files/modules for each extraction target.
2. Assess compatibility: does the aviary pattern assume infrastructure the orchestrator will not have?
3. Estimate adaptation effort for each.
4. Prioritize: crash recovery and state machines are more critical than dashboard UI.
5. Define whether this is "copy and adapt" or "import as dependency."

### 6.2 The dashboard may not need aviary

The dashboard is described as a "lightweight web app reading Tasks API JSON files." If the Tasks API stores state as JSON files and the dashboard just reads and displays them, this is a straightforward file-watching web app. Extracting React components and WebSocket streaming from aviary may introduce more complexity than writing a simple dashboard from scratch.

**Proposed solution:** Build the simplest possible dashboard first (static HTML + polling, or a terminal-based display). Extract from aviary only if the simple version proves insufficient.

---

## 7. Scale Concerns

### 7.1 Task graph size at 1M LOC

At 1M LOC, a project might have hundreds of features, each decomposable into tens of tasks. A task graph of 500-2000 tasks is plausible. The spec's "hierarchy encoded by convention" approach (parent task ID in metadata) will become unwieldy:
- Querying for ready tasks requires scanning all tasks and checking all dependencies. O(n*m) where n = tasks and m = average dependencies.
- The orchestrator's context cannot hold a summary of 2000 tasks.
- Progress rollup across deep hierarchies is error-prone with convention-based encoding.

**Proposed solution:**
- Define a maximum hierarchy depth (e.g., 3-4 levels: epic -> feature -> task -> subtask).
- Implement task graph queries as deterministic tools (not orchestrator judgment): `get_ready_tasks`, `get_blocked_tasks`, `get_progress_summary`.
- The orchestrator should work with summaries, not the full task graph. A deterministic tool produces the summary.

### 7.2 Verification time at scale

At 1M LOC, a full test suite might take 30-60 minutes. Running it per-task is infeasible. The spec says "focused on changed areas + regression suite" but does not define how to determine the "focused" subset. Test impact analysis is a hard problem.

**Proposed solution:**
- Define a tiered verification strategy:
  - **Per-task:** Fast checks only --- build, typecheck, lint, unit tests for changed files.
  - **Per-merge:** Broader test suite --- affected module tests, integration tests.
  - **Periodic (nightly/milestone):** Full regression suite, performance tests, security scans.
- Invest in test impact analysis tooling (or document which frameworks support it, e.g., Jest's `--changedSince`, pytest-testmon).

### 7.3 Git worktree overhead at scale

Many concurrent worktrees of a 1M LOC project consume significant disk space and I/O. Each worktree is a separate checkout. With 5 concurrent workers, that is 5 full copies of the working tree (though git objects are shared).

**Proposed solution:**
- Set a maximum worktree count.
- Clean up worktrees immediately after task completion.
- For very large repos, consider sparse checkouts in worktrees (only check out files relevant to the task).

---

## 8. Missing Comparisons and Alternatives

### 8.1 Single-agent sequential vs. multi-agent parallel

The research repeatedly warns that multi-agent coordination loses 41% of solo capability (CooperBench) and incurs 1.6-6.2x token overhead (Section 2.5, 1.1). The spec assumes multi-agent parallelism is desirable but never justifies this against the simpler alternative: a single agent working sequentially through tasks with fresh context per task.

For many projects in the 10K-100K LOC range, a single sequential agent with good task decomposition may outperform parallel workers in both correctness and token efficiency. The spec should define when to use parallelism and when not to.

**Proposed solution:** Make parallelism opt-in, not default. The orchestrator should assess:
- Are the tasks truly independent (no shared files)?
- Is the project large enough that sequential execution is prohibitively slow?
- Does the project have sufficient test coverage to catch integration issues from parallel merges?

Default to sequential execution. Upgrade to parallel only when independence is verified.

### 8.2 No comparison with Composio's dual-layer architecture

The research describes Composio's Planner + Executor architecture with automatic conflict resolution and auto-rebase (Section 1.3). This is the closest existing system to what the spec describes, yet the spec does not reference it. Key lessons from Composio:
- Explicit reconciler for merge conflicts (missing from the spec).
- Auto-rebase for long-running branches (missing from the spec).
- Docker/K8s runtimes for isolation (the spec uses only worktrees).

**Proposed solution:** Conduct a focused comparison with Composio. Identify which of its mechanisms should be adopted vs. which are unnecessary given the spec's different constraints (Claude Code native vs. generic orchestration).

### 8.3 No comparison with Overstory's SQLite mail system

Overstory uses a SQLite-based mail system for agent coordination with tiered conflict resolution (Section 1.3). This is a simpler, more debuggable communication mechanism than the spec's undefined worker-to-orchestrator protocol. Worth evaluating as an alternative to Tasks API for inter-agent communication.

### 8.4 No consideration of the Repository Map pattern

Aider's Repository Map (tree-sitter AST parsing, PageRank dependency graphs) provides whole-codebase understanding without manual file selection (Section 1.3). This directly addresses the context handoff problem (Issue 1.4): instead of the orchestrator manually specifying relevant files, a repository map tool could automatically identify the files most relevant to a task.

**Proposed solution:** Consider implementing or adopting a repository map as a deterministic tool available to both the orchestrator (for task decomposition) and workers (for implementation context).

### 8.5 Spec-Driven Development (SDD) is not integrated

The research dedicates an entire section (3.2) to SDD and its relationship to TDD. GitHub released Spec Kit for this purpose. The spec references specs ("read spec -> implement") but does not define:
- What format specs take.
- Who writes them (the orchestrator? the user? a dedicated spec agent?).
- How they are validated.
- How they relate to acceptance criteria and tests.

**Proposed solution:** Define SDD as a first-class part of the workflow:
1. User provides high-level requirements.
2. Orchestrator produces a structured spec per task (acceptance criteria, API contracts, constraints).
3. Spec is validated (by user or by a spec-review agent).
4. Worker implements against the spec.
5. Verification checks implementation against spec (not just test pass/fail).

---

## 9. Summary of Critical Issues (Ranked by Impact)

| # | Issue | Impact | Effort to Fix |
|---|-------|--------|---------------|
| 1 | No merge strategy (1.1) | System breaks with any parallelism | Medium |
| 2 | Orchestrator context degradation (3.3) | Cascading failure in long runs | Medium |
| 3 | No crash recovery (1.2) | Loses all progress on interruption | Medium |
| 4 | Test oracle problem (2.1) | "Correct" code that is wrong | High (ongoing) |
| 5 | No context handoff spec (1.4) | Workers lack context to succeed | Low |
| 6 | Spec/plan can be wrong (2.5) | Wrong direction at scale | Low |
| 7 | Circular dependency detection (3.1) | Silent deadlock | Low |
| 8 | Phase 0 underspecified (5.1) | Bad foundation | Low |
| 9 | Verification at scale (7.2) | Infeasible for large projects | Medium |
| 10 | No intent confirmation (3.5) | Long autonomous wrong-direction runs | Low |

The first three issues are existential --- the system cannot function for its stated purpose without solutions for them. Issues 4-6 will cause subtle, hard-to-detect failures. Issues 7-10 will cause pain at scale.

---

## 10. What the Spec Gets Right

To be constructive: the spec makes several excellent decisions that are well-supported by the research:

1. **Hierarchical orchestration** is the empirically best pattern (Section 1.1).
2. **Fresh context per task** directly addresses context rot (Section 2.1).
3. **Deterministic verification in the agent loop** matches Spotify's approach (Section 4.3).
4. **"Never self-judge"** is the right principle given the research on blame-shifting and perception gaps.
5. **Git-based checkpointing** is the proven approach (Section 3.3).
6. **"What NOT to build" list** shows good discipline against over-engineering.
7. **Experiment log pattern** for self-improvement is scientifically sound (observe-hypothesize-predict-experiment-measure).
8. **Using Claude Code primitives** (subagents, worktrees, skills, hooks) rather than building custom infrastructure is the right call.

The foundation is solid. The gaps are in the details that turn a good architecture into a working system.
