# Contributing to Clawrium

This guide explains how to contribute to Clawrium using the `/itx-*` workflow skills.

## Quick Start

```bash
# 1. Clone and setup
git clone https://github.com/ric03uec/clawrium.git
cd clawrium
make install

# 2. Find an issue to work on
gh issue list --label ready

# 3. Start working in Claude Code, OpenCode, or Pi
/itx-execute 42

# 4. Verify your changes
/itx-verify

# 5. Get review
/itx-review-pr
```

## Core Concepts

### GitHub as Source of Truth

All work is tracked in GitHub Issues. No separate planning directories or files - issues move through states via labels.

### Customer Outcome Titles

Issue titles describe what the user can do, not what you'll implement:

| Type | Bad | Good |
|------|-----|------|
| Bug | "Fix registry validation" | "User can install claws without version errors" |
| Feature | "Add backup command" | "User can backup claw configurations" |

### Workflow Skills

The `/itx-*` skills automate the workflow in Claude Code, OpenCode, and Pi.
They handle label transitions, create structured comments, and maintain prompt
logs for reproducibility. The canonical definitions live in
`.claude/skills/itx-*/SKILL.md`; do not copy them into harness-specific command
or skill directories.

## Setup

### Prerequisites

- Python 3.11+
- [uv](https://github.com/astral-sh/uv) package manager
- [gh](https://cli.github.com/) GitHub CLI (authenticated)
- One supported assistant: [Claude Code](https://claude.ai/claude-code),
  [OpenCode](https://opencode.ai), or
  [Pi](https://github.com/earendil-works/pi) 0.84.2 or newer

### Installation

```bash
# Clone repository
git clone https://github.com/ric03uec/clawrium.git
cd clawrium

# Install dependencies
make install

# Verify setup
make test
make lint
```

### Verify Skills are Available

| Harness | Loading | Invocation | Refresh after changes |
|---------|---------|------------|-----------------------|
| Claude Code | Discovers `.claude/skills/` | `/itx-*` | Start a new session |
| OpenCode | Discovers `.claude/skills/` directly | `/itx-*` | Quit and restart OpenCode |
| Pi | From the repository root, `.pi/settings.json` loads `.claude/skills/` | `/itx-*`, or native `/skill:itx-*` | Run `/reload` |

The expected commands are `/itx-bug-new`, `/itx-bug-update`, `/itx-execute`,
`/itx-issue-new`, `/itx-issue-update`, `/itx-note`, `/itx-plan-create`,
`/itx-plan-scaffold`, `/itx-pr-status`, `/itx-release`, `/itx-review-pr`,
`/itx-triage`, and `/itx-verify`.

Pi's `.pi/extensions/itx-command-aliases.js` discovers those canonical skills
and maps each exact `/itx-*` name to Pi's native `/skill:itx-*` command. It
does not contain a second list of workflows. Pi project settings and extensions
are current-directory scoped, so start Pi from the repository root and trust
the project when prompted. Version 0.84.2 is the minimum because the adapter
uses Pi's `expandPromptTemplates` API.

## Workflow

### Overview

#### Parent issue lifecycle

```
                      ┌─────────┐
                      │  inbox  │
                      └────┬────┘
                           │
                           │  Maintainer changes label
                           ▼
                      ┌─────────┐
                      │ queued  │
                      └────┬────┘
                           │
                           │  Maintainer merges plan PR
                           ▼
  ┌─────────────────┐ ┌─────────┐ ◄──────────────────────────┐
  │ xs: maintainer  │ │ planned │                             │
  │ labels xs +     │ └────┬────┘                             │
  │ executing       │      │                                  │
  └───────┬─────────┘      │  ┌───────────────┐    ┌─────────┴─────────┐
          │                │  │ s: /itx-execute│    │ /itx-amend plan   │
          │                │  └──────┬────────┘    │ → back to planned │
          │                │         :             └───────────────────┘
          │                ▼         :
          │           ┌──────────┐   :
          └ ─ ─ ─ ─ ▶ │executing │ ◄┘    Maintainer creates
                      └────┬─────┘        subtask issues
                           │
                           │  All subtasks done + verified
                           ▼
                    ┌──────────────┐
                    │ done (closed)│
                    └──────────────┘
```

#### Subtask issue lifecycle

```
  ┌─────────┐  PR opened  ┌───────────┐  PR merged  ┌──────────────┐
  │  inbox  │────────────▶│ executing │────────────▶│ done (closed)│
  └─────────┘             └───────────┘             └──────────────┘
```

#### Legend

```
  ────▶  Forward transition
  ────▶  Amend (back to planned)
  ═ ═ ▶  xs fast path (inbox → executing)
  ····▶  s shortcut
```

### Step-by-Step Example

#### 1. Report a Bug

```
You: I tried to install zeroclaw but got a version mismatch error

/itx-bug-new
```

The assistant asks: "What should the user be able to do when this bug is fixed?"

You: "User can install zeroclaw without version mismatch errors"

Result: Issue #42 created with title "User can install zeroclaw without version mismatch errors"

#### 2. Plan the Work

```
/itx-plan-create 42
```

The assistant:
- Reads the issue
- Explores the codebase
- Posts high-level implementation plan as comment
- Creates subtasks if needed
- Moves issue: `planning` → `planned`

#### 2b. Scaffold Execution (Optional but Recommended)

```
/itx-plan-scaffold 42
```

The assistant:
- Reads the plan-build output
- Decides single-phase vs multi-phase execution
- Creates entry/exit criteria for each phase
- Creates subtask issues if multi-phase
- Moves issue: `planned` → `ready`

#### 3. Execute

```
/itx-execute 42
```

The assistant uses a structured task checklist approach:

**Planning Phase**:
1. Reads implementation plan from issue
2. Creates task checklist:
   - Implementation tasks (one per phase/step)
   - Verification tasks (tests, lint, ATX review)
3. Sets dependencies between tasks
4. Reviews task list

**Execution Phase**:
1. Gets the next pending task
2. Marks task in progress
3. Implements the requirements
4. Marks task completed
5. Checks progress
6. Repeats until all tasks done

**Example Execution Flow**:
```
The task list shows:
  #1 [pending] Implement: Update CLI help text
  #2 [pending] Implement: Refactor function names
  #3 [pending] Run test suite
  #4 [pending] Run linter

Agent marks #1 in_progress → implements changes → marks completed
Agent marks #2 in_progress → implements changes → marks completed
Agent marks #3 in_progress → runs tests → marks completed
Agent marks #4 in_progress → runs lint → marks completed
```

Issue moves: `ready` → `in-progress`

#### 4. Verify

```
/itx-verify
```

The assistant runs:
```bash
make test   # All tests must pass
make lint   # No lint errors
```

#### 5. Create PR and Review

```
/itx-review-pr
```

The assistant:
- Creates PR if not exists
- Requests ATX code review
- Moves issue: `in-progress` → `in-review`

#### 6. Merge

After review passes and PR merges, issue closes automatically.

## Issue States

| State | Label | Description |
|-------|-------|-------------|
| **INBOX** | (none) | New issues awaiting triage |
| **NEEDS TRIAGE** | `needs-triage` | Bugs or issues needing clarification |
| **PLANNING** | `planning` | Ready to be planned |
| **PLANNED** | `planned` | High-level plan complete, needs scaffolding |
| **READY** | `ready` | Execution plan complete, ready to execute |
| **IN PROGRESS** | `in-progress` | Currently being implemented |
| **IN REVIEW** | `in-review` | PR open, awaiting review |
| **DONE** | (closed) | Complete |

## Skills Reference

### Issue Management

| Skill | When to Use |
|-------|-------------|
| `/itx-bug-new` | Found a bug during development |
| `/itx-bug-update 42 <text>` | Add context to existing bug |
| `/itx-issue-new` | Have a feature idea |
| `/itx-issue-update 42 <text>` | Add context to existing issue |

### Workflow

| Skill | When to Use |
|-------|-------------|
| `/itx-triage` | Review issues without workflow labels |
| `/itx-plan-create 42` | Create high-level implementation plan |
| `/itx-plan-scaffold 42` | Create phased execution with entry/exit criteria |
| `/itx-execute 42` | Start working on a ready issue |
| `/itx-verify` | Before creating PR |
| `/itx-review-pr` | Request code review |
| `/itx-pr-status` | Check status of open PRs |
| `/itx-release [version]` | Cut and publish a release |

### Utilities

| Skill | When to Use |
|-------|-------------|
| `/itx-note <text>` | Quick capture idea to NOTES.md |

## Complex Issues: Parent/Subtask Pattern

For large issues, `/itx-plan-create` may create subtasks:

```
Parent Issue #100: "User can manage multiple hosts in batch"
    │
    ├── #101: [#100] Add batch host validation
    ├── #102: [#100] Implement parallel execution
    └── #103: [#100] Add progress reporting
```

### Working with Subtasks

```bash
# Execute parent (runs all subtasks sequentially)
/itx-execute 100

# Or execute individual subtask
/itx-execute 101
```

### Completion Rules

- Subtask done = PR merged for that subtask
- Parent done = ALL subtasks done

## Parallel Execution (Recommended)

Work on multiple issues simultaneously using git worktrees and tmux.

### Why Parallel Execution?

- **Speed**: Work on independent issues concurrently
- **No conflicts**: Each issue gets its own isolated directory
- **Autonomous**: Claude Code child sessions run without permission prompts in tmux

Both orchestrate mode and the tmux-backed standalone `--worktree` path launch
the `claude` CLI, even when invoked from OpenCode or Pi. ITX checks that the
launcher exists before creating a branch or worktree.

### Quick Start

```bash
# In main repo, spawn parallel executions
/itx-execute 35 in a subtree
/itx-execute 42 in a subtree
/itx-execute 48 in a subtree

# Attach to see progress
tmux attach -t itx/exec
```

### How It Works

```
/itx-execute 35 in a subtree
       │
       ▼
┌──────────────────────────────┐
│ 1. Create worktree           │
│    clawrium-issue-35/        │
└──────────────┬───────────────┘
               │
               ▼
┌──────────────────────────────┐
│ 2. Spawn tmux window         │
│    Session: itx/exec         │
│    Window: issue-35          │
└──────────────┬───────────────┘
               │
               ▼
┌──────────────────────────────┐
│ 3. Run claude autonomously   │
│    --dangerously-skip-       │
│    permissions               │
└──────────────────────────────┘
```

### Worktree Layout

```
~/projects/
├── clawrium/                  # Main repo (you are here)
├── clawrium-issue-35/         # Worktree for issue 35
├── clawrium-issue-42/         # Worktree for issue 42
└── clawrium-issue-48/         # Worktree for issue 48
```

### tmux Session Management

```bash
# View all execution windows
tmux list-windows -t itx/exec

# Attach to session
tmux attach -t itx/exec

# Switch between windows (inside tmux)
# Ctrl-a n    (next window)
# Ctrl-a p    (previous window)
# Ctrl-a 0-9  (window by number)

# Kill a specific window
tmux kill-window -t "itx/exec:issue-35"
```

### Cleanup After Merge

```bash
# Remove worktree
git worktree remove ../clawrium-issue-35

# List remaining worktrees
git worktree list

# Clean up stale worktree references
git worktree prune
```

### Without tmux

If tmux is unavailable, ITX can use the active harness's subagent mechanism
only when that mechanism can set the child working directory to the new
worktree. Otherwise it fails before creating the worktree.

## Create an ITX Workorder

The repository's [`itx.yaml`](itx.yaml) supplies defaults for new workorders.
To use them, open Herdr App, configure ITX with `itx init --mux herdr-app`,
and start the ITX server. Register a local Codex login as `my-codex` with
`itx provider add my-codex --type codex-oauth` if that alias is not already
registered. See the [ITX setup guide](https://github.com/ric03uec/itx/blob/main/docs/cli-end-to-end.md)
for authentication and server setup.

```bash
itx project init --exec-provider my-codex \
  --exec-model gpt-6.1-terra --exec-thinking medium --exec-num-turns 90 \
  --judge-model gpt-6.2-sol --judge-thinking medium --judge-num-turns 20
itx workorder create my-issue
# Edit .itx/my-issue/itx.yaml in the worktree reported by create.
itx workorder validate my-issue
```

ITX sets the workorder identity and pins the base commit. Fill in
`exec.instructions` (observable outcomes and verification commands) and
`exec.on_blocked` for every task. Use `--tasks-count` at creation for a
multi-task workorder. Customize any task or execution defaults in the generated
file before validating and committing it. Edits to the root template only
affect newly generated workorders.

The success instructions try ATX MCP first, then the ATX CLI. ITX currently
disables MCP in Pi, so the CLI must be available to obtain a score in that
harness. After ITX accepts the final task and a completed ATX review of the
full PR diff scores at least 3/5, the operator can publish one PR using the
recorded review and test evidence. Open a draft at exactly 3/5 or if any
blockers remain; follow the merge criteria below.

## Code Review

All PRs attempt ATX automated review. Try an ATX MCP tool exposed by the
current harness first. If it is unavailable, fails, or times out, use the
stateless `atx review request` CLI and require `atx server status` to report
`Running: true`. Automated results must meet these requirements:

- **Rating**: Must be > 3/5
- **Blocking issues**: Must be zero

If review finds code issues, fix them and re-run `/itx-review-pr`. If the CLI is
unavailable, stopped, fails, or times out after the MCP attempt, complete the
manual self-review checklist in `AGENTS.md` and document every failed or
unavailable transport in the PR.

See [AGENTS.md](AGENTS.md) for review format.

## Manual Workflow

You can work without skills too:

```bash
# 1. Pick an issue
gh issue view 42

# 2. Create branch
git checkout -b issue-42-fix-version-check

# 3. Make changes
# ... edit files ...

# 4. Verify
make test && make lint

# 5. Commit
git add -A
git commit -m "fix: resolve version mismatch in registry

Closes #42"

# 6. Push and create PR
git push -u origin issue-42-fix-version-check
gh pr create --title "fix: resolve version mismatch" --body "Closes #42"

# 7. Update labels manually
gh issue edit 42 --remove-label ready --add-label in-progress
gh issue edit 42 --remove-label in-progress --add-label in-review
```

## Prompt Logging

Skills automatically log prompts in issue comments:

```markdown
<details>
<summary>Prompt Log</summary>

**Stage**: planning
**Skill**: /itx-plan-create
**Timestamp**: 2026-04-04T10:30:00Z
**Model**: <model-id>

```prompt
<the prompt that triggered this action>
```

</details>
```

This enables:
- **Reproducibility**: Re-run the same prompt
- **Learning**: See what prompts led to what plans
- **Debugging**: Trace decisions to original intent

## FAQ

### How do I find issues to work on?

```bash
# Issues ready for execution
gh issue list --label ready

# All open issues
gh issue list

# Issues I created
gh issue list --author @me
```

### What if I discover a bug while working?

```
/itx-bug-new Found null pointer in host validation
```

This creates a separate tracked issue without derailing your current work.

### Can I skip the planning phase?

For trivial fixes, you can manually move an issue from `planning` to `ready`:

```bash
gh issue edit 42 --remove-label planning --add-label ready
```

### How do I update my PR after review feedback?

```bash
# Make fixes
git add -A
git commit -m "fix: address review feedback"
git push

# Re-request review
/itx-review-pr
```

## Demo Assets (`docs/demos/`)

Demo GIFs and their VHS tape sources live in `docs/demos/`. Both are committed (the `.tape` file is the source-of-truth used to regenerate the `.gif`).

**Size limits (enforced by `tests/test_demo_assets.py`):**

| Location | Max size |
|---|---|
| Docs GIFs | 3 MiB (3,145,728 bytes) |

If a GIF exceeds the cap, re-record with the `create-vhs` skill — raise `PlaybackSpeed`, lower `Framerate`, or trim trailing `Sleep` times. Do not commit oversized binaries to work around the test; they remain in git history forever.

Tape files must be portable: use `$(git rev-parse --show-toplevel)/.venv/bin/activate` (not absolute paths) so any contributor can re-record.
