# Clawrium agent guidance

Keep this file focused on judgment calls. Implementation contracts, schemas,
and required commands belong in code, tests, or task-specific documentation.

## Hosted CI

Keep intermediate commits and handoffs between workers local. Never trigger
hosted CI for a partial issue or individual subtask, including through a
branch push, early PR, manual dispatch, or rerun. Integrate the full issue,
run the relevant checks locally, then push the complete revision once for PR
validation. If hosted checks fail, diagnose and batch corrections locally.
Required checks on the merged revision still run on main.

## Evidence-aware delivery

1. **Prove the operator surface that changed.** When changing an operator
   walkthrough, a CLI flow, or a browser UI, exercise the literal surface a
   person uses (including interactive terminal behavior or a painted browser
   check when relevant). API, static, DOM, or cross-build evidence can support
   that result but must not be presented as a substitute. This follows the
   [#1102 acceptance comment](https://github.com/ric03uec/clawrium/issues/1102#issuecomment-7880487407)
   and [#1098 browser check](https://github.com/ric03uec/clawrium/issues/1098#issuecomment-7874548903).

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

5. **Compare rendered screens with the approved design.** Check populated
   screens at desktop and narrow widths, including dialogs. Give the
   maintainer the reference and matching captures when the issue calls for
   visual review. [#1101 visual acceptance](https://github.com/ric03uec/clawrium/issues/1101#issuecomment-7873379162),
   [#1137 desktop and mobile comparison](https://github.com/ric03uec/clawrium/pull/1137).

6. **Name the trust boundary of every release or deployment claim.** When
   reporting portability, TLS, or release validation, separately label native
   execution, cross-build/checksum evidence, private-issuer testing, and
   public browser/default-trust evidence. Do not infer public trust from an
   isolated local run. This comes from the
   [#1099 publication record](https://github.com/ric03uec/clawrium/issues/1099#issuecomment-7875721289)
   and [#1100 review](https://github.com/ric03uec/clawrium/pull/1114#pullrequestreview-6427068449).

7. **Treat an owner runtime as off-limits unless the task explicitly scopes an
   action.** When validation needs local infrastructure, use uniquely owned,
   isolated resources; verify ownership before cleanup, and do not read or
   alter the owner's configuration, data, credentials, or releases. This was
   reinforced by the [#1096 owner-runtime record](https://github.com/ric03uec/clawrium/issues/1096#issuecomment-7860493319),
   [#1098 isolated-check record](https://github.com/ric03uec/clawrium/issues/1098#issuecomment-7874548903),
   and [#1100 local-only record](https://github.com/ric03uec/clawrium/issues/1100#issuecomment-7878635170).

8. **Follow the same operation across clients.** When HTTP, `clawctl`,
   and the browser can all start a workflow, capture the operation ID where
   it starts. Match that ID while running and after completion in each
   client. Row order and similar log text can identify the wrong operation.
   [#1120 cross-client rerun](https://github.com/ric03uec/clawrium/issues/1120#issuecomment-7899906362).

9. **Plan for an interrupted remote change.** Before rotating credentials,
   moving a host, or removing access, identify what can survive a failure
   on the server and on the host. Interrupt the workflow at that point,
   retry it, and verify the result independently, including access that
   should still work. [#1123 rotation recovery](https://github.com/ric03uec/clawrium/issues/1123#issuecomment-7904857518),
   [#1124 deletion and restart](https://github.com/ric03uec/clawrium/issues/1124#issuecomment-7907077685).

10. **Wait for the state a concurrent test depends on.** Observe the target
    operation or readiness signal before triggering the next failure or
    asserting queue order. Give parallel runs separate mutable fixtures and
    output paths. [#1120 hosted fixture race](https://github.com/ric03uec/clawrium/issues/1120#issuecomment-7900962355),
    [#1132 scheduler test correction](https://github.com/ric03uec/clawrium/pull/1132).
