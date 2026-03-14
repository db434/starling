# Agent Orchestrator Spec — Draft v0.1

## Vision

A thin orchestration layer on top of Claude Code for medium-to-large coding projects (10K–1M LOC). Built as Claude Code skills, hooks, agent definitions, CLAUDE.md rules, and a lightweight dashboard — not a framework.

## Priorities (ordered)

1. **Correctness** — agents never self-judge; deterministic verification gates (tests, lint, typecheck, build) plus LLM-as-judge for semantic review. Quality must not degrade over time.
2. **Autonomy** — proceed without human intervention for long periods. Only surface to the user when goals are unclear. Research best practices when implementation methods are unclear.
3. **Token efficiency** — fresh context per task, no wasted tokens on orchestration mechanics.
4. **Speed of progress** — fast feedback loops, parallel work where safe.
5. **Self-improvement** (nice-to-have) — experiment log pattern: observe → hypothesize → predict → experiment → measure → keep or revert.

## Architecture

### Hybrid orchestrator

The orchestrator is a Claude Code session (conversable) that delegates all state management and verification to deterministic tools.

```
┌─────────────────────────────────────────────────────┐
│  ORCHESTRATOR AGENT  (Claude Code session)           │
│  - User talks to this                                │
│  - Makes judgment calls (decomposition,              │
│    anomaly response, replanning)                     │
│  - Calls deterministic tools for everything else     │
└──────────────┬──────────────────────────────────────-┘
               │ calls
┌──────────────▼──────────────────────────────────────┐
│  DETERMINISTIC TOOLS  (hooks, scripts, skills)       │
│  - Task queue management (Tasks API)                 │
│  - Dependency resolution                             │
│  - Git operations (commit, branch, checkpoint)       │
│  - Verification (tests, lint, typecheck, build)      │
│  - Duration/token/commit monitoring                  │
│  - Anomaly threshold detection                       │
│  - Dashboard updates                                 │
└──────────────┬──────────────────────────────────────┘
               │ spawns
┌──────────────▼──────────────────────────────────────┐
│  WORKER SUBAGENTS  (in worktrees)                    │
│  - One task, one agent, fresh context                │
│  - Implement → verify → commit or rollback           │
│  - Report results back to orchestrator               │
└─────────────────────────────────────────────────────┘
```

### Core work loop (per task)

1. Pull next task from queue (deterministic — Tasks API)
2. Check dependencies satisfied (deterministic)
3. Spawn worker subagent in worktree with task context
4. Worker: read spec → implement → run verification
5. If verification passes → spawn review subagent (separate context, diff-only)
6. If review passes → commit, merge to main, mark task complete
7. If verification or review fails → rollback, feed errors back, retry (up to N times)
8. If retries exhausted → flag for orchestrator judgment
9. Update progress, dashboard, logs

### Hierarchical task tracking

- Claude Code Tasks API as primary coordination layer
- Hierarchy encoded by convention (parent task ID in metadata)
- Progress rolls up: parent completion = completed children / total children
- `ready` queries surface only unblocked leaf tasks

### Web dashboard

- Lightweight web app reading Tasks API JSON files
- Real-time updates via file watching + SSE/WebSocket
- Shows: task hierarchy with progress, active agents, recent commits, anomaly alerts
- Extract dashboard patterns from aviary (WebSocket streaming, React components)

### Anomaly detection

| Anomaly | Method |
|---------|--------|
| Task taking too long | Deterministic — duration vs threshold |
| Too many tokens consumed | Deterministic — token count vs budget |
| No git commits in N iterations | Deterministic — git log check |
| Same file edited repeatedly | Deterministic — git diff pattern |
| Reviewer finds too many issues | Deterministic — count review comments |
| Agent not solving the right problem | LLM judge — compare output against spec |
| Agent not following process | Hybrid — structural checks deterministic, spirit checks LLM |
| Reviewer not thorough | LLM judge — audit review quality |
| Token waste on non-agent work | Hybrid — pattern detection + LLM analysis |

### Verification pipeline

Per-task, deterministic, runs automatically:
1. Build/compile
2. Type check (if applicable)
3. Lint
4. Run tests (focused on changed areas + regression suite)
5. Static analysis (security, complexity)

If any step fails, agent gets the error output and retries. No human needed.

### Self-improvement (experiment log)

1. **Observe** — log anomalies, failures, token waste, duration
2. **Hypothesize** — propose change (new hook, modified prompt, different workflow)
3. **Predict** — document expected outcome
4. **Experiment** — apply change in isolation (branch, separate config)
5. **Measure** — compare results against prediction and baseline
6. **Keep or revert** — only permanent if improvement is measured

Structural changes (hooks, prompts, agent definitions) are proposed, tested in isolation, and kept only if metrics improve. Never modify the system while it's running.

### GitHub integration (future)

- Import issues as tasks
- Create PRs from completed work
- Post review comments on PRs
- Sync status between task tracker and GitHub issues
- Extract patterns from aviary's GitHub integration

## What to extract from aviary

- Dashboard UI patterns (React components, WebSocket streaming)
- State machine definitions (workflow stages, transitions)
- GitHub integration (issue sync, PR creation, review comments)
- Crash recovery patterns (stalled PID detection)
- Config-driven stage skipping

## What NOT to build

- Custom agent spawning infrastructure (use Claude Code subagents)
- Custom worktree management (use Claude Code worktrees)
- Custom task tracking database (use Tasks API)
- SDLC role hierarchy (analyst/PM/architect) — use operational roles
- Multi-agent swarm — use single orchestrator + surgical subagents

## Self-bootstrapping plan

- **Phase 0**: Manual bootstrap — task schema, core skill/hook structure, basic loop
- **Phase 1**: Use crude orchestrator to build dashboard and verification tools
- **Phase 2**: Add anomaly detection and self-improvement logging
- **Phase 3**: System proposes its own improvements, gated by external verification

## Open questions

- Naming? (Working name needed)
- How to handle projects without existing test infrastructure? Bootstrap tests first?
- What's the right task granularity heuristic? (Function-level? File-level? Feature-level?)
- How to manage the orchestrator's own context window over very long sessions?
- Should the dashboard be part of the project or a separate tool?
- How to handle merge conflicts when multiple workers touch overlapping areas?
- What metrics should the self-improvement system track?
