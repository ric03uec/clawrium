# Clawrium agent guidance

Keep this file focused on judgment calls. Implementation contracts, schemas,
and required commands belong in code, tests, or task-specific documentation.
Provider, agent and sandbox tests use the [shared fixtures](docs/testing.md).

## Hosted CI

Keep intermediate commits and handoffs between workers local. Never trigger
hosted CI for a partial issue or individual subtask, including through a
branch push, early PR, manual dispatch, or rerun. One integrator collects the
full issue, runs the relevant checks locally, then pushes the complete
revision once for PR validation. If hosted checks fail, diagnose and batch corrections locally.
Tests run only when a pull request is opened or updated, not again after merge.
[Owner’s CI instruction](https://github.com/ric03uec/clawrium/commit/bf7dbe5b)

## Evidence-aware delivery

1. **Prove the operator surface that changed.** Exercise the interactive CLI or
   painted browser through normal setup. A preconfigured account can hide
   missing enrollment privileges. Test clean-machine walkthroughs on the
   documented OS with its normal service manager.
   [Operator-surface evidence](https://github.com/ric03uec/clawrium/issues/1102#issuecomment-7880487407),
   [install fixture correction](https://github.com/ric03uec/clawrium/pull/1162),
   [Ubuntu walkthrough](https://github.com/ric03uec/clawrium/pull/1168).

2. **Keep validation evidence chronological and scoped.** When a test,
   verifier, or evidence capture fails, preserve the original outcome and say
   exactly what later fix, source revision, and rerun establish. Do not replace
   a failure with a cleaner success record or extend a claim beyond the tested
   surface. The [PR #1114 review](https://github.com/ric03uec/clawrium/pull/1114#pullrequestreview-6427068449)
   and [#1098 acceptance comment](https://github.com/ric03uec/clawrium/issues/1098#issuecomment-7874548903)
   distinguish historical failures, source ranges, and nonvisual coverage.

3. **Keep credentials out of command arguments and durable artifacts.** When
   authoring operator instructions, scripts, or validation evidence, use the
   product's interactive/stdin or private-file paths; never put a real secret
   in argv, generated reports, Docker build inputs, or review text. The
   sources are the [#1096 access follow-up](https://github.com/ric03uec/clawrium/issues/1096#issuecomment-7860493319)
   and [PR #1107](https://github.com/ric03uec/clawrium/pull/1107).

4. **Preserve the declared client/server ownership boundary.** When adding a
   capability, put HTTP behavior in the kernel app boundary and keep `clawctl`
   as a client; do not turn a client convenience path into direct server-state
   or host control. Confirm the boundary before adding a cross-layer shortcut.
   This is the architectural lesson from [#1095 / PR #1105](https://github.com/ric03uec/clawrium/pull/1105)
   and [#1097 / PR #1108](https://github.com/ric03uec/clawrium/pull/1108).

5. **Compare rendered screens with the approved design.** Wait for navigation and dialog
   transitions to settle. Open the captures linked for review beside the
   reference. Verify the populated screen and usable controls at both widths.
   [Narrow install controls](https://github.com/ric03uec/clawrium/pull/1162),
   [host-page capture correction in PR #1167](https://github.com/ric03uec/clawrium/pull/1167/commits/4dea9025d14ad3ca642eec1cc1aa3077039d0682).

6. **Name the trust boundary of every release or deployment claim.** When
   reporting portability, TLS, or release validation, separately label native
   execution, cross-build/checksum evidence, private-issuer testing, and
   public browser/default-trust evidence. Do not infer public trust from an
   isolated local run. This comes from the
   [#1099 publication record](https://github.com/ric03uec/clawrium/issues/1099#issuecomment-7875721289)
   and [#1100 review](https://github.com/ric03uec/clawrium/pull/1114#pullrequestreview-6427068449).

7. **Treat an owner runtime as off-limits unless the task explicitly scopes an
   action.** Keep owner configuration, data, credentials and releases outside
   fixtures. Verify ownership before cleanup. Move tests to an isolated
   daemon when shared Docker networks are exhausted.
   [Runtime ownership](https://github.com/ric03uec/clawrium/issues/1096#issuecomment-7860493319),
   [exhausted shared network pool](https://github.com/ric03uec/clawrium/pull/1161).

8. **Follow the same operation across clients.** When HTTP, `clawctl`,
   and the browser can all start a workflow, capture the operation ID where
   it starts. Match that ID while running and after completion in each
   client. Row order and similar log text can identify the wrong operation.
   [#1120 cross-client rerun](https://github.com/ric03uec/clawrium/issues/1120#issuecomment-7899906362).

9. **Plan for an interrupted remote change.** Identify what each host may have
   applied before the server records completion. If another edit can arrive
   before recovery, exercise it in that interval. Verify which old credentials
   are still needed and which unrelated access must survive the retry.
   [Rotation recovery](https://github.com/ric03uec/clawrium/issues/1123#issuecomment-7904857518),
   [sync interrupted between key generations](https://github.com/ric03uec/clawrium/pull/1163).

10. **Wait for the state a concurrent test depends on.** Observe readiness before inducing
    a failure. Give parallel cases separate mutable fixtures and outputs. A step
    over its time budget warns and does not fail. Measure end-to-end fixture times
    before splitting independent work. Verify any state passed between cases. [Queue timing](https://github.com/ric03uec/clawrium/issues/1120#issuecomment-7900962355),
    [suite timing and fixture split](https://github.com/ric03uec/clawrium/pull/1165).

11. **Review what the operator confirmed.** For an action affecting multiple
    resources, test what happens when another client changes the target or
    its membership while confirmation is open. Show the revised scope and
    require a fresh decision before acting on it.
    [Stale deletion inventory](https://github.com/ric03uec/clawrium/pull/1164).
