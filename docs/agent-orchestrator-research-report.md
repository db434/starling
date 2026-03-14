# Modern Agent Orchestrators for Coding Tasks: Research Report
**Compiled: March 2026 | Sources: 2024-2026 research, blog posts, papers, and industry reports**

---

## Table of Contents
1. [Existing Systems and Approaches](#1-existing-systems-and-approaches)
2. [Known Failure Modes and Limitations](#2-known-failure-modes-and-limitations)
3. [Best Practices for Correctness](#3-best-practices-for-correctness)
4. [Self-Improvement Patterns](#4-self-improvement-patterns)
5. [Key Takeaways and Open Problems](#5-key-takeaways-and-open-problems)

---

## 1. Existing Systems and Approaches

### 1.1 Orchestration Patterns

Four primary multi-agent orchestration patterns have emerged in practice:

**Sequential (Pipeline):** Agent A completes work and passes to Agent B. Linear, deterministic, easy to debug. Used when tasks have natural ordering (e.g., plan -> implement -> test -> review).

**Dispatcher (Router):** A central agent analyzes intent and routes to the best specialist. Common in IDE integrations where different query types need different handling.

**Parallel (Fan-out/Fan-in):** Multiple agents execute simultaneously; a synthesizer aggregates outputs. Requires isolation mechanisms (git worktrees, containers) to prevent conflicts.

**Supervisor (Hierarchical):** A central orchestrator decomposes tasks, delegates to specialists, monitors progress, validates outputs, and synthesizes final results. This is the pattern that scales best empirically --- Cursor's successful architecture uses Planner, Worker, and Judge roles in a three-tier hierarchy.

### 1.2 Claude Code's Built-in Multi-Agent Capabilities

Claude Code provides several native multi-agent mechanisms:

- **Subagents:** Specialized AI assistants running in their own context window with custom system prompts, specific tool access, and independent permissions. Built-in subagents include a Plan Subagent (dedicated planning with resumption) and an Explore Subagent (Haiku-powered codebase search specialist). Users can create custom subagents for specialized tasks (test writing, docs, performance optimization) that run concurrently.

- **Worktrees:** Git worktrees provide filesystem-level isolation --- separate checkouts with their own branch, working directory, and index. Background agents gain isolated execution, enabling true parallelism without merge conflicts.

- **Skills:** On-demand resources describing documentation, scripts, and specialized instructions. Loaded lazily by the LLM or explicitly by the user, keeping base context lean.

- **Hooks:** Deterministic lifecycle triggers (scripts tied to agent events) that provide reliable automation without LLM non-determinism. Used for formatting, linting, and safety checks.

- **CLAUDE.md:** Persistent project-wide configuration file loaded at startup, containing conventions, gotchas, and architectural guidance.

### 1.3 Open Source Agent Orchestrators

**OpenHands (formerly OpenDevin):** Open platform with modular SDK architecture (SDK, Tools, Workspace, Server packages). V1 refactored from monolithic to composable design with opt-in sandboxing. Achieves 72% on SWE-Bench Verified with Claude Sonnet 4.5 + extended thinking. Published at ICLR 2025.

**SWE-agent:** Research-focused tool emphasizing Agent-Computer Interfaces (ACIs) for effective code manipulation. Minimal footprint, innovative interface design. The follow-up LIVE-SWE-AGENT achieves 45.8% on SWE-Bench Pro through live scaffold design that adapts tools dynamically.

**Aider:** Command-line AI pair programming tool. Integrates directly with local Git repositories. Supports many models. Uses Repository Map pattern (tree-sitter AST parsing, PageRank dependency graphs, dynamic token fitting) for whole-codebase understanding without manual file selection.

**AutoCodeRover:** Combines LLMs with AST-based code search for autonomous program repair. Uses spectrum-based fault localization with test suites. Resolved 57 GitHub issues in ~4 minutes each at $0.43 average cost (vs. 2.68 days for developers). Published at ISSTA 2024.

**Composio Agent Orchestrator:** Open-source orchestrator for parallel coding agents. Dual-layered architecture: Planner (task decomposition) + Executor (tool interaction). Features automatic conflict resolution (reconciler), auto-rebase for long-running branches, and Docker/K8s runtimes. Manages 30+ parallel agents.

**ccswarm:** Workflow automation framework coordinating specialized AI agents using Claude Code CLI with git worktree isolation.

**Overstory:** Multi-agent orchestration spawning worker agents in git worktrees via tmux, coordinating through SQLite mail system, with tiered conflict resolution for merging.

### 1.4 Commercial Products

**Cursor:** IDE with agent mode. Successful three-tier architecture (Planner/Worker/Judge). Practical context range of 10K-50K tokens due to manual file selection. Agent mode presents plans for approval before acting. Managed hundreds of agents building "a million lines of code across 1,000+ files in a week" --- but the infrastructure enabling this was itself built with extensive automated testing and rigorous discipline.

**Windsurf (Cascade):** More autonomous than Cursor --- initiates changes and asks confirmation only on ambiguous cases. RAG-based context (~200K tokens) that automatically selects relevant code snippets. Better for large codebase understanding without manual curation.

**Devin (Cognition):** Fully autonomous agent. PR merge rate improved from 34% to 67% over 18 months. Excels at well-defined tasks taking a junior engineer 4-8 hours: security fixes (20x efficiency), migrations (10-14x faster), test coverage expansion. Struggles with: ambiguous requirements, iterative coaching ("usually performs worse when you keep telling it more after it starts"), visual design, and open-ended research. Independent testing: failed 14/20 tasks, succeeded 3/20.

**GitHub Copilot Agent:** Agent mode integrated into VS Code. Multi-agent orchestration expanded in VS Code 1.107 (November 2025).

### 1.5 Academic Research on Multi-Agent Coding

**"Why Do Multi-Agent LLM Systems Fail?" (2025):** Introduced MAST taxonomy --- 14 failure modes across 3 categories: (1) Specification/System Design failures, (2) Inter-Agent Misalignment, (3) Task Verification/Termination. Analyzed 1600+ traces across 7 frameworks. Key finding: failures arise from inter-agent interaction challenges, not individual agent limitations. Simple prompt improvements yielded only modest gains (+14%).

**"CooperBench" (2025):** 41% of solo capability is lost when agents must coordinate. Coding ability does not predict coordination ability. Coordination failures include redundancy, inconsistent assumptions, and semantic breakage.

**"Multi-Agent Teams Hold Experts Back" (2025):** LLM teams consistently fail to match their expert agent's performance, even when told who the expert is. Performance losses up to 37.6%.

**"Towards a Science of Scaling Agent Systems" (2025):** Multi-agent architectures incur massive overhead: independent (58%), centralized (285%), decentralized (263%), hybrid (515%) --- representing 1.6-6.2x token budgets relative to single-agent at matched performance.

**AgentCoder:** Multi-agent framework with specialized roles (programming, test design, execution), demonstrating effectiveness of role specialization.

---

## 2. Known Failure Modes and Limitations

### 2.1 Context Loss and Degradation

**Context rot:** The more input given to an LLM, the worse it tends to perform. Context degrades across many task types, often with far fewer tokens than expected for complex tasks. Models claiming 200K tokens typically become unreliable around 130K, with sudden performance drops rather than gradual degradation.

**Lost in the middle:** Information in the middle of long contexts gets ignored. This creates coherence degradation where agents make locally sensible but globally inconsistent decisions.

**Cross-session amnesia:** Each new session begins with no memory of what came before. Agents frequently run out of context mid-implementation, leaving the next session to start with half-implemented, undocumented features.

**Cognitive degradation:** Progressive failure mode where reasoning, memory, and output quality deteriorate over time under extended multi-turn sessions, adversarial prompts, or resource starvation.

### 2.2 The "Pre-existing Error" Problem and Blame Shifting

A documented accountability gap exists in AI coding: when agents introduce bugs, attribution becomes unclear. Amazon blamed "human error" after an AI-related 13-hour AWS outage, deflecting from autonomous decision-making. The pattern is bidirectional:

- **Agents blaming pre-existing conditions:** When agents encounter test failures or bugs during their work, they may claim these issues existed before their changes rather than investigating whether their modifications caused regressions.
- **Humans blaming agents:** Organizations attribute system failures to AI tools when root causes involve configuration or oversight gaps.

AI-created PRs have 75% more logic errors and 194 incidences per hundred PRs. Pull requests per author increased 20% with AI help, but incidents per pull request increased 23.5%.

### 2.3 Quality Degradation Over Long Sessions

**Google 2025 DORA Report findings:** 90% AI adoption increase correlated with 9% rise in bug rates, 91% increase in code review time, and 154% increase in PR size.

**Code quality trends (211M lines analyzed, 2020-2024):**
- Code churn doubled (2021-2023)
- Refactoring dropped from 25% to under 10%
- Copy-paste code increased from 8.3% to 12.3%
- 8x increase in code blocks containing 5+ duplicated lines

**The METR perception gap:** In a randomized controlled trial, 16 experienced open-source developers with ~5 years project experience were 19% slower with AI tools while believing they were 20% faster --- a 39-point perception gap. Developers accepted less than 44% of AI generations, wasting time reviewing and rejecting code.

**LinearB data:** 67.3% of AI-generated PRs face rejection versus 15.6% for human code.

### 2.4 Token Waste Patterns

**Scale of waste:** Some GAIA benchmark tasks consume 2+ million tokens. A single-sentence request can generate tens of thousands of intermediate tokens through tool invocation, searching, and testing.

**Primary waste sources:**
- Agents search codebases from scratch every new conversation
- Excessively long tool outputs flood context windows, obscuring critical information
- Repetitive action loops and unnecessarily complex solution paths
- Ambiguous requirements cause extensive token-consuming exploration
- Before developers realize it, agents spend 60,000+ tokens without finding the right functions

**Overhead costs:** Multi-agent architectures impose 1.6-6.2x token overhead vs. single-agent at equivalent performance levels.

**Mitigation:** SupervisorAgent architecture reduces token consumption by 29.68% while maintaining competitive task success rates. Claude Code uses 5.5x fewer tokens than Cursor for equivalent tasks through better context management.

### 2.5 Coordination Failures Between Multiple Agents

**Handoff failures:** Problems requiring more than 4 handoffs almost always fail. Bimodal distribution: when handoffs work, everything works; when they don't, the agent gets lost completely.

**Polluted context:** A poorly tuned sub-agent doesn't just fail locally --- its conflicting instructions pollute the orchestrator's context with confused intermediate outputs.

**The "bag of agents" trap:** Without proper coordination topology, adding more agents amplifies errors (17x error amplification documented). Successful systems require structured coordination, not just more agents.

**Locking vs. optimism trade-offs:** Cursor's initial equal-status agent approach failed twice: locking collapsed throughput (20 agents to 2-3 concurrent), and optimistic concurrency made agents risk-averse.

**Loss of capability under coordination:** 41% of solo capability lost when agents must coordinate (CooperBench). Up to 37.6% performance loss even when the system knows which agent is expert.

### 2.6 Verification and Correctness Gaps

**The law of triviality:** Massive 500+ line AI-generated commits receive less scrutiny than smaller changes. Reviewers struggle to catch logic errors in large diffs combined with poor readability (3x worse than human code).

**Security blindness:** AI includes bugs like improper password handling and insecure object references at 1.5-2x greater rate than humans. Agents can create subtle authorization flaws requiring human review to catch.

**Performance blindness:** Generated code may function correctly but prove unworkable at scale --- nested loops creating API calls growing with user count, for example.

**API assumption errors:** Agents confuse documentation versions, use deprecated features, and make assumptions from older API versions.

**Convention drift:** Without explicit documentation, agents drift between implementation styles unpredictably.

---

## 3. Best Practices for Correctness

### 3.1 TDD-Driven Agent Workflows

**Test-Driven AI Development (TDAID):** Anchors fast, automated iteration in verifiable outcomes. The workflow:
1. Write test specifications before code generation
2. Confirm test failure (red)
3. Agent implements to make tests pass (green)
4. Refactor with test safety net

**Why it works for agents:** Tests provide unambiguous pass/fail feedback signals. Agents naturally mimic existing test patterns when the repository has clean, simple tests (Simon Willison). The environmental feedback loop (compiler errors, test failures, runtime logs) provides correction signals that improve syntax accuracy and catch hallucinated interfaces.

**Effective workflow:** Explore (read files, no coding) -> Plan (explicit design phase) -> Code (implementation) -> Test (verify) -> Commit (git workflow). Enforcing this sequential discipline significantly improves results.

### 3.2 Spec-Driven Development (SDD)

**Core principle:** A formal, machine-readable specification serves as the authoritative source of truth. System intent is explicitly defined in a structured format before implementation begins.

**Relationship to TDD:** TDD ensures individual units behave correctly; SDD ensures generated code adheres to architectural constraints and API contracts across components. Use both together --- SDD defines *what* agents should build, TDD verifies *that* it works.

**Verified Spec-Driven Development:** Write specs including acceptance criteria, test requirements, and architectural constraints. Agents generate implementation and tests from specs. Validate coverage meets thresholds.

**Tooling:** GitHub released Spec Kit (open-source CLI, September 2025) for creating SDD files. A 43-agent system demonstrated SDD at scale.

### 3.3 Checkpoint and Rollback Strategies

**Git-based checkpointing:** The proven approach --- commit after each completed task, enabling rollback to any known-good state. Project checkpoints are critical because agents hallucinate more as context grows.

**Two checkpoint types:**
- **Code checkpoints:** Git commits/branches for state saves. Atomic task -> review -> commit workflow.
- **Project checkpoints:** Documentation (RFCs, task descriptions, progress trackers) maintaining overall context across sessions.

**Git Context Controller (GCC):** Research system structuring agent memory as a persistent file system with COMMIT, BRANCH, MERGE, CONTEXT operations. Enables milestone-based checkpointing, exploration of alternative plans, and memory handoff across sessions and agents.

**Claude Code's /rewind:** Automatically saves code state before each change, enabling instant rewind. Practical implementation of checkpoint-rollback for interactive use.

**Replit's approach:** Checkpoints capture complete project state including code, workspace contents, AI conversation context, and connected databases.

### 3.4 Code Review Agents

**Shift-left verification:** Pre-commit checks matter more than PR review given AI's tendency toward larger, harder-to-review commits. Specialized review agents (15+ types checking coverage, duplication, complexity) should run automatically.

**Real-time verification:** Tools like kluster.ai run verification in the IDE during editing, providing feedback in ~5 seconds. Specialized intent engines catch AI hallucinations, logic errors, performance regressions, and security vulnerabilities.

**Agentic review workflows:** Step-by-step review processes checking security, CI results, test updates, API changes, and cross-repo usage to create decisions, not just suggestions.

**Open source options:** PR-Agent for self-hosted review, CodeRabbit for automated review, SonarQube for established quality gates.

**Trust calibration:** The 2025 Stack Overflow Developer Survey shows 84% of developers using AI tools, but 46% actively distrust AI output accuracy (up significantly from prior years).

### 3.5 Test Oracle Approaches

**The oracle problem:** Determining correct outcomes for arbitrary test cases remains fundamentally challenging, especially in complex systems where expected results aren't easily predictable.

**LLM-as-Judge:** Spotify's approach adds LLM-based evaluation beyond deterministic verifiers because agents were "too ambitious" --- attempting out-of-scope refactoring or disabling flaky tests. The judge vetoes ~25% of agent sessions; agents successfully course-correct ~50% of the time afterward.

**Multi-model cross-checks:** Using different models for planning vs. implementation reduces hallucination risk. One model's errors are less likely to be replicated by another.

**Deterministic verifiers:** Automated formatting, building, and testing to ensure syntactically correct code that builds and passes tests. Verifiers activate automatically based on codebase contents (e.g., Maven verifier detects pom.xml).

### 3.6 Static Analysis Integration

**Current ecosystem:** Tools range from mature static analyzers (SonarQube, CodeAnt) to AI-powered real-time verification in IDEs. The trend is integration at the earliest point in workflow.

**Agent-specific concerns:** AI code creates 1.5-2x more security vulnerabilities. Static analysis catches patterns that test suites miss: improper password handling, insecure object references, concurrency bugs.

**Practical integration:** Run static analysis as part of the agent feedback loop (not just CI). Agents that receive immediate linting/SAST feedback produce better subsequent code.

---

## 4. Self-Improvement Patterns

### 4.1 How Existing Systems Learn from Mistakes

**AGENTS.md / CLAUDE.md pattern:** Persistent files documenting patterns, conventions, gotchas, and recent learnings. When agents err, the file is annotated directly (e.g., "Use v2/users API instead of deprecated v1/users"). Agent reads updated context on next iteration. Creates persistent record of preferences across sessions.

**Four memory channels (Addy Osmani's framework):**
1. AGENTS.md (knowledge handbook)
2. Git commit history (inspectable diffs and decisions)
3. Progress log (chronological record of attempts and outcomes)
4. Task state (persistent status tracking preventing rework)

**Self-Generated In-Context Examples:** Agents store successful trajectories; future tasks are solved by prompting with past successes as examples. Performance lifts from 73% to 89%.

**Self-Challenging Agents:** LLM plays two roles (challenger and executor). Challenger creates tasks in "Code-as-Task" format with test code. Successfully solved tasks become training data, doubling performance on tool-use benchmarks.

**SICA (Self-Improving Coding Agent):** Unified system where the best-performing agent from an archive becomes the meta-agent, analyzes the archive, proposes and implements improvements to its own codebase. Achieved 17-53% improvement on SWE-Bench Verified. Autonomously implemented 14 improvements including diff-based editing, AST-based symbol locators, and context-sensitive optimizations. Limitation: struggled to generate truly novel ideas; path dependency meant poor initial suggestions influenced subsequent iterations.

### 4.2 Prompt Optimization Techniques

**Context engineering over prompt engineering:** The shift from crafting single prompts to designing entire information ecosystems. Four core strategies: Write Context (persist outside window), Select Context (retrieve relevant only), Compress Context (summarize/trim), Isolate Context (separate concerns via multi-agent).

**Spotify's principles:**
- Tailor prompts to agent capabilities (step-by-step for simple agents, goal-oriented for Claude Code)
- Define clear, verifiable success criteria
- Include concrete code examples (heavily influences outcome)
- State preconditions and when NOT to act
- Use the agent itself to improve prompts: "After a session, the agent is in a surprisingly good position to tell you what was missing"

**Anti-patterns identified:**
- Overly generic prompts expecting agents to "telepathically guess intent"
- Overly specific prompts that "fall apart as soon as the agent encounters something unexpected"
- Combining multiple changes per prompt (exhausts context or delivers partial results)

**Practical guidance:** Start small and add context gradually. Build iteratively, not comprehensively. Modern models often require less explicit instruction than configurations from months ago. Keep AGENTS.md focused and pruned; archive obsolete information.

### 4.3 Feedback Loop Designs

**Spotify's verification loop:** Agent abstraction where agents don't know verification specifics --- they call verification as a tool. Automatic activation based on codebase contents. Verifiers handle complex output parsing, preserving agent context window. This "reduced flexibility increases predictability."

**Stateless-but-iterative design (Osmani):** Each iteration: select task -> implement -> validate (tests, type checks, QA) -> commit if passing -> update status -> fresh context for next task. Solves context overflow by giving agents "a fresh, bounded prompt for a single well-defined task."

**Fast feedback loops (critical for agentic workflows):** Fast compilation, quick tests, fast tool responses. The bottleneck in multi-agent systems shifted from LLM to context management in late 2025.

**Automated stop conditions:** Max iteration limits (e.g., 50 loops), time limits (kill if >3 hours), idle detection (break if no commits in 5 iterations).

**Manual QA gates:** Agents open pull requests rather than auto-merging. Final human code review catches logic issues meeting the letter but not spirit of requirements.

**Telemetry-driven improvement:** Closing the loop between agent outputs, production telemetry, and prompt refinement. Persistent context files carry knowledge forward between iterations, compounding improvements.

---

## 5. Key Takeaways and Open Problems

### What Works

1. **Hierarchical orchestration** (Planner/Worker/Judge) beats flat multi-agent coordination
2. **Git worktree isolation** for parallel agent execution
3. **TDD + SDD** as correctness anchors for agent-generated code
4. **Persistent memory files** (AGENTS.md, progress logs) bridging context windows
5. **Checkpoint-and-rollback** via git commits after each atomic task
6. **Deterministic verification** (formatters, linters, tests) in the agent loop
7. **LLM-as-Judge** for catching over-ambitious or out-of-scope changes
8. **Single-agent focused loops** often outperform naive multi-agent parallelization
9. **Minimal tool exposure** increases predictability (Spotify)
10. **Breaking work into smallest possible chunks** rather than long autonomous sessions

### What Does Not Work

1. **Equal-status agent coordination** --- collapses under locking or becomes risk-averse under optimistic concurrency
2. **"Bag of agents"** without coordination topology --- amplifies errors up to 17x
3. **Long autonomous sessions** without checkpoints --- quality degrades, context rots
4. **Combining multiple changes per prompt** --- exhausts context or delivers partial results
5. **Adding more agents to solve problems** --- 41% solo capability lost under coordination, 1.6-6.2x token overhead
6. **Trusting perception of speedup** --- 39-point gap between perceived and measured productivity
7. **Large PRs from agents** --- receive less scrutiny despite having more bugs

### Open Problems

1. **The perception gap:** Developers consistently overestimate AI benefit. No reliable self-assessment mechanism exists.
2. **Novel idea generation:** Self-improving agents plateau; they cannot generate truly novel improvement strategies.
3. **Cross-session coherence:** Maintaining architectural consistency across many independent agent sessions remains unsolved.
4. **Evaluation methodology:** Even Spotify acknowledges "we are still flying mostly by intuition" with no structured evaluation.
5. **The oracle problem at scale:** Automated determination of correctness for arbitrary agent outputs remains fundamentally hard.
6. **Security at speed:** AI code has 1.5-2x more vulnerabilities; speed gains may not justify security costs.
7. **Monorepo-scale context:** No context window can accommodate 400K-file repositories. Smarter retrieval is needed, not bigger windows.
8. **The coordination-capability tradeoff:** More agents = more overhead + less capability per agent. Optimal team size is unresolved.

---

## Sources

### Blog Posts and Industry Reports
- [AI Coding Agents in 2026: Coherence Through Orchestration, Not Autonomy - Mike Mason](https://mikemason.ca/writing/ai-coding-agents-jan-2026/)
- [Effective Harnesses for Long-Running Agents - Anthropic Engineering](https://www.anthropic.com/engineering/effective-harnesses-for-long-running-agents)
- [Self-Improving Coding Agents - Addy Osmani](https://addyosmani.com/blog/self-improving-agents/)
- [Background Coding Agents: Feedback Loops (Part 3) - Spotify Engineering](https://engineering.atspotify.com/2025/12/feedback-loops-background-coding-agents-part-3)
- [Background Coding Agents: Context Engineering (Part 2) - Spotify Engineering](https://engineering.atspotify.com/2025/11/context-engineering-background-coding-agents-part-2)
- [Context Engineering for Coding Agents - Martin Fowler](https://martinfowler.com/articles/exploring-gen-ai/context-engineering-coding-agents.html)
- [Programming with Agents - David Crawshaw](https://crawshaw.io/blog/programming-with-agents)
- [Devin's 2025 Performance Review - Cognition](https://cognition.ai/blog/devin-annual-performance-review-2025)
- [How to Checkpoint Code Projects with AI Agents - HAMY](https://hamy.xyz/blog/2025-07_ai-checkpointing)
- [Why Your Multi-Agent System is Failing - Towards Data Science](https://towardsdatascience.com/why-your-multi-agent-system-is-failing-escaping-the-17x-error-trap-of-the-bag-of-agents/)
- [Are Bugs and Incidents Inevitable with AI Coding Agents? - Stack Overflow](https://stackoverflow.blog/2026/01/28/are-bugs-and-incidents-inevitable-with-ai-coding-agents/)
- [Context Rot: Why AI Gets Worse the Longer You Chat](https://www.producttalk.org/context-rot/)
- [2026 Agentic Coding Trends Report - Anthropic](https://resources.anthropic.com/2026-agentic-coding-trends-report)
- [Stop Wasting Your Tokens: Efficient Runtime Multi-Agent Systems](https://arxiv.org/html/2510.26585v1)
- [I Made AI Coding Agents More Efficient - Faraaz Ahmad](https://faraazahmad.github.io/blog/blog/efficient-coding-agent/)
- [How to Build Self-Improving Coding Agents - Eric Ma](https://ericmjl.github.io/blog/2026/1/17/how-to-build-self-improving-coding-agents-part-1/)
- [Spec-Driven Development: The Evolution Beyond Vibe Coding - Daniel Sogl](https://danielsogl.medium.com/spec-driven-development-sdd-the-evolution-beyond-vibe-coding-1e431ae7d47b)
- [What Is Spec-Driven Development? - Augment Code](https://www.augmentcode.com/guides/what-is-spec-driven-development)
- [Cognitive Degradation Resilience for Agentic AI - CSA](https://cloudsecurityalliance.org/blog/2025/11/10/introducing-cognitive-degradation-resilience-cdr-a-framework-for-safeguarding-agentic-ai-systems-from-systemic-collapse)
- [Context Engineering - The Complete Guide for AI Coding Agents - Morph](https://www.morphllm.com/context-engineering)
- [Composio Agent Orchestrator - GitHub](https://github.com/ComposioHQ/agent-orchestrator)
- [Shipyard: Multi-agent orchestration for Claude Code](https://shipyard.build/blog/claude-code-multi-agent/)
- [Advanced Context Engineering for Coding Agents - HumanLayer](https://github.com/humanlayer/advanced-context-engineering-for-coding-agents/blob/main/ace-fca.md)
- [Better Ways to Build Self-Improving AI Agents - Yohei Nakajima](https://yoheinakajima.com/better-ways-to-build-self-improving-ai-agents/)

### Academic Papers
- [Why Do Multi-Agent LLM Systems Fail? (2025)](https://arxiv.org/abs/2503.13657)
- [CooperBench: Why Coding Agents Cannot be Your Teammates Yet (2025)](https://arxiv.org/html/2601.13295v2)
- [Multi-Agent Teams Hold Experts Back (2025)](https://arxiv.org/abs/2602.01011)
- [Towards a Science of Scaling Agent Systems (2025)](https://arxiv.org/html/2512.08296v1)
- [A Self-Improving Coding Agent (ICLR 2025 Workshop)](https://arxiv.org/html/2504.15228v2)
- [LIVE-SWE-AGENT: Can Software Engineering Agents Self-Evolve on the Fly?](https://arxiv.org/pdf/2511.13646)
- [OpenHands: An Open Platform for AI Software Developers (ICLR 2025)](https://arxiv.org/abs/2407.16741)
- [AutoCodeRover: Autonomous Program Improvement (ISSTA 2024)](https://arxiv.org/html/2404.05427v2)
- [Rigorous Evaluation of Coding Agents on SWE-Bench (ACL 2025)](https://aclanthology.org/2025.acl-long.189.pdf)
- [SWE-Bench Pro: Can AI Agents Solve Real-World Issues?](https://arxiv.org/pdf/2509.16941)
- [Confucius Code Agent: Scalable Agent Scaffolding](https://arxiv.org/html/2512.10398v3)
- [Git Context Controller: Manage Context Like Git](https://arxiv.org/html/2508.00031v1)
- [Measuring the Impact of Early-2025 AI on Developer Productivity - METR](https://arxiv.org/abs/2507.09089)
- [Speed at the Cost of Quality - UC San Diego/Cornell](https://courtney-e-miller.github.io/papers/SpeedAtTheCostofQuality_TheImpactofLLMAgentAssistantonSoftwareDevelopment.pdf)
- [Test Oracle Automation in the Era of LLMs - ACM TOSEM](https://dl.acm.org/doi/10.1145/3715107)
- [A Survey of Bugs in AI-Generated Code (2025)](https://arxiv.org/html/2512.05239v1)
- [Context Engineering for AI Agents in Open-Source Software](https://arxiv.org/html/2510.21413v1)

### Tool and Framework Documentation
- [Claude Code Subagents Documentation](https://code.claude.com/docs/en/sub-agents)
- [Claude Code Worktree Guide](https://claudefa.st/blog/guide/development/worktree-guide)
- [OpenHands Software Agent SDK Documentation](https://docs.openhands.dev/sdk)
- [Azure AI Agent Design Patterns - Microsoft](https://learn.microsoft.com/en-us/azure/architecture/ai-ml/guide/ai-agent-design-patterns)
- [Developer's Guide to Multi-Agent Patterns - Google ADK](https://developers.googleblog.com/developers-guide-to-multi-agent-patterns-in-adk/)

### Industry Studies Referenced
- METR Randomized Controlled Trial (2025): 19% slowdown, 39-point perception gap
- Google 2025 DORA Report: 9% bug rate increase, 91% review time increase, 154% PR size increase
- LinearB: 67.3% AI PR rejection rate vs. 15.6% human
- GitClear: 211M lines analyzed, code churn doubled, refactoring dropped from 25% to <10%
- Stack Overflow 2025 Developer Survey: 84% AI adoption, 46% distrust accuracy
- CodeRabbit: AI code creates 1.7x more issues than human code
