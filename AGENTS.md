# Clawrium agent guidance

This file records durable judgment calls from milestones v26.12.1 through
v26.12.3. Keep it
short: implementation contracts, schemas, and required commands belong in the
code, tests, and task-specific documentation instead.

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

5. **Review painted integration, not just component structure.** When changing
   application composition around the design system, inspect the rendered
   routes for scope, layout, and viewport effects; do not claim DOM or
   integrity results prove appearance. The targeted
   [#1101 visual acceptance comment](https://github.com/ric03uec/clawrium/issues/1101#issuecomment-7873379162)
   records the grid and inset corrections.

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

8. **Carry one operation identity across every client surface.** For a
   long-running action exposed through HTTP, `clawctl`, and the browser, use
   its durable operation ID to observe the same record and state transition;
   do not infer equivalence from row order, a fresh snapshot, or matching
   prose. The [#1120 cross-surface rerun](https://github.com/ric03uec/clawrium/issues/1120#issuecomment-7899906362)
   and [queue browser evidence](https://github.com/ric03uec/clawrium/issues/1120#issuecomment-7900850856)
   show why refresh and scheduling races otherwise misidentify operations.

9. **Make remote side effects recoverable from durable state.** Before an
   operation changes remote credentials, endpoints, or host artifacts, define
   how interruption, retry, and cleanup reconcile the durable record with the
   remote result. Verify the boundary with an independent connection or
   restart where the action can strand partial state. This follows the
   [#1123 rotation recovery evidence](https://github.com/ric03uec/clawrium/issues/1123#issuecomment-7904857518)
   and [#1124 deletion evidence](https://github.com/ric03uec/clawrium/issues/1124#issuecomment-7907077685).

10. **Synchronize parallel fixtures on observed state, and give each run its
    own resources.** Do not use sleeps or shared paths to order concurrent
    work: wait for the specific operation or readiness state, then trigger
    the next fault or assertion. Allocate fixture outputs and infrastructure
    per invocation so parallel checks cannot consume each other's state. The
    [#1120 hosted-race correction](https://github.com/ric03uec/clawrium/issues/1120#issuecomment-7900962355)
    and [barrier-based follow-up](https://github.com/ric03uec/clawrium/issues/1120#issuecomment-7901203660)
    distinguish an observed ordering from a timing assumption.
