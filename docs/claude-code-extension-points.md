# Claude Code Extension Points for Agent Orchestration

Research compiled 2026-03-13. Sources: official Claude Code docs, Claude Agent SDK docs, community resources.

---

## 1. Claude Code Skills

**What they are:** Skills are directories containing a `SKILL.md` file (plus optional supporting files) that extend Claude's capabilities. They follow the open [Agent Skills](https://agentskills.io) standard and work across Claude Code, Cursor, Gemini CLI, Codex CLI, and Antigravity IDE.

### What Skills Can Do

- **Provide instructions and context**: Skills inject markdown-formatted instructions into Claude's context when invoked or when Claude determines they are relevant.
- **Accept arguments**: `$ARGUMENTS`, `$ARGUMENTS[N]`, or `$N` placeholders are substituted at invocation time.
- **Inject dynamic context**: The `!`command`` syntax runs shell commands at invocation time and injects their stdout into the skill content before Claude sees it.
- **Run in subagent isolation**: Setting `context: fork` in frontmatter runs the skill in a forked subagent context with its own context window. The `agent` field selects which subagent type executes it (e.g., `Explore`, `Plan`, `general-purpose`, or custom).
- **Restrict tool access**: `allowed-tools` field limits which tools Claude can use when the skill is active.
- **Control invocation**: `disable-model-invocation: true` prevents Claude from auto-loading the skill; `user-invocable: false` hides it from the `/` menu but lets Claude invoke it.
- **Bundle scripts and resources**: Skills can include Python scripts, templates, examples, and reference docs in their directory.
- **Override model**: The `model` field can set a specific model when the skill is active.
- **Define scoped hooks**: Skills can define lifecycle hooks in their frontmatter that only run while the skill is active.
- **String substitutions**: `${CLAUDE_SESSION_ID}` and `${CLAUDE_SKILL_DIR}` are available in skill content.

### What Skills Cannot Do

- **Maintain persistent state across sessions**: Skills have no built-in state mechanism. They are stateless prompt injections. (Subagents with `memory` field can persist state, but skills themselves cannot.)
- **Spawn subagents directly**: Skills don't spawn subagents on their own. The `context: fork` mechanism delegates to a subagent, but the skill content becomes the prompt -- the skill doesn't orchestrate subagents programmatically.
- **Execute arbitrary code at load time**: Only the `!`command`` preprocessing runs at load. The skill body is a prompt, not executable code.
- **Intercept or modify tool calls**: Skills provide context and instructions but cannot deterministically block or modify actions (that's what hooks do).
- **Access conversation history**: When `context: fork` is used, the skill runs in isolation without access to the parent conversation.

### Orchestrator Relevance

Skills are the **task definition layer**. An orchestrator can define specialized skills for each workflow step (e.g., `/plan-feature`, `/implement`, `/review-code`, `/deploy`). Key patterns:
- Use `disable-model-invocation: true` for steps that should only be triggered by the orchestrator.
- Use `context: fork` with custom agent types to isolate steps.
- Use dynamic context injection to pull in runtime state (task lists, PR data, etc.).
- Distribute via `.claude/skills/` in version control for team-wide consistency.

### Skill Locations (Priority Order)

| Level | Path | Scope |
|-------|------|-------|
| Enterprise | Managed settings | All org users |
| Personal | `~/.claude/skills/<name>/SKILL.md` | All your projects |
| Project | `.claude/skills/<name>/SKILL.md` | This project |
| Plugin | `<plugin>/skills/<name>/SKILL.md` | Where plugin is enabled |

Higher-priority locations win when names collide. Plugin skills use `plugin-name:skill-name` namespace.

---

## 2. Claude Code Hooks

**What they are:** Hooks are user-defined handlers (shell commands, HTTP endpoints, LLM prompts, or agent subprocesses) that execute automatically at specific lifecycle points. Unlike CLAUDE.md (advisory), hooks are **deterministic** -- they fire every time, can block actions, and enforce invariants.

### All Lifecycle Events

| Event | When It Fires | Can Block? | Matcher Filters |
|-------|---------------|------------|-----------------|
| `SessionStart` | Session begins or resumes | No | `startup`, `resume`, `clear`, `compact` |
| `UserPromptSubmit` | User submits a prompt, before processing | Yes | No matcher support |
| `PreToolUse` | Before a tool call executes | Yes | Tool name (e.g., `Bash`, `Edit\|Write`, `mcp__.*`) |
| `PermissionRequest` | When a permission dialog appears | Yes | Tool name |
| `PostToolUse` | After a tool call succeeds | No (tool already ran) | Tool name |
| `PostToolUseFailure` | After a tool call fails | No | Tool name |
| `Notification` | When Claude Code sends a notification | No | Notification type |
| `SubagentStart` | When a subagent is spawned | No | Agent type name |
| `SubagentStop` | When a subagent finishes | Yes | Agent type name |
| `Stop` | When Claude finishes responding | Yes (can force continuation) | No matcher support |
| `TeammateIdle` | Agent team teammate about to go idle | Yes | No matcher support |
| `TaskCompleted` | Task being marked complete | Yes | No matcher support |
| `InstructionsLoaded` | CLAUDE.md or rules file loaded | No | No matcher support |
| `ConfigChange` | Config file changes during session | Yes | Config source |
| `WorktreeCreate` | Worktree being created | Yes | No matcher support |
| `WorktreeRemove` | Worktree being removed | No | No matcher support |
| `PreCompact` | Before context compaction | No | `manual`, `auto` |
| `SessionEnd` | Session terminates | No | Termination reason |

### Hook Handler Types

1. **Command hooks** (`type: "command"`): Run shell scripts. Receive JSON on stdin, communicate via exit codes and stdout JSON. Support `async: true` for background execution.
2. **HTTP hooks** (`type: "http"`): POST JSON to a URL endpoint. Support custom headers with environment variable interpolation. Non-2xx responses are non-blocking.
3. **Prompt hooks** (`type: "prompt"`): Send a prompt to a Claude model for single-turn yes/no evaluation. Use `$ARGUMENTS` placeholder for hook input JSON.
4. **Agent hooks** (`type: "agent"`): Spawn a subagent with tools (Read, Grep, Glob) for deep verification before returning a decision.

### Hook Decision Control

**PreToolUse** is the most powerful for orchestration:
```json
{
  "hookSpecificOutput": {
    "hookEventName": "PreToolUse",
    "permissionDecision": "allow|deny|ask",
    "permissionDecisionReason": "reason text",
    "updatedInput": { "command": "modified command" }
  }
}
```
- `allow`: Auto-approve the tool call.
- `deny`: Block the tool call, feed reason back to Claude.
- `ask`: Escalate to user for approval.
- `updatedInput`: Modify the tool's input before execution.

**Stop hook**: Exit code 2 prevents Claude from stopping and forces continuation. This is critical for orchestrators that need Claude to keep working until a condition is met.

### Hook + Subagent Interaction

Hooks fire for subagent tool calls too. If Claude spawns a subagent, `PreToolUse` and `PostToolUse` hooks execute for every tool the subagent uses. The hook input includes `agent_id` and `agent_type` fields to distinguish subagent calls from main-thread calls. This means an orchestrator's safety gates cannot be bypassed by subagents.

### What Hooks Cannot Do

- **Hooks cannot inject new tool calls**: They can approve, deny, or modify existing calls, but cannot instruct Claude to perform additional actions (though the `Stop` hook can prevent termination with feedback).
- **Hooks run outside the LLM**: They are scripts/endpoints, not prompts. They cannot reason about context or conversation history (though they receive the `transcript_path` which they could read).
- **No inter-hook communication**: Each hook invocation is independent. To share state between hooks, use the filesystem or an external service.
- **Hooks are captured at session start**: Modifying hooks mid-session requires review. Claude Code takes a snapshot at startup for security.

### Hook Configuration Locations

| Location | Scope |
|----------|-------|
| `~/.claude/settings.json` | All your projects |
| `.claude/settings.json` | Single project (committable) |
| `.claude/settings.local.json` | Single project (gitignored) |
| Managed policy settings | Organization-wide |
| Plugin `hooks/hooks.json` | When plugin is enabled |
| Skill/agent frontmatter | While component is active |

### Orchestrator Relevance

Hooks are the **enforcement and observability layer**. Key patterns:
- **PreToolUse** for policy enforcement (block dangerous operations, validate inputs).
- **PostToolUse** for quality gates (run linters, tests after edits).
- **Stop** hook to prevent premature termination (force Claude to continue until tasks are done).
- **SubagentStart/Stop** for monitoring subagent lifecycle.
- **TeammateIdle** and **TaskCompleted** for agent team quality gates.
- **HTTP hooks** for external orchestrator integration (POST events to your orchestrator service).
- **SessionStart** for injecting dynamic context (recent issues, environment state).
- **Async hooks** for non-blocking side effects (logging, metrics).

---

## 3. Custom Subagents

**What they are:** Subagents are specialized AI assistants that run in their own context window with custom system prompts, scoped tool access, and independent permissions. Each subagent works independently and returns results to the parent.

### Defining Subagents

Subagents are Markdown files with YAML frontmatter stored in:
- `.claude/agents/` (project-level, committable)
- `~/.claude/agents/` (user-level, all projects)
- Plugin `agents/` directory
- `--agents` CLI flag (session-only, JSON)

### Full Configuration Schema

| Field | Required | Description |
|-------|----------|-------------|
| `name` | Yes | Unique identifier (lowercase + hyphens) |
| `description` | Yes | When Claude should delegate to this subagent |
| `tools` | No | Allowlist of tools. Inherits all if omitted |
| `disallowedTools` | No | Denylist of tools |
| `model` | No | `sonnet`, `opus`, `haiku`, full model ID, or `inherit` |
| `permissionMode` | No | `default`, `acceptEdits`, `dontAsk`, `bypassPermissions`, `plan` |
| `maxTurns` | No | Maximum agentic turns before stopping |
| `skills` | No | Skills to preload into subagent context at startup |
| `mcpServers` | No | MCP servers scoped to this subagent (inline or reference) |
| `hooks` | No | Lifecycle hooks scoped to this subagent |
| `memory` | No | Persistent memory scope: `user`, `project`, or `local` |
| `background` | No | `true` to always run as background task |
| `isolation` | No | `worktree` for isolated git worktree |

### Built-in Subagents

| Agent | Model | Tools | Purpose |
|-------|-------|-------|---------|
| **Explore** | Haiku | Read-only | Fast codebase search and analysis |
| **Plan** | Inherit | Read-only | Research for plan mode |
| **general-purpose** | Inherit | All | Complex multi-step tasks |
| **Bash** | Inherit | Bash | Terminal commands in separate context |

### How Subagents Work

1. Each subagent gets its own fresh context window with only its system prompt (not the full Claude Code system prompt).
2. The subagent's intermediate tool calls and results stay inside its context.
3. Only the final message returns to the parent conversation.
4. **Subagents cannot spawn other subagents** -- this is a hard constraint.
5. Subagents can run in foreground (blocking) or background (concurrent).
6. Background subagents auto-deny any permissions not pre-approved at launch.
7. Subagents can be resumed with full conversation history.

### Subagent State Management

- **Persistent memory** (`memory` field): Gives subagent a directory (`~/.claude/agent-memory/<name>/` for `user` scope) that survives across sessions. The subagent's `MEMORY.md` (first 200 lines) is included in its system prompt.
- **Transcripts**: Stored at `~/.claude/projects/{project}/{sessionId}/subagents/agent-{agentId}.jsonl`. Persist within session and survive main conversation compaction.
- **Auto-compaction**: Subagents compact at ~95% capacity (configurable via `CLAUDE_AUTOCOMPACT_PCT_OVERRIDE`).

### Restricting Subagent Spawning

When using `--agent` to run an agent as the main thread, you can control which subagents it can spawn:
```yaml
tools: Agent(worker, researcher), Read, Bash  # Only these subagent types
```

### What Subagents Cannot Do

- **Cannot spawn other subagents**: Only the main thread or `--agent` can spawn subagents. No nested delegation.
- **Cannot access parent conversation history**: They start fresh (unless resumed).
- **Cannot communicate with each other**: Only report back to parent. (Agent Teams solve this.)
- **Cannot override parent's `bypassPermissions`**: If parent uses it, subagent inherits it.

### Orchestrator Relevance

Subagents are the **worker execution layer**. Key patterns:
- Define specialized workers for each domain (code-reviewer, debugger, test-runner, etc.).
- Use `isolation: worktree` for parallel workers that modify files without conflicts.
- Use `background: true` for concurrent execution.
- Use `permissionMode: dontAsk` for automated pipelines.
- Use `maxTurns` as a budget/timeout mechanism.
- Use `memory` for workers that accumulate expertise over time.
- Chain subagents from the main conversation for multi-step workflows (since they can't nest).
- Use `mcpServers` to scope external tool access per-worker.

---

## 4. Agent Teams

**Status: EXPERIMENTAL** -- Disabled by default. Enable via `CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS=1` in settings or environment. Requires Claude Code v2.1.32+.

**What they are:** Agent Teams orchestrate multiple independent Claude Code sessions working together. One session is the team lead; others are teammates. Unlike subagents, teammates can communicate directly with each other.

### Architecture

| Component | Role |
|-----------|------|
| **Team lead** | Main session that creates team, spawns teammates, coordinates |
| **Teammates** | Separate Claude Code instances working on assigned tasks |
| **Task list** | Shared list of work items with states: pending, in progress, completed |
| **Mailbox** | Messaging system for inter-agent communication |

Storage: `~/.claude/teams/{team-name}/config.json` and `~/.claude/tasks/{team-name}/`

### Subagents vs Agent Teams

| | Subagents | Agent Teams |
|---|-----------|-------------|
| **Context** | Own window; results return to caller | Own window; fully independent |
| **Communication** | Report back to parent only | Message each other directly |
| **Coordination** | Main agent manages all work | Shared task list with self-coordination |
| **Best for** | Focused tasks where only the result matters | Complex work requiring discussion |
| **Token cost** | Lower (summarized results) | Higher (each is a full Claude instance) |

### How Teams Coordinate

- **Task claiming**: File-locking prevents race conditions when multiple teammates claim tasks simultaneously.
- **Task dependencies**: Tasks can depend on other tasks; blocked tasks auto-unblock when dependencies complete.
- **Automatic message delivery**: Messages delivered automatically, no polling needed.
- **Idle notifications**: Teammates auto-notify the lead when finished.
- **Plan approval**: Teammates can be required to plan before implementing; lead approves/rejects plans.

### Display Modes

- **In-process**: All teammates run in main terminal. Shift+Down cycles through them.
- **Split panes**: Each teammate in own tmux/iTerm2 pane.

### Quality Gate Hooks

- `TeammateIdle`: Runs when teammate is about to go idle. Exit code 2 sends feedback and keeps it working.
- `TaskCompleted`: Runs when task is being marked complete. Exit code 2 prevents completion.

### Known Limitations

- No session resumption with in-process teammates (`/resume` doesn't restore them).
- Task status can lag (teammates sometimes fail to mark tasks complete).
- One team per session; no nested teams.
- Lead is fixed for team lifetime.
- All teammates start with lead's permission mode.
- Shutdown can be slow (teammates finish current tool call first).
- Split panes require tmux or iTerm2.

### Orchestrator Relevance

Agent Teams provide **native multi-agent coordination** but are experimental. Key considerations:
- Good for tasks where workers need to share discoveries and challenge each other.
- Best for 3-5 teammates with 5-6 tasks each.
- The task list + mailbox architecture is similar to what an orchestrator would need to build.
- Quality gate hooks (`TeammateIdle`, `TaskCompleted`) enable orchestrator-level control.
- **Risk**: Experimental status means API/behavior may change. Consider building your own coordination layer using subagents + external state if you need stability.

---

## 5. Claude Agent SDK

**What it is:** Anthropic's open-source SDK that exposes Claude Code's infrastructure as a programmable library. Available in Python (`claude-agent-sdk` on PyPI) and TypeScript (`@anthropic-ai/claude-agent-sdk` on npm).

Originally called "Claude Code SDK" (May 2025), renamed to "Claude Agent SDK" (September 2025).

### Core API

```python
# Python
from claude_agent_sdk import query, ClaudeAgentOptions

async for message in query(
    prompt="Find and fix the bug in auth.py",
    options=ClaudeAgentOptions(
        allowed_tools=["Read", "Edit", "Bash"],
        permission_mode="acceptEdits",
        model="sonnet",
    ),
):
    print(message)
```

```typescript
// TypeScript
import { query } from "@anthropic-ai/claude-agent-sdk";

for await (const message of query({
  prompt: "Find and fix the bug in auth.py",
  options: { allowedTools: ["Read", "Edit", "Bash"] }
})) {
  console.log(message);
}
```

### SDK Capabilities

| Capability | Description |
|-----------|-------------|
| **Built-in tools** | Read, Write, Edit, Bash, Glob, Grep, WebSearch, WebFetch, AskUserQuestion |
| **Hooks (as callbacks)** | `PreToolUse`, `PostToolUse`, `Stop`, `SessionStart`, `SessionEnd`, `UserPromptSubmit`, etc. -- all available as native callback functions rather than shell commands |
| **Subagents** | Define custom agents via `AgentDefinition` with description, prompt, tools, and model |
| **MCP servers** | Connect to MCP servers programmatically (Playwright, databases, etc.) |
| **Permissions** | `allowed_tools`, `permission_mode`, per-tool approval callbacks |
| **Sessions** | Capture `session_id` from init message, resume with `resume=session_id` |
| **Streaming** | Async iteration over messages with real-time output |
| **Context editing** | (Beta) Programmatically clear parts of conversation history |
| **Structured output** | `--json-schema` for validated JSON responses |
| **Filesystem config** | Load skills, commands, CLAUDE.md, plugins from project directory with `setting_sources=["project"]` |

### Session Management

```python
# Capture session ID
async for message in query(prompt="Read the auth module", options=opts):
    if hasattr(message, "subtype") and message.subtype == "init":
        session_id = message.session_id

# Resume later with full context
async for message in query(
    prompt="Now find all callers",
    options=ClaudeAgentOptions(resume=session_id),
):
    ...
```

### SDK Hooks vs CLI Hooks

In the SDK, hooks are **native callback functions** (Python async functions / TypeScript callbacks) rather than shell commands:
```python
async def log_file_change(input_data, tool_use_id, context):
    file_path = input_data.get("tool_input", {}).get("file_path", "unknown")
    with open("./audit.log", "a") as f:
        f.write(f"{datetime.now()}: modified {file_path}\n")
    return {}

options = ClaudeAgentOptions(
    hooks={
        "PostToolUse": [
            HookMatcher(matcher="Edit|Write", hooks=[log_file_change])
        ]
    },
)
```

### What the SDK Cannot Do

- **No Agent Teams support**: The SDK provides subagents but not the experimental Agent Teams feature.
- **No interactive UI**: It's for programmatic/headless use, not terminal interaction.
- **No direct conversation history access**: You get streamed messages but can't directly inspect or manipulate the full conversation state.

### Orchestrator Relevance

The SDK is the **primary building block for a custom orchestrator**. Key patterns:
- **Harness pattern**: Build a Python/TypeScript orchestrator that spawns multiple `query()` calls, each with different prompts, tools, and subagents.
- **Session chaining**: Use `resume=session_id` to continue multi-step workflows across separate `query()` calls.
- **Custom hooks**: Use callback-based hooks to observe and control agent behavior from your orchestrator code.
- **Subagent definitions**: Define worker agents programmatically via `AgentDefinition` without needing files on disk.
- **Structured output**: Use `--json-schema` to get validated responses for orchestrator decision-making.
- **Cost control**: Use `max_budget_usd` and `max_turns` to bound resource usage per worker.

---

## 6. CLAUDE.md Capabilities

**What it is:** Markdown files loaded into Claude's context at session start. They provide persistent instructions, project context, and behavioral guidance.

### Hierarchy (Lowest to Highest Priority)

| Scope | Location | Shared |
|-------|----------|--------|
| User | `~/.claude/CLAUDE.md` | Just you (all projects) |
| Project | `./CLAUDE.md` or `./.claude/CLAUDE.md` | Team (via source control) |
| Managed policy | `/etc/claude-code/CLAUDE.md` (Linux) | All org users |

Additionally:
- `.claude/rules/*.md` for topic-specific rules, with optional `paths:` frontmatter for file-type scoping.
- `@path/to/import` syntax for importing additional files.
- Subdirectory CLAUDE.md files load on demand when Claude reads files in those directories.

### What CLAUDE.md Can Control

- Build and test commands
- Coding standards and conventions
- Architecture documentation
- Workflow definitions (explore-plan-code-commit, TDD, etc.)
- Naming conventions
- File organization rules
- Common gotchas and debugging tips
- Tool usage preferences
- Commit message format

### What CLAUDE.md Cannot Control (Deterministically)

**CLAUDE.md is advisory, not enforced.** Claude reads it as context and tries to follow it, but:
- Instructions can be overridden by conversation context or Claude's judgment.
- There is no guarantee of strict compliance, especially for vague instructions.
- Conflicting instructions across files may be resolved arbitrarily.
- Longer files (200+ lines) reduce adherence.

**For deterministic enforcement, use hooks instead.**

### Auto Memory

Claude Code v2.1.59+ includes auto memory: Claude writes notes to `~/.claude/projects/<project>/memory/MEMORY.md` based on corrections and discoveries. First 200 lines loaded at session start. This is per-project, machine-local, and not shareable.

### Orchestrator Relevance

CLAUDE.md is the **behavioral configuration layer**. Key patterns:
- Define workflow steps and conventions that all agents follow.
- Use path-specific rules (`.claude/rules/`) for domain-scoped guidance.
- Use managed policy CLAUDE.md for org-wide standards that cannot be excluded.
- Complement with hooks for anything that must be enforced rather than suggested.
- Use `--append-system-prompt` or `--system-prompt` CLI flags for runtime behavioral injection.
- Use the `InstructionsLoaded` hook to audit which instructions are loaded.

---

## 7. MCP Servers

**What they are:** Model Context Protocol servers that provide Claude Code with access to external tools and data sources. Claude Code can act as both an MCP client (consuming servers) and an MCP server (exposing its tools).

### Claude Code as MCP Client

Configure MCP servers in `.mcp.json` at project root or via `claude mcp add`. Supported transport types: `stdio`, `http`, `sse`, `ws`.

MCP tools appear as regular tools with names like `mcp__<server>__<tool>`. They can be matched in hooks using regex patterns (e.g., `mcp__memory__.*`).

### Claude Code as MCP Server

Run `claude mcp serve` to expose Claude Code's built-in tools (Bash, Read, Write, Edit, Glob, Grep, etc.) via MCP protocol. Other MCP clients (Claude Desktop, Cursor, Windsurf) can then invoke Claude Code remotely.

**Key constraint**: Connected clients access only Claude Code's own tools. They cannot reach MCP servers that Claude Code itself is connected to. Each connection spawns a new process with no state sharing.

### Subagent-Scoped MCP Servers

The `mcpServers` field in subagent definitions allows MCP servers scoped to specific subagents:
```yaml
mcpServers:
  - playwright:
      type: stdio
      command: npx
      args: ["-y", "@playwright/mcp@latest"]
  - github  # Reference to already-configured server
```

Inline servers are connected when the subagent starts and disconnected when it finishes. This keeps MCP tool descriptions out of the main conversation context.

### Relevant MCP Servers for Orchestration

| Server | Purpose |
|--------|---------|
| **Task Orchestrator** (jpicklyk/task-orchestrator) | Persistent external memory, summary-based phase handoffs, sub-agent isolation. Claims 90% token reduction for 50+ task workflows. |
| **Claude Code MCP Enhanced** (grahama1970/claude-code-mcp-enhanced) | Orchestration capabilities with self-contained execution patterns. |
| **Claude Code MCP Agent Orchestration** (Nexus-Digital-Automations) | Multi-agent orchestration across iTerm2 sessions with centralized management. |
| **Memory MCP Server** | Persistent knowledge graph for cross-session state. |
| **GitHub MCP Server** | Git operations, PR management, issue tracking. |
| **Filesystem MCP Server** | File operations in sandboxed environments. |
| **Playwright MCP Server** | Browser automation for testing. |

### Orchestrator Relevance

MCP servers are the **external integration layer**. Key patterns:
- Use `claude mcp serve` to control Claude Code from another orchestrator.
- Use task management MCP servers for cross-agent state coordination.
- Scope MCP servers to specific subagents for least-privilege tool access.
- Build custom MCP servers for orchestrator-specific tools (task assignment, status reporting, inter-agent messaging).
- Hook into MCP tool calls via `PreToolUse`/`PostToolUse` matchers (`mcp__.*`).

---

## 8. The `claude` CLI

**What it is:** The command-line interface that supports both interactive sessions and programmatic/headless operation.

### Orchestration-Critical Flags

| Flag | Description | Orchestration Use |
|------|-------------|-------------------|
| `-p` / `--print` | Non-interactive mode: query once and exit | Pipeline integration, CI/CD |
| `--resume` / `-r` | Resume specific session by ID or name | Multi-step workflows |
| `--continue` / `-c` | Continue most recent session | Sequential task chaining |
| `--session-id` | Use specific UUID for conversation | Deterministic session management |
| `--fork-session` | Create new session ID when resuming | Branch workflows |
| `--output-format` | `text`, `json`, or `stream-json` | Structured output for parsing |
| `--json-schema` | Validated JSON output matching a schema | Structured orchestrator responses |
| `--model` | Set model per-session | Cost optimization per task |
| `--max-turns` | Limit agentic turns (print mode only) | Budget/timeout per worker |
| `--max-budget-usd` | Dollar cap on API calls (print mode only) | Cost control |
| `--allowedTools` | Tools that execute without permission | Automation pipelines |
| `--disallowedTools` | Tools removed from model context | Restriction enforcement |
| `--tools` | Restrict which built-in tools are available | Least-privilege workers |
| `--agent` | Specify a custom agent for the session | Run custom agent as main thread |
| `--agents` | Define subagents via JSON (session-only) | Dynamic worker definition |
| `--system-prompt` | Replace entire system prompt | Full control over agent behavior |
| `--append-system-prompt` | Append to default system prompt | Add orchestrator instructions |
| `--mcp-config` | Load MCP servers from JSON file | Dynamic tool provisioning |
| `--strict-mcp-config` | Only use specified MCP servers | Isolation |
| `--worktree` / `-w` | Start in isolated git worktree | Parallel file modifications |
| `--no-session-persistence` | Don't save session (print mode) | Ephemeral workers |
| `--permission-mode` | Set permission mode at start | `plan` for read-only, `bypassPermissions` for automation |
| `--dangerously-skip-permissions` | Skip all permission prompts | Fully automated pipelines |
| `--fallback-model` | Fallback model when primary overloaded | Reliability |
| `--add-dir` | Additional working directories | Multi-repo orchestration |
| `--include-partial-messages` | Stream partial events | Real-time monitoring |
| `--verbose` | Full turn-by-turn output | Debugging/observability |
| `--teammate-mode` | Agent team display mode | Team visualization |
| `--setting-sources` | Control which settings load | Isolation between contexts |
| `--init-only` | Run init hooks and exit | Setup/teardown scripts |
| `--maintenance` | Run maintenance hooks and exit | Scheduled maintenance |

### Environment Variables

| Variable | Purpose |
|----------|---------|
| `CLAUDE_CODE_TASK_LIST_ID` | Persistent task tracking for multi-session coordination |
| `CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS` | Enable agent teams |
| `CLAUDE_CODE_DISABLE_BACKGROUND_TASKS` | Disable background subagents |
| `CLAUDE_AUTOCOMPACT_PCT_OVERRIDE` | Control auto-compaction threshold |
| `ANTHROPIC_API_KEY` | API authentication |
| `CLAUDE_CODE_USE_BEDROCK` / `VERTEX` / `FOUNDRY` | Third-party cloud provider routing |
| `CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD` | Load CLAUDE.md from --add-dir paths |
| `SLASH_COMMAND_TOOL_CHAR_BUDGET` | Override skill description context budget |
| `CLAUDE_CODE_DISABLE_AUTO_MEMORY` | Disable auto memory |

### Headless / Print Mode Patterns

```bash
# Single query with JSON output
claude -p "Summarize this project" --output-format json | jq -r '.result'

# Structured output with schema validation
claude -p "Extract function names" --output-format json \
  --json-schema '{"type":"object","properties":{"functions":{"type":"array","items":{"type":"string"}}}}'

# Multi-step with session capture
session_id=$(claude -p "Start review" --output-format json | jq -r '.session_id')
claude -p "Continue review" --resume "$session_id"

# Real-time streaming
claude -p "Write tests" --output-format stream-json --verbose --include-partial-messages

# Dynamic subagent definition
claude --agents '{"reviewer":{"description":"Reviews code","prompt":"...","tools":["Read","Grep"]}}'
```

### Orchestrator Relevance

The CLI is the **process-level interface** for orchestration. Key patterns:
- Use `-p --output-format json` for machine-readable responses.
- Capture `session_id` for multi-step workflows.
- Use `--agents` for dynamic worker creation.
- Use `--max-turns` and `--max-budget-usd` for resource bounding.
- Use `--worktree` for parallel workers on the same repo.
- Combine `--system-prompt` + `--allowedTools` + `--agent` for fully customized workers.
- Use `--fallback-model` for production reliability.
- For the SDK-based approach, the CLI is less relevant -- the SDK wraps these capabilities programmatically.

---

## Architecture Recommendations for an Orchestrator

### Layer Map

```
+------------------------------------------------------------------+
|                     ORCHESTRATOR (your code)                      |
|  Python/TypeScript using Claude Agent SDK                        |
|  - Task decomposition      - Worker lifecycle management         |
|  - State machine           - Result aggregation                  |
|  - Cost tracking           - Error recovery                      |
+------------------------------------------------------------------+
         |              |                |              |
    +---------+   +---------+   +------------+   +----------+
    | Worker  |   | Worker  |   |  Worker    |   | Worker   |
    | (query) |   | (query) |   |  (query)   |   | (query)  |
    +---------+   +---------+   +------------+   +----------+
         |              |                |              |
    Skills +      Subagents +     MCP Servers +    CLAUDE.md +
    Hooks         Hooks           Hooks            Hooks
```

### What to Build vs What Claude Code Provides Natively

| Capability | Native? | Notes |
|-----------|---------|-------|
| Task decomposition | Partial | Agent Teams decompose tasks, but it's experimental. Skills like `/batch` decompose into parallel units. Build your own for stability. |
| Worker execution | Yes | Subagents + SDK `query()` provide isolated workers. |
| Tool access control | Yes | `allowed_tools`, `disallowedTools`, `permissionMode`, hooks. |
| Worker isolation | Yes | `context: fork`, `isolation: worktree`, separate `query()` calls. |
| Inter-worker communication | Partial | Agent Teams only (experimental). Build your own for stability. |
| State persistence | Partial | Session resume, subagent memory. No built-in cross-worker state store. Build your own. |
| Quality gates | Yes | Hooks (`PreToolUse`, `PostToolUse`, `Stop`, `TaskCompleted`). |
| Structured output | Yes | `--json-schema`, `--output-format json`. |
| Cost control | Yes | `--max-budget-usd`, `--max-turns`, model routing. |
| Observability | Partial | Hooks for events, `--verbose`, transcripts at known paths. Build your own dashboard. |
| Error recovery | Partial | `--resume` for session recovery, `--fallback-model`. Build retry logic. |
| Workflow definition | Partial | Skills define steps; CLAUDE.md defines conventions. Orchestrator owns sequencing. |
| Dynamic context injection | Yes | `SessionStart` hooks, `--append-system-prompt`, skill `!`command`` syntax. |

### Recommended Approach

1. **Use the Claude Agent SDK** as the primary interface (not CLI subprocess management).
2. **Define workers as subagent definitions** passed via `AgentDefinition` in SDK calls.
3. **Use skills for reusable task definitions** (stored in `.claude/skills/`).
4. **Use hooks for enforcement** -- policy gates, quality checks, observability.
5. **Build your own task coordination** layer rather than depending on experimental Agent Teams.
6. **Use CLAUDE.md for behavioral conventions** that apply to all workers.
7. **Use MCP servers for external integrations** (databases, APIs, browsers).
8. **Use session management** (`resume`, `session_id`) for multi-step workflows.
9. **Use structured output** (`--json-schema`) for machine-readable inter-step communication.
10. **Use git worktrees** (`isolation: worktree`) for parallel workers that modify files.

---

## Sources

- [Claude Code Skills Documentation](https://code.claude.com/docs/en/skills)
- [Claude Code Hooks Reference](https://code.claude.com/docs/en/hooks)
- [Claude Code Subagents Documentation](https://code.claude.com/docs/en/sub-agents)
- [Claude Code Agent Teams Documentation](https://code.claude.com/docs/en/agent-teams)
- [Claude Agent SDK Overview](https://platform.claude.com/docs/en/agent-sdk/overview)
- [Claude Code CLI Reference](https://code.claude.com/docs/en/cli-reference)
- [Claude Code Memory (CLAUDE.md)](https://code.claude.com/docs/en/memory)
- [Claude Code Headless / Programmatic Usage](https://code.claude.com/docs/en/headless)
- [Claude Code MCP Documentation](https://code.claude.com/docs/en/mcp)
- [Claude Code Best Practices](https://code.claude.com/docs/en/best-practices)
- [Agent Skills Open Standard](https://agentskills.io)
- [Claude Agent SDK Python (GitHub)](https://github.com/anthropics/claude-agent-sdk-python)
- [Claude Agent SDK TypeScript (npm)](https://www.npmjs.com/package/@anthropic-ai/claude-agent-sdk)
- [Task Orchestrator MCP Server](https://mcpservers.org/servers/jpicklyk/task-orchestrator)
- [Claude Code MCP Enhanced](https://github.com/grahama1970/claude-code-mcp-enhanced)
- [Anthropic C Compiler Agent Teams Case Study](https://www.anthropic.com/engineering/building-c-compiler)
