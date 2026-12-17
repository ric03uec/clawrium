## Issue Creation

**Stage**: issue-creation
**Skill**: /itx-issue-new
**Timestamp**: 2026-12-17T05:05:50Z
**Model**: openai/gpt-6.2-sol

```prompt
add a new issue in the current milestone to add itx.yaml to the project. this yaml will define the baseline of how the workorders will be created
```

**Output**: Filed [Clawrium #1090](https://github.com/ric03uec/clawrium/issues/1090) under v26.11.0 to define a shared workorder baseline in the repository root `itx.yaml`.

## Workorder Baseline Defaults and ATX Review

**Stage**: issue-update
**Skill**: /itx-issue-update
**Timestamp**: 2026-12-17T05:12:21Z
**Model**: openai/gpt-6.2-sol

```prompt
retry count shuld be 3. judge turns should be 20. task retry count is 3. on success is run atx review if the atx cli is available. try with atx mcp first adn then atx cli. if atx review is >=3, commit and send a pr.
```

**Output**: [Recorded in #1090](https://github.com/ric03uec/clawrium/issues/1090#issuecomment-7795925139): three execution retries, 20 judge turns, three task retries, and an MCP-first ATX review with CLI fallback and a 3/5 minimum to commit and open a PR. ITX's Pi launcher currently disables MCP, so it uses the CLI fallback.

## Implementation Plan

1. Commit a root project template using the proven Herdr App/Pi and Codex
   settings, the agreed budgets, and shared task instructions. Keep the
   workorder identity, base commit, and both `exec` fields per workorder.
2. Run review before delivery commits. Use MCP when exposed and the stateless
   CLI otherwise. Capture the rating and reviewed commit for publication after
   ITX's final judge accepts the work. Publish one PR for a multi-task workorder.
3. Document setup, authoring, validation, and the PR threshold in
   `CONTRIBUTING.md`; record the new workflow in `CHANGELOG.md`.
4. Scaffold a workorder from a clean copy of the committed template, check
   inheritance and base identity, fill both `exec` fields, and run ITX
   validation without executing a workorder.

## Publication

**Stage**: publication
**Skill**: direct
**Timestamp**: 2026-12-17T05:15:33Z
**Model**: openai/gpt-6.2-sol

```prompt
great. now commit these changes (alongwith plan) in the a new pr and merge the pr and pull latest main. do not run atx on this
```

**Output**: Include the template and this plan in the issue PR. The maintainer
explicitly waived ATX for this PR; the template still defines the review policy
for future workorders.
