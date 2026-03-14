# Conductor: Decisions Log

**Purpose:** Every design decision made during spec development, the alternatives considered, and the rationale. This is the project's institutional memory.

**Format:** Each decision has an ID (D-N), date, context, alternatives considered, decision made, and rationale.

---

## D-1: Technology choice -- Claude Agent SDK vs CLI subprocess management

**Date:** 2026-03-13
**Context:** The orchestrator needs to spawn and manage worker agents. Two approaches exist: using the Claude Agent SDK (`@anthropic-ai/claude-agent-sdk`) as a library, or managing `claude` CLI processes directly (as aviary does with `spawnAgent()` in `process.ts`).

**Alternatives:**
1. **Claude Agent SDK (TypeScript):** Programmatic `query()` calls with native hooks (callbacks), structured output, session management. Newer, may have limitations.
2. **CLI subprocess management:** Spawn `claude -p` as detached processes, capture output via log files, manage PIDs directly. Proven by aviary. More operational complexity.
3. **CLI subprocess with thin SDK wrapper:** Use CLI for execution but wrap in a TypeScript library for convenience.

**Decision:** Claude Agent SDK as primary approach, with CLI subprocess management as a documented fallback.

**Rationale:**
- SDK provides native callback-based hooks, eliminating shell script overhead for quality gates.
- SDK supports programmatic session management (`resume`, `session_id`), which is critical for multi-step workflows.
- SDK's `AgentDefinition` allows dynamic worker definition without filesystem setup.
- SDK's `max_budget_usd` and `max_turns` provide native cost control.
- Aviary's CLI approach works but is operationally complex (PID files, exit code files, detached process management, log file tailing). The SDK abstracts this.
- **Fallback:** If the SDK proves insufficient (see Risk 1 in implementation plan), aviary's `process.ts` pattern is a proven alternative.

---

## D-2: Merge strategy -- serialized merge queue

**Date:** 2026-03-13
**Context:** When multiple workers complete concurrently, their branches may have diverged from main. A merge strategy is needed to prevent conflicts.

**Alternatives:**
1. **Pessimistic partitioning:** Workers only touch assigned directories. Orchestrator enforces file-path constraints. Simple but limits parallelism.
2. **Optimistic rebase:** Worker completes, rebases on latest main, re-runs verification. If rebase conflicts, re-queue. Composio uses this.
3. **Serialized merge queue:** Workers complete in parallel but merge sequentially through a lock. Each merge triggers re-verification. GitHub merge queues work this way.
4. **No strategy (as in v0.1):** Hope for the best. Fails immediately with any parallelism.

**Decision:** Serialized merge queue for v0. Upgrade path to optimistic rebase in Phase 2b if needed.

**Rationale:**
- Serialized merge queue is the simplest approach with a correctness guarantee. Only one merge proceeds at a time, so there are no conflicts by construction.
- Pessimistic partitioning is too limiting for real projects where features cross directory boundaries.
- Optimistic rebase is more efficient but introduces complexity around rebase failure handling, re-verification, and race conditions. Better to add this complexity only when the simpler approach proves insufficient.
- The spec review (Issue 1.1) identified this as the #1 architectural gap. The merge queue directly addresses it.
- Aviary's `resolveConflictsAndMerge()` provides a conflict resolution agent pattern that can be borrowed if automatic rebase fails.

---

## D-3: Inter-agent communication -- filesystem + task store vs event-driven vs SQLite mail

**Date:** 2026-03-13
**Context:** Workers need to report results back to the orchestrator. The v0.1 spec (Issue 1.3 from review) left this undefined.

**Alternatives:**
1. **SDK callbacks + task store:** Workers return results via SDK `query()` structured output. Orchestrator updates task store directly. No inter-agent messaging needed.
2. **Filesystem-based messaging:** Workers write structured JSON result files. Orchestrator watches for file changes. Aviary uses this pattern.
3. **SQLite mail system:** Workers insert messages into a SQLite table. Orchestrator polls. Overstory uses this approach.
4. **Event-driven (Kafka/NATS/Redis):** Workers publish events to a message broker. Orchestrator subscribes. Full event-driven architecture.
5. **Agent Teams mailbox:** Use Claude Code's experimental Agent Teams feature for inter-agent messaging.

**Decision:** SDK callbacks + task store (option 1).

**Rationale:**
- The SDK `query()` call is synchronous from the orchestrator's perspective -- the orchestrator awaits the result and then updates the task store. There is no need for asynchronous inter-agent messaging in the core loop.
- For parallel execution (Phase 2b), the orchestrator manages multiple concurrent `query()` calls and updates the task store as each completes. Still no messaging needed.
- SQLite mail (Overstory) adds a messaging abstraction layer that is unnecessary when the orchestrator is a single process managing all workers.
- Event-driven architecture (research Section 2) is overkill at our scale (3-10 concurrent agents). The infrastructure overhead outweighs the benefits.
- Agent Teams are experimental and not suitable for a stability-focused orchestrator.
- Aviary's filesystem approach works but is a workaround for CLI subprocess limitations. The SDK eliminates the need.

---

## D-4: Task store -- SQLite vs Claude Code Tasks API vs JSON files

**Date:** 2026-03-13
**Context:** The orchestrator needs persistent task state that survives crashes and orchestrator rotation.

**Alternatives:**
1. **SQLite database:** Single-file, zero-config, ACID transactions, SQL queries. Aviary uses this extensively.
2. **Claude Code Tasks API:** Built-in task tracking via `CLAUDE_CODE_TASK_LIST_ID`. Experimental, designed for Agent Teams.
3. **JSON files:** Tasks stored as JSON files in a directory. Simple, human-readable, no dependency.
4. **External database (PostgreSQL, Redis):** Enterprise-grade, distributed. Massive overkill.

**Decision:** SQLite database.

**Rationale:**
- SQLite provides ACID transactions, which are critical for the transactional claim pattern (borrowed from aviary's `auto-selector.ts`) that prevents race conditions in task assignment.
- SQL queries enable complex dependency resolution (recursive CTEs for cycle detection, eligibility queries with JOIN-based overlap checks) that would be prohibitively complex with JSON files.
- Aviary has battle-tested the SQLite approach for exactly this use case (agent state tracking, dependency management, metrics collection). We can extract proven patterns directly.
- The Tasks API is experimental, tied to Agent Teams, and provides less control than a custom schema.
- JSON files lack transactions, making crash recovery non-atomic.
- SQLite requires no server process and the entire database is a single file, making it trivially portable and inspectable.

---

## D-5: Naming -- "Conductor"

**Date:** 2026-03-13
**Context:** The v0.1 spec listed naming as an open question.

**Alternatives considered:** Conductor, Forge, Anvil, Loom, Relay, Dispatch, Planner, Weaver, Mason.

**Decision:** Conductor.

**Rationale:**
- Evokes orchestration without implying a heavyweight framework.
- Short, memorable, no collision with major open-source projects in this space.
- The metaphor is apt: a conductor coordinates musicians (agents) who each play their own part (task) from a shared score (spec).

---

## D-6: Default execution mode -- sequential, not parallel

**Date:** 2026-03-13
**Context:** The v0.1 spec implied parallel execution was desirable. The spec review (Issue 8.1) challenged this assumption.

**Alternatives:**
1. **Parallel by default:** Spawn multiple workers concurrently. Maximize throughput.
2. **Sequential by default:** One worker at a time. Simpler, more predictable.
3. **Adaptive:** Orchestrator decides based on project characteristics.

**Decision:** Sequential by default. Parallel is opt-in when task independence is verified.

**Rationale:**
- Research shows 41% of solo capability is lost under coordination (CooperBench). Multi-agent coordination incurs 1.6-6.2x token overhead at equivalent performance.
- For projects < 50K LOC, sequential execution with fresh context per task is likely fast enough. The overhead of parallelism coordination exceeds the speedup from concurrent execution.
- Parallel execution introduces merge conflicts, resource contention, and harder debugging. These costs are only justified when sequential execution is demonstrably too slow.
- The serialized merge queue (D-2) means parallel workers still merge sequentially, limiting the throughput benefit of parallelism.
- Sequential execution is drastically simpler to implement, debug, and reason about. It belongs in the MVO.

---

## D-7: Review approach -- separate subagent, not self-review

**Date:** 2026-03-13
**Context:** Workers produce code that needs quality review. Options range from self-review (worker reviews its own output) to multi-model review.

**Alternatives:**
1. **No review:** Rely entirely on deterministic verification (tests, lint, typecheck).
2. **Self-review:** Worker reviews its own output in the same session.
3. **Separate subagent review:** Spawn a distinct subagent with read-only tools and fresh context.
4. **Multi-model review:** Use a different model (e.g., Opus reviewing Sonnet's output) for cross-checking.
5. **Adversarial review:** Two agents compete, one implements and one tries to break it (Claude Octopus pattern).

**Decision:** Separate subagent review (option 3) with a cheaper model (Sonnet) and read-only tools.

**Rationale:**
- Self-review is meaningless -- the worker already believes its output is correct. The research shows agents cannot reliably detect their own errors (perception gap).
- A separate subagent with fresh context and read-only tools provides genuine independence. It cannot "fix" issues by modifying files; it can only report them.
- Using a cheaper model (Sonnet) for review keeps costs reasonable. The review task (reading diff + spec + returning verdict) is less complex than implementation.
- Multi-model review is more robust but significantly more expensive and complex to manage. It's a Phase 3 experiment candidate.
- Adversarial review is interesting but doubles the cost per task with uncertain benefit. Also a Phase 3 experiment candidate.
- Aviary successfully uses this exact pattern (separate review agent with read-only tools, structured verdict JSON).

---

## D-8: Dashboard approach -- deferred, start with terminal

**Date:** 2026-03-13
**Context:** The v0.1 spec proposed extracting a web dashboard from aviary. The spec review (Issue 6.2) questioned whether this was necessary.

**Alternatives:**
1. **Extract aviary dashboard:** Copy React components, WebSocket streaming, kanban board.
2. **Build new web dashboard:** Lightweight HTML + polling, reads SQLite.
3. **Terminal-based display:** Rich terminal output with task tree, progress indicators.
4. **No dashboard:** Use `sqlite3` CLI to query the task store directly.

**Decision:** Start with terminal-based display + `sqlite3` queries (Phase 0). Build lightweight web dashboard in Phase 2c only if needed.

**Rationale:**
- The spec review correctly identified that extracting aviary's dashboard introduces more complexity than building a simple one from scratch. Aviary's dashboard is tightly coupled to its Next.js architecture, WebSocket server, and data model.
- The MVO should have zero UI dependencies. A terminal-based status display is sufficient for Phase 0-1.
- If a web dashboard is needed in Phase 2, it should be built fresh: a single HTML file with `fetch()` polling against a minimal HTTP API that reads SQLite. No React, no WebSockets, no build step.
- The task store is a SQLite file. Any SQLite client can inspect it directly. This is the simplest possible "dashboard."

---

## D-9: Orchestrator rotation frequency -- 20 tasks / 500K tokens

**Date:** 2026-03-13
**Context:** The spec review (Issue 3.3) identified orchestrator context degradation as an existential threat. The orchestrator must periodically refresh itself.

**Alternatives:**
1. **No rotation:** Trust the context window. Risk cascading failures.
2. **Aggressive rotation (every 5 tasks):** High overhead from frequent restarts.
3. **Moderate rotation (every 20 tasks / 500K tokens):** Balance between freshness and overhead.
4. **Adaptive rotation:** Rotate when a self-check detects divergence between the orchestrator's understanding and the task store.

**Decision:** Moderate rotation (20 tasks / 500K tokens) as the default, with adaptive rotation as a Phase 3 experiment.

**Rationale:**
- Research documents that models claiming 200K tokens typically become unreliable around 130K, with sudden performance drops. At 500K tokens, degradation is highly likely.
- 20 tasks is approximately the number where the orchestrator's accumulated context (task summaries, error reports, decisions) starts to crowd out its reasoning capacity.
- The orchestrator must be stateless for crash recovery anyway (D-4), so rotation is a natural extension of that requirement. If the orchestrator can recover from a crash, it can recover from a planned rotation.
- Aggressive rotation (5 tasks) wastes startup overhead (reading task store, building repo map, loading CLAUDE.md). 20 tasks amortizes this cost.
- Adaptive rotation is appealing but requires a reliable self-check mechanism, which is itself a hard problem. Start with the simple threshold and upgrade later.

---

## D-10: Contract-based task validation -- lightweight, not formal

**Date:** 2026-03-13
**Context:** The alternative approaches research (Section 3) identified Agent Behavioral Contracts (ABC) as a rigorous framework with probabilistic guarantees. Kiro and GitHub Spec Kit provide lighter-weight alternatives.

**Alternatives:**
1. **No contracts:** Rely on verification pipeline alone.
2. **Lightweight contracts:** Machine-checkable pre/postconditions defined per task. Deterministic enforcement via hooks and verification.
3. **Formal ABC contracts:** Full (p, delta, k)-satisfaction with behavioral drift modeling and probabilistic guarantees.
4. **SDD-style specs:** GitHub Spec Kit's specify-plan-tasks-implement pipeline with acceptance criteria as contracts.

**Decision:** Lightweight contracts (option 2), borrowing concepts from Kiro ("acceptance criteria as constraints the system enforces").

**Rationale:**
- Full ABC contracts are academically interesting but impractical for a thin orchestrator. The overhead of probabilistic satisfaction modeling exceeds the benefit for code generation tasks.
- Lightweight contracts (preconditions: branch clean + tests pass; postconditions: tests still pass + lint clean + in scope) are cheap to implement and immediately increase reliability.
- The `PreToolUse` hook provides real-time invariant enforcement (no edits outside scope) at negligible cost.
- SDD-style specs are incorporated via the acceptance_criteria field in the task context template. Every task has machine-checkable acceptance criteria.
- Kiro's insight -- "acceptance criteria stopped being guidance and became constraints that the system enforced" -- is the design principle. We enforce, not suggest.

---

## D-11: Aviary extraction approach -- copy-and-adapt, not dependency

**Date:** 2026-03-13
**Context:** The v0.1 spec proposed extracting patterns from aviary. The spec review (Issue 6.1) demanded specificity.

**Alternatives:**
1. **Import as dependency:** Use aviary as an npm package. Share code directly.
2. **Copy-and-adapt:** Copy specific files, modify for orchestrator's architecture.
3. **Pattern extraction only:** Study aviary's patterns, reimplement from scratch.
4. **Fork aviary:** Fork the entire repo and strip it down.

**Decision:** Copy-and-adapt specific files.

**Rationale:**
- Import as dependency creates a coupling that constrains both projects. Aviary has its own roadmap and architecture.
- Copy-and-adapt gives us battle-tested code (aviary's cycle detection, crash recovery, worktree management) without coupling. The modifications are well-defined (replace issue tables with task tables, replace CLI spawning with SDK calls).
- Pattern extraction only wastes effort reimplementing proven code (e.g., the recursive CTE for cycle detection is non-trivial).
- Forking aviary would bring massive amounts of irrelevant code (GitHub integration, analysis queue, sweep watcher, kanban UI, code review workflow, etc.).
- Specific files identified for extraction are documented in spec Section 11.2 with exact modification plans.

---

## D-12: Retry strategy -- escalating, not identical

**Date:** 2026-03-13
**Context:** The spec review (Issue 2.4) identified that retrying with identical context is unlikely to produce different results.

**Alternatives:**
1. **Identical retry:** Same prompt, same context. Relies on LLM stochasticity.
2. **Error-augmented retry:** Add the error message to the context. Worker knows what went wrong.
3. **Escalating retry:** Each retry changes the approach (error context -> simplified scope -> fresh worker with hints -> decompose).
4. **No retry:** One attempt, then escalate.

**Decision:** Escalating retry (option 3) with max 3 attempts.

**Rationale:**
- Identical retry relies on stochasticity, which is unreliable. The research shows agents get worse, not better, as context accumulates errors.
- Error-augmented retry (included in escalating retry as step 1) is the minimum useful approach. But if the first error-augmented retry also fails, the problem is likely deeper than a single error.
- Escalating retry addresses different failure modes at each level:
  - Retry 1 (error context): "You made a mistake, here's the specific error."
  - Retry 2 (simplified scope): "The full task was too hard, try just this part."
  - Retry 3 (fresh worker + approach hint): "Your approach was wrong, try a different one."
  - Retries exhausted: "This task needs to be broken down differently."
- No-retry wastes no tokens on retriable errors but gives up too easily on tasks that a second attempt would solve.
- Aviary uses a similar pattern (MAX_WORK_RETRIES = 3 with accumulated feedback from review comments).

---

## D-13: Model routing -- role-based, not task-complexity-based

**Date:** 2026-03-13
**Context:** The research and alternative approaches identified model routing as a cost optimization technique. The question is how to route.

**Alternatives:**
1. **Single model for everything:** Simplest. Most expensive.
2. **Task-complexity routing:** Simple tasks use Haiku, complex tasks use Opus. Requires reliable complexity estimation.
3. **Role-based routing:** Implementation uses Sonnet (default) or Opus (complex/decomposition). Review uses Sonnet. Simple subtasks use Haiku. Complexity estimation per role is easier than per task.
4. **Adaptive routing:** Start with cheaper model, upgrade if it fails. Most token-efficient but adds latency.

**Decision:** Role-based routing (option 3).

**Rationale:**
- Aviary already uses this approach: `workModel()` returns "opus" for large workflows and "sonnet" for small, while review always uses Sonnet.
- Role-based routing is simpler than task-complexity routing because the role is known at dispatch time (the orchestrator decides "this is an implementation task" or "this is a review task"), while task complexity requires analysis.
- Opus for decomposition is justified because decomposition quality has the highest leverage (bad decomposition cascades into many failed tasks). The cost of one Opus call for decomposition is amortized across many Sonnet worker calls.
- Haiku for simple subtasks (file renaming, import fixing, boilerplate) is a Phase 2 optimization. Not in the MVO.
- Adaptive routing (start cheap, upgrade on failure) is interesting but adds a retry before the "real" attempt begins, costing latency. A Phase 3 experiment candidate.

---

## D-14: Scope enforcement -- hook-based, not prompt-based

**Date:** 2026-03-13
**Context:** Workers must be prevented from modifying files outside their assigned scope. CLAUDE.md can request this; hooks can enforce it.

**Alternatives:**
1. **Prompt-only:** Include "do not modify files outside X" in the task prompt. Relies on LLM compliance.
2. **Hook-based:** `PreToolUse` hook intercepts `Edit`/`Write` calls and denies those targeting files outside `allowed_paths`.
3. **Filesystem permissions:** Use OS-level file permissions to make out-of-scope files read-only.
4. **Containerized execution:** Run each worker in a container with a restricted filesystem view.

**Decision:** Hook-based enforcement (option 2) for the MVO. Prompt instructions as defense-in-depth.

**Rationale:**
- Prompt-only enforcement is unreliable. The research documents convention drift and scope violations as common failure modes.
- Hook-based enforcement is deterministic: the hook fires on every `Edit`/`Write` call, checks the path against `allowed_paths`, and denies violations. The worker gets a clear error message and can adjust.
- Filesystem permissions would work but are operationally complex (changing permissions before/after each task, handling permission errors gracefully).
- Containerized execution is the most robust but adds massive infrastructure complexity (Docker, volume mounts, network configuration). Overkill for a thin orchestrator.
- Claude Code's `PreToolUse` hook fires for subagent tool calls too, so workers cannot bypass scope enforcement by spawning nested subagents (though subagents can't spawn other subagents anyway).
- The hook approach is a ~50 line shell script, making it the simplest reliable option.

---

## D-15: Task granularity heuristic -- file-level, not function-level or feature-level

**Date:** 2026-03-13
**Context:** The v0.1 spec listed task granularity as an open question.

**Alternatives:**
1. **Function-level:** Each task modifies a single function. Very granular, high overhead.
2. **File-level:** Each task modifies 1-5 files. Balanced.
3. **Feature-level:** Each task implements a full feature. Too large for a single worker context.
4. **Token-based:** Each task targets a specific token budget. Content-agnostic.

**Decision:** File-level granularity (1-5 files per task, reviewable in < 5 minutes).

**Rationale:**
- Function-level is too granular. The overhead of spawning a worker, creating a worktree, running verification, and merging exceeds the value for a single-function change.
- Feature-level is too coarse. Features often span 10+ files and require too much context for a single worker. The research warns that large commits receive less scrutiny and have more bugs.
- File-level (1-5 files) maps well to the "smallest reviewable unit" principle. A diff touching 1-5 files is human-reviewable and LLM-reviewable.
- Tasks that would modify > 10 files are flagged for decomposition.
- Token-based granularity is content-agnostic and may split logical changes across tasks. File-level respects code structure.
- This heuristic is a starting point, tracked by the self-improvement system and adjusted based on observed success rates.

---

## D-16: Conflict-resolution agent -- ephemeral with persistent knowledge, not long-lived

**Date:** 2026-03-14
**Context:** User suggested a long-lived conflict-resolution agent that gains codebase understanding over time. This would allow it to adapt incoming code consistently with surrounding code.

**Alternatives:**
1. **Long-lived agent:** Maintains full codebase context across merges. Better consistency, but risks context degradation and is a single point of failure.
2. **Ephemeral agent with persistent knowledge:** Fresh agent per merge reads from a persistent codebase conventions file. No context rot, but needs the conventions file to be kept current.

**Decision:** Ephemeral agent with persistent `conventions.md` file (option 2).

**Rationale:**
- A long-lived agent accumulates context over time but also accumulates errors. The research documents "sudden performance drops" in long sessions — exactly when you most need the merge agent to work correctly.
- The conventions file captures what a long-lived agent would "learn" but in a durable, reviewable, version-controlled format. It can be inspected and corrected by humans.
- After resolving a conflict, the agent may propose updates to the conventions file, creating a feedback loop without the context rot risk.
- If the conventions file proves insufficient, this decision can be revisited. Starting ephemeral is safer than starting long-lived.

---

## D-17: No "pre-existing issues" — main is always clean

**Date:** 2026-03-14
**Context:** The v0.2 spec allowed reviewers to log "pre-existing problems" as proposed issues rather than review failures. User pointed out that this creates an escape hatch agents will abuse — agents routinely claim their own regressions are "pre-existing."

**Decision:** Hard invariant: main has zero known issues at all times. There is no such thing as a pre-existing issue. All failures after a merge are regressions caused by that merge.

**Rationale:**
- If the process is followed correctly (code only merges when verification passes), pre-existing issues are logically impossible.
- Changing an interface can cause errors in untouched files, but those errors are caused by the interface change — they are regressions, not pre-existing problems.
- Agents demonstrably exploit any "pre-existing" classification to avoid fixing their own bugs. Removing the classification eliminates the exploit.
- Genuine tech debt spotted during review is logged as a separate future task, never used to excuse the current task.

---

## D-18: Max retry attempts raised from 3 to 5

**Date:** 2026-03-14
**Context:** Aviary experience showed that 3 attempts was insufficient — productive discussions between coders and reviewers often needed more iterations.

**Decision:** Default max_attempts = 5, configurable up to 10.

**Rationale:**
- Aviary data shows valuable back-and-forth between workers and reviewers that was cut short at 3 attempts.
- The escalation strategy (different approach per retry) ensures later attempts aren't identical to earlier ones.
- The retry strategy explicitly tracks what was tried to prevent repetition.
- Configurable upper bound allows project-specific tuning.

---

## D-19: Max hierarchy depth raised from 4 to 7

**Date:** 2026-03-14
**Context:** User wants to generate entire codebases (10K-1M LOC) from a single high-level spec. 4 levels of decomposition is insufficient for this scale.

**Decision:** Max depth = 7. Decomposition review gate triggers below depth 4.

**Rationale:**
- Generating 1M LOC from one spec requires many decomposition layers. 4 levels would force leaf tasks to be too large.
- The risk of deep hierarchies is accumulated misunderstanding at each decomposition layer. The decomposition review gate (triggered below depth 4) mitigates this by verifying each decomposition against its parent spec.
- 7 levels allows: project → epic → feature → component → task → subtask → micro-task.
- Each level must have independently verifiable acceptance criteria.

---

## D-20: Escalation rate target — front-loaded interaction, not percentage-based

**Date:** 2026-03-14
**Context:** v0.2 spec set a 10-15% escalation rate target. User argued this should be as low as possible, with human interaction front-loaded into spec/planning phases.

**Decision:** Target zero escalations during implementation. Each escalation is a planning or specification failure.

**Rationale:**
- A human interaction during implementation means the plan didn't anticipate something it should have.
- A human interaction during planning means the spec was ambiguous.
- This creates a feedback loop: each escalation triggers root cause analysis and self-improvement to prevent recurrence.
- The distinction between "I don't know what to do" (failure) and "I found something unexpected" (legitimate discovery) is preserved — discoveries are not failures.

---

## D-21: Statistical threshold — 1-sigma preliminary, 2-sigma confirmed

**Date:** 2026-03-14
**Context:** v0.2 spec required 2-sigma significance for self-improvement experiments. User noted this is difficult to achieve with non-deterministic agents and small samples.

**Decision:** Two-stage acceptance: adopt at 1-sigma (preliminary), confirm at 2-sigma with continued monitoring.

**Rationale:**
- Non-deterministic agents and relatively few samples make 2-sigma expensive to achieve upfront.
- 1-sigma is sufficient for provisional adoption — the change is promising and worth keeping while gathering more data.
- Continued monitoring on subsequent tasks accumulates data toward 2-sigma without blocking adoption.
- If subsequent data reverses the finding, the change is rolled back even after preliminary acceptance.

---

## D-22: Code health as continuous work, not scheduled vacations

**Date:** 2026-03-14
**Context:** Steve Yegge recommends periodic "implementation vacations" for code health. User asked whether this should be built into Conductor.

**Decision:** Continuous code health measurement with threshold-triggered cleanup tasks in the regular queue. No separate vacation mode.

**Rationale:**
- Scheduled vacations let problems accumulate until the scheduled date. Threshold-triggered cleanup addresses problems when they arise.
- Code health metrics (duplication, complexity, coverage, dead code) are cheap deterministic checks that can run as part of the verification pipeline.
- Cleanup tasks enter the same queue as feature tasks at configurable priority, so they compete for scheduling like everything else.
- The self-improvement system monitors health trends to detect systemic patterns (e.g., agents consistently not refactoring).
