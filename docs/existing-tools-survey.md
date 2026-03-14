# Existing Tools Survey: Agent Orchestration Ecosystem for Claude Code

**Date:** 2026-03-13
**Purpose:** Catalog existing tools, skills, plugins, MCP servers, and frameworks relevant to building an agent orchestrator, to avoid reinventing existing functionality.

---

## Table of Contents

1. [Locally Installed Skills (User's System)](#1-locally-installed-skills)
2. [Official Claude Code Features](#2-official-claude-code-features)
3. [Official Plugin Marketplace](#3-official-plugin-marketplace)
4. [External Orchestration Frameworks](#4-external-orchestration-frameworks)
5. [MCP Servers Relevant to Orchestration](#5-mcp-servers-relevant-to-orchestration)
6. [Skill Registries and Marketplaces](#6-skill-registries-and-marketplaces)
7. [Summary Matrix](#7-summary-matrix)

---

## 1. Locally Installed Skills

### 1.1 create-beads-orchestration

**What it does:** Bootstraps a complete multi-agent orchestration workflow with git-native task tracking (Beads CLI). Creates an orchestrator/supervisor hierarchy where the orchestrator investigates and delegates, and supervisors execute in isolated git worktrees (`.worktrees/bd-{BEAD_ID}/`). Includes agent templates (scout, detective, architect, scribe, code-reviewer), hooks for workflow enforcement, a knowledge/memory system (`knowledge.jsonl`), epic workflows for cross-domain features, and design doc coordination.

**How mature:** Production-quality. Well-documented with comprehensive workflow coverage. Supports Kanban UI integration. Published as `beads-orchestration` on npm.

**Relevance:** **HIGHLY RELEVANT -- this is the closest existing tool to what we want to build.** It provides task tracking (beads), agent delegation (Task tool), worktree isolation, memory across sessions, and hook-based enforcement. Any orchestrator we build should either extend this or learn from its patterns.

**Key components to reuse or adapt:**
- Beads CLI for task lifecycle (`bd create`, `bd list`, `bd ready`, `bd close`)
- Worktree-per-task isolation pattern
- Dispatch auto-logging via PostToolUse hooks
- Knowledge/memory system (JSONL with recall)
- Epic workflow for cross-domain coordination
- Agent templates (scout, detective, architect, scribe)

**Source:** [github.com/AvivK5498/Claude-Code-Beads-Orchestration](https://github.com/AvivK5498/Claude-Code-Beads-Orchestration)

**Location on disk:** `/home/daniel/.agents/skills/create-beads-orchestration/`

---

### 1.2 ralph-loop

**What it does:** Implements the "Ralph Wiggum technique" -- a persistent iterative loop where Claude Code works on a task, tries to exit, gets blocked by a Stop hook, and re-reads its prompt to continue iterating. Useful for tasks with clear completion criteria (tests passing, linter clean, etc.). Supports `--max-iterations` safety limit and `--completion-promise` exit signal.

**How mature:** Stable plugin from the official marketplace. Well-documented with real-world usage examples (Y Combinator hackathon, $50k contract completed for $297).

**Relevance:** **RELEVANT as a building block.** An orchestrator could use Ralph-loop-style iteration for individual agent tasks that need to self-correct until a verification passes. Not suitable as the orchestration layer itself, but useful as a strategy for persistent task execution.

**Source:** [ghuntley.com/ralph](https://ghuntley.com/ralph/) | [github.com/mikeyobrien/ralph-orchestrator](https://github.com/mikeyobrien/ralph-orchestrator)

**Location on disk:** `/home/daniel/.claude/plugins/marketplaces/claude-plugins-official/plugins/ralph-loop/`

---

### 1.3 feature-dev

**What it does:** Provides a structured 7-phase feature development workflow: Discovery, Codebase Exploration (parallel code-explorer agents), Clarifying Questions, Architecture Design (parallel code-architect agents with trade-off comparison), Implementation (with user approval gates), Quality Review (parallel code-reviewer agents with confidence scoring), and Summary.

**How mature:** Official Anthropic plugin (v1.0.0, by Sid Bidasaria at Anthropic). Production quality.

**Relevance:** **RELEVANT for workflow patterns.** Demonstrates how to structure multi-phase agent workflows with parallel subagent dispatch, user confirmation gates, and progressive refinement. The orchestrator could adopt this phased approach for complex feature work, or integrate feature-dev as a "mode" within the orchestrator.

**Source:** Official Claude Code plugin marketplace

**Location on disk:** `/home/daniel/.claude/plugins/marketplaces/claude-plugins-official/plugins/feature-dev/`

---

### 1.4 pr-review-toolkit

**What it does:** Bundle of 6 specialized review agents: comment-analyzer, pr-test-analyzer, silent-failure-hunter, type-design-analyzer, code-reviewer, and code-simplifier. Each agent focuses on a different quality dimension with confidence-based scoring and structured output.

**How mature:** Official Anthropic plugin (v1.0.0, by Daisy at Anthropic). Production quality.

**Relevance:** **USEFUL AS-IS for the review phase of orchestration.** The orchestrator should delegate PR reviews to these agents rather than reimplementing review logic. Could be invoked as part of the orchestrator's quality gate before merge.

**Source:** Official Claude Code plugin marketplace

**Location on disk:** `/home/daniel/.claude/plugins/marketplaces/claude-plugins-official/plugins/pr-review-toolkit/`

---

### 1.5 code-review

**What it does:** Automated PR code review using 4 parallel agents: 2 for CLAUDE.md compliance, 1 for bug detection, 1 for git blame/history context analysis. Uses confidence scoring (0-100) with threshold filtering (default 80). Posts review comments to GitHub PRs.

**How mature:** Official Anthropic plugin (v1.0.0, by Boris Cherny at Anthropic). Production quality.

**Relevance:** **USEFUL AS-IS.** The orchestrator's CI/review integration can delegate to this rather than building custom review logic.

**Source:** Official Claude Code plugin marketplace

**Location on disk:** `/home/daniel/.claude/plugins/marketplaces/claude-plugins-official/plugins/code-review/`

---

### 1.6 hookify

**What it does:** Simplifies creating Claude Code hooks from conversation patterns or explicit instructions. Uses markdown config files with YAML frontmatter to define pattern-matching rules. Supports bash, file, stop, prompt, and "all" event types with warn or block actions. No restart needed for new rules.

**How mature:** Official Anthropic plugin. Production quality. Uses Python stdlib only.

**Relevance:** **RELEVANT as infrastructure.** The orchestrator will need hooks for workflow enforcement (blocking bad actions, requiring tests, etc.). Hookify provides a declarative way to create and manage these hooks without hand-coding JSON. The orchestrator could use hookify to dynamically create/manage enforcement hooks.

**Source:** Official Claude Code plugin marketplace

**Location on disk:** `/home/daniel/.claude/plugins/marketplaces/claude-plugins-official/plugins/hookify/`

---

### 1.7 claude-code-setup

**What it does:** Analyzes a codebase and recommends tailored Claude Code automations (MCP servers, skills, hooks, subagents, slash commands). Read-only analysis skill. Includes reference catalogs of official plugins, MCP servers, subagent templates, hooks patterns, and skills.

**How mature:** Official Anthropic plugin (by Isabella He at Anthropic).

**Relevance:** **USEFUL for initial project setup within the orchestrator.** When bootstrapping orchestration for a new project, this skill's analysis could inform which agents and tools to configure.

**Source:** Official Claude Code plugin marketplace

**Location on disk:** `/home/daniel/.claude/plugins/cache/claude-plugins-official/claude-code-setup/1.0.0/`

---

### 1.8 claude-md-management

**What it does:** Two tools: `claude-md-improver` audits CLAUDE.md files against codebase state, and `/revise-claude-md` captures session learnings into CLAUDE.md.

**How mature:** Official Anthropic plugin (by Isabella He at Anthropic).

**Relevance:** **MARGINALLY RELEVANT.** Useful for maintaining orchestrator instructions in CLAUDE.md but not directly part of orchestration logic.

**Source:** Official Claude Code plugin marketplace

**Location on disk:** `/home/daniel/.claude/plugins/marketplaces/claude-plugins-official/plugins/claude-md-management/`

---

### 1.9 find-skills

**What it does:** Helps discover and install skills from the open agent skills ecosystem using `npx skills find/add`. Searches [skills.sh](https://skills.sh/) registry.

**How mature:** Functional. Provides discovery mechanism.

**Relevance:** **USEFUL for extensibility.** An orchestrator could use this to dynamically discover and install specialized skills for a project's tech stack.

**Location on disk:** `/home/daniel/.agents/skills/find-skills/`

---

### 1.10 claude-flow (installed globally)

**What it does:** "Enterprise AI agent orchestration for Claude Code" -- claims 60+ specialized agents, swarm topologies (mesh, hierarchical, adaptive), task orchestration (parallel, pipeline, adaptive), memory coordination, load balancing, fault tolerance, and performance monitoring. Part of the `agentic-flow` ecosystem.

**How mature:** **Alpha (v3.1.0-alpha.14).** Very ambitious scope but alpha status raises questions about stability. 80+ skills bundled. Massive feature surface area including AgentDB (vector search), ReasoningBank (adaptive learning), SPARC methodology, etc.

**Relevance:** **RELEVANT but likely over-engineered for our needs.** Provides patterns and ideas for swarm coordination, but the alpha status and massive scope suggest it may be fragile. Worth studying the architecture, but probably too heavy to depend on directly. Specific useful patterns: topology-based agent coordination, memory coordination across agents, load balancing strategy.

**Source:** [github.com/ruvnet/claude-flow](https://github.com/ruvnet/claude-flow)

**Location on disk:** `/home/daniel/.local/share/fnm/node-versions/v20.20.0/installation/lib/node_modules/claude-flow/`

---

## 2. Official Claude Code Features

### 2.1 Agent Teams (TeammateTool)

**What it does:** Built-in Claude Code feature (experimental, v2.1.32+) that coordinates multiple Claude Code instances. One session acts as team lead; teammates work independently with shared task lists, inter-agent messaging via inboxes, and dependency tracking. Uses `CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS` flag.

**How mature:** Experimental but official Anthropic feature. Available in current Claude Code versions. Previously hidden ("TeammateTool"), now documented.

**Relevance:** **CRITICAL -- this is the native orchestration primitive.** Any orchestrator we build should use Agent Teams as the foundation rather than reimplementing multi-agent coordination. Key limitation: teammates cannot spawn their own teams (no recursive delegation), and sub-agents spawned via Task cannot spawn further sub-agents.

**Source:** [code.claude.com/docs/en/agent-teams](https://code.claude.com/docs/en/agent-teams)

---

### 2.2 Task Tool (Subagents)

**What it does:** Built-in mechanism for delegating work to specialized subagents. Each subagent runs in a fresh conversation with isolated context. Custom subagents defined via `.claude/agents/*.md` with YAML frontmatter (name, description, model, tools). Built-in subagents include Explore and Plan.

**How mature:** Production-stable. Core Claude Code feature.

**Relevance:** **CRITICAL -- this is the delegation primitive.** The orchestrator uses Task() to dispatch work. Custom agent definitions in `.claude/agents/` control subagent behavior.

**Source:** [code.claude.com/docs/en/sub-agents](https://code.claude.com/docs/en/sub-agents)

---

### 2.3 Hooks System

**What it does:** Event-driven automation with hooks on PreToolUse, PostToolUse, SessionStart, Stop, and other lifecycle events. Supports sync (blocking) and async execution. Configured via `.claude/hooks.json` or settings.

**How mature:** Production-stable. Core Claude Code feature. Now supports async execution (non-blocking).

**Relevance:** **CRITICAL -- enforcement and automation layer.** Hooks are how the orchestrator enforces workflow discipline (blocking bad actions, requiring tests, capturing knowledge).

**Source:** [code.claude.com/docs/en/hooks](https://code.claude.com/docs/en/hooks)

---

### 2.4 Worktree Support (`--worktree` / `-w`)

**What it does:** Creates isolated git worktrees for Claude Code sessions, enabling parallel work on different branches without interference.

**How mature:** Production-stable. Built into Claude Code CLI.

**Relevance:** **CRITICAL -- isolation primitive.** Each orchestrated task should run in its own worktree. The orchestrator manages worktree lifecycle.

---

## 3. Official Plugin Marketplace

The Claude Code official plugin marketplace (via `/plugin install`) includes these relevant items beyond what's already installed:

| Plugin | Relevance to Orchestrator |
|--------|--------------------------|
| **commit-commands** | `/commit`, `/commit-push-pr` -- automate git workflows |
| **plugin-dev** | Building new plugins/skills for the orchestrator |
| **frontend-design** | Specialized agent for UI work |
| **security-guidance** | Security-aware automation |
| **LSP plugins** (typescript, pyright, gopls, etc.) | Language-specific intelligence for agents |

---

## 4. External Orchestration Frameworks

### 4.1 Gas Town (by Steve Yegge)

**What it does:** Multi-agent workspace manager with persistent identities. Uses a "Mayor" (coordinator) that manages "Rigs" (repos) and "Polecats" (worker agents). Git worktree-based, tmux-managed. Uses Beads for issue tracking. Real-time monitoring via `gt feed` dashboard.

**How mature:** Active development, well-documented. Created by a high-profile engineer (ex-Google, ex-Amazon, Chainguard CTO).

**Relevance:** **HIGHLY RELEVANT as a reference architecture.** Gas Town and beads-orchestration share the same Beads CLI for task tracking. Gas Town adds persistent agent identity, real-time monitoring, and a "Mayor" coordinator pattern. Better for solo developers running many parallel agents.

**Source:** [github.com/steveyegge/gastown](https://github.com/steveyegge/gastown)

---

### 4.2 Multiclaude (by Dan Lorenc)

**What it does:** Multi-agent orchestrator that spawns autonomous Claude Code instances, each with its own tmux window and git worktree. Follows "Brownian ratchet" philosophy -- always pushes forward. Supports "singleplayer" (auto-merge PRs) and "multiplayer" (human review) modes.

**How mature:** Active, simpler than Gas Town. Better for team usage with PR review.

**Relevance:** **RELEVANT as a reference.** Simpler orchestration model (supervisor assigns tasks, one task = one branch = one PR). Good for understanding minimal orchestration patterns.

**Source:** [github.com/dlorenc/multiclaude](https://github.com/dlorenc/multiclaude)

---

### 4.3 ComposioHQ Agent Orchestrator

**What it does:** Agent-agnostic orchestrator (Claude Code, Codex, Aider). Runtime-agnostic (tmux, Docker). Tracker-agnostic (GitHub, Linear). Manages up to 30 concurrent parallel agents. Handles CI failures, merge conflicts, and code review automatically. Web dashboard. Commands: `ao spawn`, `ao status`, `ao dashboard`.

**How mature:** Active, open-source, production use cases. Most flexible/mature of the external orchestrators.

**Relevance:** **HIGHLY RELEVANT -- strongest external competitor/reference.** Agent-agnostic design is compelling. Auto-handling of CI failures and review comments is a differentiator. If we build our own, we should match these capabilities. If we adapt, this could be a foundation.

**Source:** [github.com/ComposioHQ/agent-orchestrator](https://github.com/ComposioHQ/agent-orchestrator)

---

### 4.4 Claude Code Agent Farm (by Dicklesworthstone)

**What it does:** Runs 20-50 Claude Code agents in parallel for systematic codebase improvement. Lock-based coordination to prevent conflicts. Supports 34 technology stacks. Real-time tmux monitoring. Focused on batch operations (bug fixing sweeps, best-practices enforcement).

**How mature:** Active, documented. More of a batch processing tool than an interactive orchestrator.

**Relevance:** **PARTIALLY RELEVANT.** The lock-based coordination pattern is useful for preventing agent conflicts. The batch-sweep model could be a mode within our orchestrator. Not suitable as the primary orchestration approach for interactive development.

**Source:** [github.com/Dicklesworthstone/claude_code_agent_farm](https://github.com/Dicklesworthstone/claude_code_agent_farm)

---

### 4.5 Overstory (by Jaymin West)

**What it does:** Multi-agent orchestration with pluggable runtime adapters (Claude Code, Pi, Gemini CLI). SQLite-based inter-agent mail system. Coordinator + worker model. 8 protocol message types. Tool enforcement hooks that block file modifications for non-implementation agents. Tiered conflict resolution for merges.

**How mature:** Active development. TypeScript/Bun. Well-architected with clear abstractions.

**Relevance:** **RELEVANT for architecture patterns.** The pluggable runtime adapter pattern is excellent -- supports swapping between Claude Code, Pi, and Gemini. The SQLite mail system for agent coordination is a practical alternative to file-based messaging. The tool enforcement hooks are directly applicable.

**Source:** [github.com/jayminwest/overstory](https://github.com/jayminwest/overstory)

---

### 4.6 Ruflo (by RuvNet)

**What it does:** Agent orchestration platform for Claude. Claims enterprise-grade architecture, distributed swarm intelligence, RAG integration. From the same author as claude-flow.

**How mature:** Alpha/beta. Very ambitious marketing claims.

**Relevance:** **LOW -- likely over-scoped.** Same ecosystem as claude-flow (alpha). Worth monitoring but probably not stable enough to depend on.

**Source:** [github.com/ruvnet/ruflo](https://github.com/ruvnet/ruflo)

---

### 4.7 claude-code-mcp (by steipete)

**What it does:** Exposes Claude Code as an MCP server, enabling "agent in your agent" patterns. Runs Claude Code in one-shot mode with permissions bypassed (`--dangerously-skip-permissions`). Enables other LLMs/tools to delegate complex tasks to Claude Code.

**How mature:** Active, published on npm (`@steipete/claude-code-mcp`). 1,000+ GitHub stars.

**Relevance:** **RELEVANT if the orchestrator needs to be callable from external systems.** Useful for integration scenarios where another tool or pipeline needs to invoke Claude Code as a service. Not the orchestration layer itself, but a useful integration point.

**Source:** [github.com/steipete/claude-code-mcp](https://github.com/steipete/claude-code-mcp)

---

## 5. MCP Servers Relevant to Orchestration

| MCP Server | What It Does | Orchestration Relevance |
|------------|-------------|------------------------|
| **GitHub MCP** | Issue/PR management, Actions, releases | Task tracking, CI integration, PR workflow |
| **Linear MCP** | Issue tracking, sprint planning | External task management integration |
| **Memory MCP** | Persistent memory across sessions | Agent state persistence |
| **context7** | Live documentation for libraries | Agent knowledge enrichment |
| **Playwright MCP** | Browser automation | Frontend testing/verification |
| **Sentry MCP** | Error tracking | Bug triage and dispatch |
| **Docker MCP** | Container management | Isolated agent environments |
| **Slack MCP** | Team notifications | Status updates and alerts |

---

## 6. Skill Registries and Marketplaces

| Registry | URL | Scale | Notes |
|----------|-----|-------|-------|
| **Official Anthropic Skills** | [github.com/anthropics/skills](https://github.com/anthropics/skills) | Curated | Official, high quality |
| **skills.sh** | [skills.sh](https://skills.sh/) | Growing | `npx skills find/add` CLI |
| **SkillHub** | [skillhub.club](https://www.skillhub.club) | 7,000+ | AI-evaluated, multi-agent support |
| **Build with Claude** | [buildwithclaude.com](https://buildwithclaude.com/) | 53 plugins, 115 skills | Community marketplace |
| **MCP Market** | [mcpmarket.com](https://mcpmarket.com/) | Large | Skills + MCP servers |
| **awesome-claude-code** | [github.com/hesreallyhim/awesome-claude-code](https://github.com/hesreallyhim/awesome-claude-code) | Curated list | Skills, hooks, commands, orchestrators |
| **awesome-claude-code-toolkit** | [github.com/rohitg00/awesome-claude-code-toolkit](https://github.com/rohitg00/awesome-claude-code-toolkit) | 135 agents, 35 skills | Comprehensive toolkit |
| **VoltAgent subagents** | [github.com/VoltAgent/awesome-claude-code-subagents](https://github.com/VoltAgent/awesome-claude-code-subagents) | 100+ subagents | Specialized subagent collection |
| **ComposioHQ skills** | [github.com/ComposioHQ/awesome-claude-skills](https://github.com/ComposioHQ/awesome-claude-skills) | Curated | Community-maintained |

---

## 7. Summary Matrix

### What Already Exists (Do Not Reinvent)

| Capability | Existing Solution | Status |
|------------|------------------|--------|
| Task lifecycle tracking | **Beads CLI** (`bd`) | Installed, production |
| Subagent delegation | **Task tool** (built-in) | Production |
| Multi-agent coordination | **Agent Teams** (TeammateTool) | Experimental, built-in |
| Worktree isolation | **`--worktree` flag** + beads worktree pattern | Production |
| PR code review | **code-review** + **pr-review-toolkit** plugins | Installed, production |
| Feature development workflow | **feature-dev** plugin | Installed, production |
| Hook creation/management | **hookify** plugin | Installed, production |
| Iterative task execution | **ralph-loop** plugin | Installed, production |
| Session knowledge persistence | **beads memory system** (knowledge.jsonl) | Installed |
| Skill discovery | **find-skills** + skills.sh | Installed |
| Codebase analysis for setup | **claude-code-setup** | Installed |

### What Could Be Adapted

| Capability | Existing Tool | Adaptation Needed |
|------------|--------------|-------------------|
| Agent-agnostic orchestration | **ComposioHQ agent-orchestrator** | Evaluate as alternative foundation |
| Persistent agent identity | **Gas Town** | Extract identity/state patterns |
| Inter-agent communication | **Overstory** (SQLite mail) | Could replace file-based messaging |
| Runtime adapter pattern | **Overstory** | If multi-runtime support needed |
| Batch agent coordination | **Agent Farm** | Lock-based conflict prevention |
| Claude-as-MCP-server | **claude-code-mcp** | For external integration scenarios |
| Auto-merge workflow | **Multiclaude** | If singleplayer mode desired |

### What Needs To Be Built

| Capability | Why It Doesn't Exist Yet |
|------------|------------------------|
| Unified orchestrator combining all above | Individual tools exist but no single system ties them together with a coherent UX |
| Intelligent task decomposition | Existing tools require manual task breakdown; auto-decomposition from high-level goals is missing |
| Cross-session state management | Beads provides task state, but broader orchestrator state (which agents are running, their progress, coordination metadata) lacks a unified solution |
| Adaptive agent selection | No tool dynamically chooses which agents/skills to deploy based on task analysis |
| Cost/performance optimization | No tool tracks and optimizes API costs across agent runs |
| User-facing dashboard integration | Gas Town has `gt feed`, ComposioHQ has `ao dashboard`, but neither integrates with the beads ecosystem |

### Recommendations

1. **Start with beads-orchestration as the foundation.** It already provides task tracking, agent templates, hooks, worktree isolation, and memory. Extending it is more efficient than rebuilding.

2. **Use Agent Teams for multi-agent coordination** rather than building custom inter-process communication. It is the native Claude Code primitive and will be maintained by Anthropic.

3. **Keep existing plugins as-is** (code-review, pr-review-toolkit, feature-dev). The orchestrator should invoke them, not replace them.

4. **Study ComposioHQ agent-orchestrator** for its agent-agnostic design and CI/review automation. These patterns should be adopted.

5. **Study Overstory** for its runtime adapter pattern and SQLite-based agent messaging. These architectural patterns are cleaner than file-based approaches.

6. **Avoid depending on alpha-stage frameworks** (claude-flow, ruflo). Interesting ideas but too unstable for a foundation.

---

## Sources

- [Claude Code Agent Teams Documentation](https://code.claude.com/docs/en/agent-teams)
- [Claude Code Subagents Documentation](https://code.claude.com/docs/en/sub-agents)
- [Claude Code Skills Documentation](https://code.claude.com/docs/en/skills)
- [Claude Code MCP Documentation](https://code.claude.com/docs/en/mcp)
- [Beads Orchestration (GitHub)](https://github.com/AvivK5498/Claude-Code-Beads-Orchestration)
- [Gas Town (GitHub)](https://github.com/steveyegge/gastown)
- [Multiclaude (GitHub)](https://github.com/dlorenc/multiclaude)
- [ComposioHQ Agent Orchestrator (GitHub)](https://github.com/ComposioHQ/agent-orchestrator)
- [Claude Code Agent Farm (GitHub)](https://github.com/Dicklesworthstone/claude_code_agent_farm)
- [Overstory (GitHub)](https://github.com/jayminwest/overstory)
- [claude-code-mcp (GitHub)](https://github.com/steipete/claude-code-mcp)
- [Ruflo (GitHub)](https://github.com/ruvnet/ruflo)
- [claude-flow (GitHub)](https://github.com/ruvnet/claude-flow)
- [Ralph Loop Technique](https://ghuntley.com/ralph/)
- [skills.sh Registry](https://skills.sh/)
- [SkillHub Marketplace](https://www.skillhub.club)
- [awesome-claude-code (GitHub)](https://github.com/hesreallyhim/awesome-claude-code)
- [awesome-claude-code-toolkit (GitHub)](https://github.com/rohitg00/awesome-claude-code-toolkit)
- [VoltAgent Subagents (GitHub)](https://github.com/VoltAgent/awesome-claude-code-subagents)
- [Shipyard: Multi-agent orchestration for Claude Code](https://shipyard.build/blog/claude-code-multi-agent/)
- [Claude Agent SDK Tutorial](https://letsdatascience.com/blog/claude-agent-sdk-tutorial)
