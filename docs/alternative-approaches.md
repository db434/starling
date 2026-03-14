# Alternative Orchestrator Architectures: Research Findings

Research conducted 2026-03-13. Focused on approaches not yet considered alongside Gas Town, OpenHands, SWE-agent, Aider, Composio, ccswarm, and Overstory.

---

## 1. Emerging Orchestrators (2025-2026)

### 1.1 Claude Code Agent Teams (Official, Experimental)

Anthropic's own built-in multi-agent feature, enabled via `CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS` in settings.json. Requires Claude Code v2.1.32+.

- **Architecture**: One session acts as "team lead" that coordinates work, assigns tasks, and synthesizes results. Teammates work independently in their own context windows and communicate directly with each other via inter-agent messaging.
- **Key difference from subagents**: Subagents are quick focused workers that report back. Agent teams are for when teammates need to share findings, challenge each other, and coordinate autonomously.
- **Worktree support**: Claude Code v2.1.50 added first-class worktree management from CLI, Desktop, and custom agents.
- **Limitations**: No session resumption with in-process teammates, task status can lag, teammates cannot spawn their own teams, shutdown can be slow.
- **Relevance to us**: This is the native substrate we'd build on. Understanding its constraints shapes our orchestrator design. The team lead / teammate model is similar to our "thin orchestrator + worker agents" concept.
- Source: https://code.claude.com/docs/en/agent-teams

### 1.2 Oh My Claude Code (OMC)

Teams-first multi-agent orchestration plugin for Claude Code.

- **Scale**: 32 specialized agents, 40+ skills, automatic parallelization.
- **Execution modes**: Five distinct modes ranging from fully autonomous builds to budget-conscious optimization.
- **Philosophy**: Shift from manual coding to orchestrating a swarm. "Fleet commander" workflow enabling one developer to achieve team-level output.
- **Relevance to us**: OMC is opinionated and heavy (32 agents, 40 skills). Our "thin orchestrator" philosophy is deliberately the opposite. But their execution mode concept (different autonomy levels) is worth examining.
- Source: https://github.com/yeachan-heo/oh-my-claudecode

### 1.3 Ruflo

Agent orchestration platform for Claude with enterprise-grade architecture.

- **Features**: Distributed swarm intelligence, RAG integration, native Claude Code / Codex integration.
- **Architecture**: Transforms Claude Code into a multi-agent development platform for coordinating specialized agents on complex software engineering tasks.
- **Relevance to us**: Another "heavy" orchestrator. Useful as a feature comparison point, but antithetical to the thin orchestrator approach.
- Source: https://github.com/ruvnet/ruflo

### 1.4 Composio Agent Orchestrator (distinct from Composio the tool platform)

Agentic orchestrator for parallel coding agents.

- **Architecture**: Plans tasks, spawns agents, and autonomously handles CI fixes, merge conflicts, and code reviews. Each agent gets its own git worktree, branch, and PR.
- **Relevance to us**: Very close to our architecture. Worth studying their task planning and CI-fix loops.
- Source: https://github.com/ComposioHQ/agent-orchestrator

### 1.5 CCManager

Lightweight session manager for multiple AI coding assistants.

- **Scope**: Manages sessions across Claude Code, Gemini CLI, Codex CLI, Cursor Agent, Copilot CLI, Cline CLI, OpenCode, and Kimi CLI.
- **Key features**: Session data transfer (copies conversation history + context when creating worktrees), auto-approval of safe prompts, devcontainer integration for sandboxed environments, multi-repo management.
- **Architecture**: Self-contained CLI, no tmux dependency. Manages worktrees and sessions but does NOT do task planning or decomposition.
- **Relevance to us**: CCManager is the "thin" end of the spectrum -- pure session management without orchestration intelligence. We sit between CCManager (too thin) and OMC/Ruflo (too thick).
- Source: https://github.com/kbwo/ccmanager

### 1.6 Parallel Code

Runs Claude Code, Codex CLI, and Gemini CLI side-by-side in isolated worktrees.

- **Unique feature**: QR code to monitor all agent terminals from your phone over Wi-Fi/Tailscale.
- **Architecture**: Dedicated GUI, automatic worktree isolation, multi-agent orchestration. Dispatch tasks and walk away.
- **Relevance to us**: The monitoring UX (phone-based) is novel. The multi-model approach (Claude + Codex + Gemini per task) could be interesting for consensus-based verification.
- Source: https://github.com/johannesjo/parallel-code

### 1.7 Claude Octopus

Multi-model orchestrator with adversarial review.

- **Architecture**: Orchestrates Codex, Gemini, and Claude with distinct roles, adversarial review, and consensus gates.
- **Relevance to us**: The adversarial review pattern (one model reviews another's output) is a lightweight alternative to formal verification.
- Source: https://github.com/nyldn/claude-octopus

### 1.8 Metaswarm

Self-improving multi-agent orchestration framework.

- **Scale**: 18 specialized agents, 13 orchestration skills, 15 commands.
- **Key features**: TDD enforcement, quality gates, spec-driven development.
- **Self-improving**: The framework iterates on its own orchestration patterns.
- **Relevance to us**: TDD enforcement and quality gates are directly relevant. The "self-improving" aspect is interesting but risky.
- Source: https://github.com/dsifry/metaswarm

### 1.9 Mozzie

Desktop app that turns AI coding agents into a managed workforce.

- **Architecture**: Describe what needs building; Mozzie breaks it into work items, spins up isolated git worktrees, assigns agents, manages dependencies, and queues.
- **Relevance to us**: Similar decomposition approach. The dependency management between work items is a key feature we'd need.
- Source: https://www.producthunt.com/products/mozzie

### 1.10 Microsoft Agent Framework + Claude Agent SDK

Microsoft Agent Framework now integrates with Claude's Agent SDK.

- **Capabilities**: File editing, code execution, function calling, streaming responses, multi-turn conversations, MCP server integration.
- **Relevance to us**: If we need interop with Microsoft's ecosystem or want to leverage their orchestration primitives alongside Claude Code.
- Source: https://devblogs.microsoft.com/semantic-kernel/build-ai-agents-with-claude-agent-sdk-and-microsoft-agent-framework/

---

## 2. Event-Driven Architectures

### 2.1 Core Concept

Instead of a polling loop ("check for tasks, assign, wait, check again"), an event-driven orchestrator reacts to events:

```
file_change_event --> analysis_agent --> task_creation_event --> orchestrator --> agent_spawn_event --> worker_agent --> completion_event --> merge_agent
```

Events flow through a message broker (Kafka, NATS, Redis Streams). Agents are producers and consumers.

### 2.2 Key Advantages Over Loop-Based

| Dimension | Loop-Based | Event-Driven |
|-----------|-----------|--------------|
| Connection complexity | O(n^2) point-to-point | O(n) via broker |
| Coupling | Tight -- orchestrator knows all agents | Loose -- agents know only event schemas |
| Scalability | Limited by orchestrator | Horizontally scalable |
| Agent replacement | Requires orchestrator changes | Swap in/out without affecting others |
| Failure handling | Orchestrator must detect and retry | Dead letter queues, replay from offset |
| Observability | Custom logging | Event stream is the audit log |

### 2.3 Four Design Patterns (Confluent)

1. **Orchestrator-Worker**: Central orchestrator publishes command events to topic partitions. Workers consume from assigned partitions via consumer groups. Results flow to a second topic. Most similar to our current approach but decoupled via events.

2. **Hierarchical Agent**: Multi-level orchestration where sub-orchestrators manage domain-specific agent groups. Events flow up and down the hierarchy. Good for large codebases with distinct subsystems.

3. **Blackboard**: Shared knowledge base (implemented as a streaming topic). Agents post findings and consume others' findings. No central coordinator -- agents self-organize around the blackboard state. Good for exploratory tasks where the solution path isn't known upfront.

4. **Market-Based**: Agents bid on tasks and negotiate. An aggregator compiles final results from agent responses over multiple rounds. Good for tasks where multiple approaches should compete (e.g., "generate 3 implementations, pick the best").

### 2.4 Relevance to Our Orchestrator

**Practical recommendation**: A pure event-driven architecture is overkill for a thin orchestrator managing 3-10 concurrent agents. The infrastructure overhead (message broker, schema registry, consumer group management) outweighs the benefits at our scale.

**Hybrid approach worth considering**: Use event-driven patterns for specific flows:
- File system watchers triggering re-analysis when source files change
- CI webhook events triggering fix-up agent spawning
- Agent completion events triggering downstream merge/review agents
- Git events (push, PR comment) triggering orchestrator actions

This gives us the reactivity benefits without the full infrastructure burden.

Sources:
- https://www.confluent.io/blog/event-driven-multi-agent-systems/
- https://www.hivemq.com/blog/benefits-of-event-driven-architecture-scale-agentic-ai-collaboration-part-2/
- https://docs.aws.amazon.com/prescriptive-guidance/latest/agentic-ai-serverless/event-driven-architecture.html

---

## 3. Contract-Based Approaches

### 3.1 Agent Behavioral Contracts (ABC)

A formal specification framework from recent research (arXiv 2602.22302). Defines a contract as C = (P, I, G, R):

- **Preconditions (P)**: Predicates over initial state that must hold before agent execution begins. (e.g., "the file exists," "tests pass before modification," "branch is clean")
- **Invariants (I)**: Predicates that must hold at every step. Split into:
  - *Hard invariants*: Non-negotiable safety properties (e.g., "never delete production database migrations")
  - *Soft invariants*: Permit transient violations if recovery occurs within bounded window (e.g., "tests may temporarily fail during refactoring but must pass before completion")
- **Governance Constraints (G)**: Predicates over actions (e.g., "never run `rm -rf /`," "spending limit per task," "prohibited tool invocations")
- **Recovery Mechanisms (R)**: Mapping from violated constraints to corrective action sequences

**Key innovations for non-deterministic agents**:
- **(p, delta, k)-satisfaction**: Probabilistic guarantees accounting for LLM stochasticity. p = confidence probability, delta = soft compliance deviation, k = recovery deadline in steps.
- **Behavioral drift modeling**: Models drift as Ornstein-Uhlenbeck process. Contracts with recovery rate gamma > alpha bound drift to D* = alpha/gamma.
- **Compositionality theorem**: Formal conditions under which individual agent contracts safely compose in multi-agent pipelines.
- **Runtime enforcement**: AgentAssert library evaluates contracts at each action step with sub-10ms overhead.

Source: https://arxiv.org/html/2602.22302v1

### 3.2 Spec-Driven Development: GitHub Spec Kit

Open source toolkit from GitHub for structured AI-assisted coding.

- **Workflow**: specify --> plan --> tasks --> implement, with clear checkpoints between phases.
- **Source of truth**: Constitution (non-negotiable principles) + Specifications (what to build) + Technical Plans (how to build it).
- **Agent support**: Works with Claude Code, Copilot, Cursor, Gemini CLI, Windsurf, and many others.
- **CLI**: `specify` command structures the workflow.
- **Relevance to us**: The specify --> plan --> tasks --> implement pipeline maps almost directly to our task decomposition flow. Their "constitution" concept could serve as our governance constraints.

Source: https://github.com/github/spec-kit

### 3.3 Kiro: Spec-Driven IDE (AWS)

AWS-backed IDE that enforces spec-driven development natively.

- **Spec files**: requirements.md (user stories + acceptance criteria in EARS notation), design.md (architecture, data models, interfaces), tasks.md (implementation checklist).
- **Acceptance criteria as contracts**: "Acceptance criteria stopped being guidance and became constraints that the system enforced, and tasks stopped being things to do and became contracts to fulfill."
- **Relevance to us**: Kiro treats specs as enforceable contracts rather than advisory documentation. We could adopt this pattern: each task has machine-checkable acceptance criteria that the orchestrator verifies before accepting the agent's output.

Source: https://kiro.dev/blog/kiro-and-the-future-of-software-development/

### 3.4 Practical Contract Design for Our Orchestrator

A contract-based approach for our thin orchestrator could look like:

```
TaskContract:
  preconditions:
    - branch is clean
    - all existing tests pass
    - required files exist
  postconditions:
    - all existing tests still pass
    - new tests cover the change
    - no untracked files outside task scope
    - lint passes
  invariants:
    - no modifications outside designated file scope
    - no secret/credential files modified
  governance:
    - max 3 retry attempts
    - max cost budget per task
    - no force pushes
  recovery:
    - on test failure: agent gets error output and retries
    - on scope violation: revert and re-prompt with stricter constraints
    - on budget exceeded: escalate to human
```

Sources:
- https://arxiv.org/html/2602.22302v1
- https://github.com/github/spec-kit
- https://kiro.dev/

---

## 4. Formal Verification for Agent Outputs

### 4.1 The "Vericoding" Thesis

Martin Kleppmann predicts AI will make formal verification mainstream. Key argument: writing proof scripts is one of the best LLM applications because hallucinations don't matter -- the proof checker rejects any invalid proof and forces retry. This is fundamentally different from generating code, where hallucinations can silently pass tests.

For simpler protocols, Claude Code can already infer most required auxiliary invariants within minutes.

Source: https://martin.kleppmann.com/2025/12/08/ai-formal-verification.html

### 4.2 Property-Based Testing with AI Agents

Agentic property-based testing (arXiv 2510.09907) uses a six-stage pipeline:

1. Code ingestion and AST construction
2. Static and documentation analysis (signatures, docstrings)
3. Property inference (synthesize candidate invariants)
4. Translation to executable Hypothesis tests
5. Reflection on test results and counterexample analysis
6. Structured bug reports with minimal counterexamples and patches

**Results**: Tested 100 popular Python packages. 56% of bug reports were valid bugs, 32% would be reported to maintainers.

Anthropic's own red team published research on property-based testing with Claude for finding edge cases in generated code.

Sources:
- https://arxiv.org/html/2510.09907v1
- https://red.anthropic.com/2026/property-based-testing/

### 4.3 ProofWright: Formal Verification of LLM-Generated Code

Agentic verification framework providing end-to-end guarantees of memory safety, thread safety, and semantic correctness for LLM-generated CUDA kernels. Integrates automated formal verification with LLM-based code generation in a tight loop.

Source: https://arxiv.org/pdf/2511.12294

### 4.4 Lean4 + LLM Proof Assistants

Major developments in 2025-2026:

- **APOLLO**: 84.9% accuracy among sub-8B-parameter models for Lean theorem proving, cutting sample complexity from 25,600 to a few hundred.
- **Harmonic's Aristotle**: Gold-medal level IMO performance with Lean-verified solutions. Found a verified solution to a 30-year-old Erdos problem variant in ~6 hours of autonomous search.
- **LeanDojo**: Open-source ecosystem for AI-driven theorem proving in Lean.

Source: https://leandojo.org/

### 4.5 Relevance to Our Orchestrator

**Immediately practical**:
- Property-based testing: Have agents generate Hypothesis tests alongside implementation. Use property failures as a richer signal than just "tests pass/fail."
- Contract-style postconditions: Type checking, lint, test suite as formal-ish verification.

**Medium-term opportunity**:
- Generate lightweight formal specs (e.g., type-state patterns, algebraic data type invariants) alongside code, verify with existing tools.
- Use adversarial review agents (a la Claude Octopus) as a practical substitute for formal verification.

**Long-term watch**:
- As Lean4 + LLM integration matures, agents could generate formally verified critical code paths. Not practical for general orchestration today.

---

## 5. Human-in-the-Loop Optimization

### 5.1 When Human Input Is Highest-ROI

Martin Fowler's analysis identifies three escalation triggers:

| Trigger | Examples | Action |
|---------|----------|--------|
| **Irreversibility** | External API calls, customer-facing changes, destructive writes, database migrations | Require approval before execution |
| **Risk / stakes** | Regulated domains, safety-critical code, auth/security changes | Human review before merge |
| **Novelty** | New domain, unfamiliar codebase, new architectural pattern | Human provides context and direction |

### 5.2 Optimal Escalation Rate

Target **10-15% escalation rate** for sustainable human review operations. Below 10% suggests the system is suppressing important escalations. Above 15% suggests the system is not autonomous enough.

### 5.3 Signs of Over-Intervention

Your loop is too deep when:
- You're approving tool calls you don't understand
- You're editing text you'd have written the same way
- You're reviewing code that already passes tests you trust
- The human's marginal intervention no longer changes outcomes, only latency

### 5.4 Confidence-Based Escalation

When the agent can't confidently classify a message or its confidence score falls below a pre-defined threshold, the workflow should pause and escalate to a human rather than guessing. This applies to:
- Ambiguous requirements
- Multiple valid implementation approaches
- Conflicting test expectations
- Architectural decisions with long-term implications

### 5.5 Iterative Refinement Loop

The recommended pattern: Human Agent reviews changes and provides further instructions if they don't meet expectations, prompting the AI Coding Agent to regenerate. This iterative process continues until code passes validation or reaches maximum attempts.

### 5.6 Design for Our Orchestrator

```
Escalation tiers:
  Tier 0 (no human): Tests pass, lint clean, within scope, confidence high
  Tier 1 (async notification): Task completed, summary available for review
  Tier 2 (blocking review): Architectural changes, new dependencies, security-adjacent code
  Tier 3 (active collaboration): Ambiguous requirements, novel domain, repeated failures
```

**Key insight**: The orchestrator should track escalation frequency per task type and auto-adjust thresholds. If a task type consistently passes Tier 0 without issues, keep it there. If a task type consistently needs Tier 2 review, don't try to automate it away.

Sources:
- https://martinfowler.com/articles/exploring-gen-ai/humans-and-agents.html
- https://galileo.ai/blog/human-in-the-loop-agent-oversight
- https://zapier.com/blog/human-in-the-loop/

---

## 6. Cost Optimization Techniques

### 6.1 Prompt Caching

Anthropic's prompt caching lets the provider remember the start of your prompt, paying a discounted "read" rate for cached tokens instead of full processing cost.

**Two strategies**:
1. **Prompt caching**: Cache the system prompt, tool definitions, and static context (CLAUDE.md, repo structure). Only the task-specific delta is "new" tokens.
2. **Request-response caching**: Store full request-response pairs and reuse for identical or near-identical queries.

**Impact**: 60% cost reduction reported for prompt caching alone (Thomson Reuters Labs).

### 6.2 Prompt Compression

**LLMLingua** (Microsoft Research): Automatically removes redundant tokens while preserving meaning. Up to 20x compression with only 1.5% performance loss. Particularly effective for RAG contexts.

**Practical techniques**:
- Strip comments and docstrings from code context (agent can infer them)
- Use tree-sitter to extract only relevant AST nodes instead of full files
- Summarize large files into signatures + key logic before including in context

### 6.3 Context Windowing

The cost problem in agentic architectures: A ReAct-style agent re-sends the full accumulated context with every reasoning step. If retrieved context is 3,000 tokens per step and the agent takes 5 steps, that's ~15,000 context tokens for one invocation.

**Mitigation**: Sliding window over conversation history. Keep recent turns + a compressed summary of older turns. Drop tool call/response pairs after their results are incorporated.

### 6.4 Model Routing

Route tasks to appropriate model tiers:
- **Simple tasks** (file renaming, import fixing, boilerplate): Use smaller/cheaper models (Haiku, GPT-4o-mini)
- **Complex tasks** (architecture, debugging, multi-file refactoring): Use full Sonnet/Opus
- **Verification tasks** (code review, test analysis): Can often use mid-tier models

**Impact**: 60-80% cost reduction reported when combining model routing with other techniques.

### 6.5 RAG for Task Context

Instead of dumping entire files into context, use retrieval to find relevant code:

- **Chunking strategy**: Index individual methods with class definitions and imports attached. Flexible chunk sizes that respect semantic boundaries.
- **Two-stage retrieval**: Vector store retrieval followed by LLM-based relevance ranking.
- **Dependency graph traversal**: Given a task, trace the dependency graph to find only the code that's actually relevant.

### 6.6 Fresh Context Per Task (Our Current Approach) -- Why It Works

Each agent starts with a clean context containing only what it needs for its specific task. This avoids the accumulated context problem entirely. The orchestrator pays the cost of task decomposition once, then each worker agent operates efficiently within a small, focused context.

**Additional optimization on top of fresh context**:
- Pre-compute and cache a "repo map" (file tree + key signatures) that's included in every agent context
- Use git diff to narrow the relevant file set for each task
- Include only the specific test files relevant to the task, not the full test suite

### 6.7 Cost Summary by Technique

| Technique | Typical Savings | Complexity | Applicable to Us |
|-----------|----------------|------------|-------------------|
| Prompt caching | 40-60% | Low | Yes, for system prompt + tools |
| Fresh context per task | 50-70% vs. accumulated | Low | Already using |
| Model routing | 30-50% | Medium | Yes, for simple subtasks |
| Prompt compression | 20-40% | Medium | Yes, for code context |
| RAG for context | 30-50% | High | Maybe, for large repos |
| Response caching | 10-30% | Low | Limited applicability |

Sources:
- https://redis.io/blog/llm-token-optimization-speed-up-apps/
- https://medium.com/@ravityuval/how-i-reduced-llm-token-costs-by-90-using-prompt-rag-and-ai-agent-optimization-f64bd1b56d9f
- https://fast.io/resources/ai-agent-token-cost-optimization/
- https://www.burnwise.io/blog/token-optimization-guide

---

## 7. Architectural Recommendations

Based on this research, the following approaches are worth further investigation for our thin orchestrator:

### High Priority

1. **Contract-based task validation** (Section 3.4): Define machine-checkable pre/postconditions for every task. This is cheap to implement and immediately increases reliability. Borrow from Kiro's EARS notation and GitHub Spec Kit's specify --> plan --> tasks --> implement flow.

2. **Prompt caching + fresh context** (Section 6.1 + 6.6): We already use fresh context per task. Adding Anthropic's prompt caching for the static parts (system prompt, tool definitions, repo map) is a low-effort, high-impact cost optimization.

3. **Confidence-based escalation** (Section 5.4): Instead of binary "succeed or fail," have agents report confidence levels. The orchestrator escalates low-confidence results to human review, high-confidence results proceed automatically. Target 10-15% escalation rate.

### Medium Priority

4. **Hybrid event-driven triggers** (Section 2.4): Use file watchers and CI webhooks to trigger orchestrator actions reactively, while keeping the core orchestration loop-based. Best of both worlds without the infrastructure overhead.

5. **Property-based testing integration** (Section 4.2): Have agents generate Hypothesis/property-based tests alongside implementation. Property failures provide richer signal than unit test pass/fail.

6. **Adversarial review pattern** (from Claude Octopus, Section 1.7): One agent implements, another reviews critically. Lightweight alternative to formal verification that works today.

### Lower Priority / Watch List

7. **Model routing for subtasks** (Section 6.4): Route simple tasks to cheaper models. Requires careful calibration to avoid quality degradation.

8. **Formal verification via Lean4** (Section 4.4): Promising but not practical for general orchestration today. Watch for maturation of LLM + Lean4 tooling.

9. **Market-based agent patterns** (Section 2.3): Multiple agents bid on / compete for tasks. Interesting for "best of N" approaches but expensive.

10. **Self-improving orchestration** (from Metaswarm, Section 1.8): Orchestrator learns from past task outcomes to improve decomposition and assignment. High risk, high reward.
