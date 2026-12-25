# Clawrium agent guidance

Keep this file focused on judgment calls. Implementation contracts, schemas,
and required commands belong in code, tests, or task-specific documentation.
Provider, agent and sandbox tests use the [shared fixtures](docs/testing.md).

## Hosted CI

Keep intermediate commits and handoffs between workers local. Never trigger
hosted CI for a partial issue or individual subtask, including through a
branch push, early PR, manual dispatch, or rerun. One integrator collects the
full issue, runs each required tier once locally, then pushes the complete
revision once for PR validation. At the first failed hosted run, report the
failing job, error line and proposed fix to the owner or coordinator, and wait;
do not push again on your own.
[Owner’s CI instruction](https://github.com/ric03uec/clawrium/commit/bf7dbe5b),
[four hosted runs for one issue](https://github.com/ric03uec/clawrium/pull/1185).

Tests run only on pull requests. Do not add a post-merge run, a suite wall-time
check or a failing step-time budget unless the owner asks.
[Post-merge run and suite budget removed](https://github.com/ric03uec/clawrium/pull/1185),
[step budget made a warning](https://github.com/ric03uec/clawrium/pull/1191).

When a check fails, read its log, fix the cause and rerun that test once. Do not
use repetition loops or stress runs to prove the fix. When a local failure's log
does not show the cause, rerun it once, record it as unexplained, and make the
check print what it saw.
[Proof far larger than its test-script fix](https://github.com/ric03uec/clawrium/pull/1183),
[leftover check that named nothing](https://github.com/ric03uec/clawrium/pull/1222),
[enrollment failure with no cause](https://github.com/ric03uec/clawrium/pull/1227).

## Binary files

Never commit screenshots, images, videos or any other binary file. Keep review
captures as test output or workflow artifacts. There are two exceptions: the
logos the application displays (`public/clawrium-logo.png` and the files in
`public/agents`), and the design-system bundle's own font files in
`src/design-system/fonts`, which keep the licence texts the bundle supplies.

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
   surface. When a criterion names a tier that cannot show it, such as stored
   data in the database-less `make test-unit`, prove it in the tier that can and
   say so in the pull request ([database contracts](https://github.com/ric03uec/clawrium/pull/1230)).
   The [PR #1114 review](https://github.com/ric03uec/clawrium/pull/1114#pullrequestreview-6427068449)
   and [#1098 acceptance comment](https://github.com/ric03uec/clawrium/issues/1098#issuecomment-7874548903)
   distinguish historical failures, source ranges, and nonvisual coverage.

3. **Keep credentials out of command arguments and durable artifacts.** When
   authoring operator instructions, scripts, or validation evidence, use the
   product's interactive/stdin or private-file paths; never put a real secret
   in argv, generated reports, Docker build inputs, or review text. At a secret
   prompt, turn terminal echo off before printing the prompt
   ([key echoed to output](https://github.com/ric03uec/clawrium/pull/1185)). The
   other sources are the [#1096 access follow-up](https://github.com/ric03uec/clawrium/issues/1096#issuecomment-7860493319)
   and [PR #1107](https://github.com/ric03uec/clawrium/pull/1107).

4. **Preserve the declared client/server ownership boundary.** When adding a
   capability, put HTTP behavior in the kernel app boundary and keep `clawctl`
   as a client; do not turn a client convenience path into direct server-state
   or host control. Confirm the boundary before adding a cross-layer shortcut.
   This is the architectural lesson from [#1095 / PR #1105](https://github.com/ric03uec/clawrium/pull/1105)
   and [#1097 / PR #1108](https://github.com/ric03uec/clawrium/pull/1108).

5. **Compare rendered screens with the approved design.** Wait for navigation and dialog
   transitions to settle. Open the review captures, kept as test output or
   workflow artifacts, beside the reference. Verify the populated screen and usable controls at both widths.
   If the repository has no approved design for a screen, say so and leave that
   comparison to the maintainer ([#1179](https://github.com/ric03uec/clawrium/pull/1191)).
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
   fixtures. Other work shares the Docker daemon: remove only Compose projects,
   containers, networks and volumes that you have confirmed your own run
   created. When the address pool is exhausted, set
   `CLAWRIUM_API_NETWORK_PREFIX` or `CLAWRIUM_CLI_NETWORK_PREFIX`, or rerun a
   failed UI shard alone (`make test-ui-hosts-*`); if that is not enough, use an
   isolated daemon.
   [Runtime ownership](https://github.com/ric03uec/clawrium/issues/1096#issuecomment-7860493319),
   [network prefixes](https://github.com/ric03uec/clawrium/pull/1191),
   [shards run alone](https://github.com/ric03uec/clawrium/pull/1182).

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
    a failure. Give parallel cases separate mutable fixtures and outputs; a
    second browser worker must not share a server that another case restarts.
    Measure end-to-end fixture times before splitting independent work. Verify
    any state passed between cases. After `docker compose kill`, `docker wait`
    for the container to stop before `up`, or `up --wait` can see it running and
    fail with exit 137.
    [Queue timing](https://github.com/ric03uec/clawrium/issues/1120#issuecomment-7900962355),
    [suite timing and fixture split](https://github.com/ric03uec/clawrium/pull/1165),
    [restart under a second worker](https://github.com/ric03uec/clawrium/pull/1185),
    [restart before the stop](https://github.com/ric03uec/clawrium/pull/1219),
    [the same in another verifier](https://github.com/ric03uec/clawrium/pull/1228).

11. **Review what the operator confirmed.** For an action affecting multiple
    resources, test what happens when another client changes the target or
    its membership while confirmation is open. Show the revised scope and
    require a fresh decision before acting on it.
    [Stale deletion inventory](https://github.com/ric03uec/clawrium/pull/1164).

12. **Make a failed check explain itself.** When a test or verifier asserts, print
    the underlying error or the differing values to the job log. A file left on
    the runner or a generic message cannot be diagnosed.
    [TLS key check](https://github.com/ric03uec/clawrium/pull/1189),
    [history route](https://github.com/ric03uec/clawrium/pull/1190),
    [host comparison](https://github.com/ric03uec/clawrium/pull/1191).

13. **Capture output before matching it under `pipefail`.** In a shell verifier,
    `command | grep -q` can turn a match into a failure, or a negated match into
    a false pass, when the writer takes SIGPIPE.
    [Red main after a green PR](https://github.com/ric03uec/clawrium/pull/1183).

14. **Carry deferred acceptance explicitly.** When an issue cannot show a
    criterion because a later issue delivers what it needs, name it in that
    later issue's criteria and in both pull requests.
    [Removal not yet observable](https://github.com/ric03uec/clawrium/pull/1189),
    [shown once delivery existed](https://github.com/ric03uec/clawrium/pull/1190).

15. **Neutralize format characters in operator-entered text.** Rejecting control
    characters (Unicode `Cc`) leaves format characters (`Cf`), including bidi
    controls such as U+202E. Neutralize them wherever a name or label is printed,
    and test with one that holds such a character. Do not start refusing them at
    input unless the issue asks.
    [#1178 review finding](https://github.com/ric03uec/clawrium/pull/1190),
    [provider labels](https://github.com/ric03uec/clawrium/pull/1222).

16. **Assert only what the behaviour controls.** A check for "nothing answers"
    or "nothing changed" must accept every way that outcome appears, such as a
    reset as well as a refusal, and leave out values the system changes on its
    own, such as disk block totals.
    [TLS key check](https://github.com/ric03uec/clawrium/pull/1189),
    [host comparison](https://github.com/ric03uec/clawrium/pull/1191).
    Take what is expected from the criterion, then check it against a real run
    before the full tier: an empty field may be omitted and one action may record
    two entries. Run a changed verifier or spec on its own before its full tier.
    [Omitted reason and extra record](https://github.com/ric03uec/clawrium/pull/1230),
    [running record](https://github.com/ric03uec/clawrium/pull/1231).

17. **Run a third-party agent program to learn what it does.** Before relying on
    where it saves a setting, what it leaves behind or how many requests it
    makes, run the pinned version; Codex, Pi and Claude Code differ. When a
    script or an agent runs one unattended, give it `</dev/null`: it may wait on
    standard input.
    [Retries on a refused key](https://github.com/ric03uec/clawrium/pull/1221),
    [leftovers and a hung `pi --print`](https://github.com/ric03uec/clawrium/pull/1223),
    [saved model per program](https://github.com/ric03uec/clawrium/pull/1232).

18. **Raise both schema numbers with a migration:** `schemaVersion` in
    `backend/kernel/cmd/clawrium-server/main.go` and `KERNEL_SCHEMA_VERSION` in
    `Dockerfile`. The image is built with the Dockerfile's number, and no
    pull-request check compares the two; only `make test-release` does.
    [Migration not run](https://github.com/ric03uec/clawrium/pull/1221).
