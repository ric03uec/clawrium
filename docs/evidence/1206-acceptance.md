# #1206 acceptance record — two fixes carried from v26.12.5

## Criteria

| Criterion | Recorded check |
| --- | --- |
| `clawctl` removes a provider's last label | `scripts/verify-provider-update-cli.sh` (`make test-cli`): `provider edit --remove-label` down to none, then `labels == {}` over HTTP. `TestProviderEditRemovesLabels` (`make test-unit`): the emptied set is sent as `{}`. |
| Cleared from `clawctl`, no labels over HTTP and in the GUI, and the reverse | `tests/providers.browser.spec.ts` `@provider-1176` (`make test-ui`): cleared from `clawctl` and read over HTTP and in the GUI; cleared in the GUI and over HTTP and read with `clawctl`. `verify-provider-update-cli.sh`: cleared over HTTP and read with `clawctl`. |
| The failure at line 291 is reproduced or shown not to recur, its cause stated and fixed | "The restart failures" below. |

`--remove-label` follows `host edit`: flags apply in the order given, removing a
label the provider does not have succeeds and changes nothing, and a missing key
is refused. `--label` still replaces the whole set, so with both, removal applies
to the set `--label` gives. Provider labels are printed with format characters
escaped, in `clawctl` and in the GUI. Host and sandbox labels are unchanged.

## The restart failures

Both recorded failures are the same command in the same case, the interrupted
first install of `scripts/verify-sandbox-agents-api.sh`:
`"$harness" interrupt restart; sign_in`.

| Failure | Revision read | What was recorded |
| --- | --- | --- |
| Line 291, local, the finding of #1181 | `1d1bbdb7`, the `test-api` fix prepared at the time (cherry-picked as `457d410f`); line 291 is the same at `007335f8` | The line number only |
| Line 293, [hosted run of #1216](https://github.com/ric03uec/clawrium/actions/runs/51663844176/job/159699349485) | `9a333526` | `VERIFY_SANDBOX_AGENTS_API_ERROR line=293` |

At both revisions `interrupt restart` ran `docker compose kill` and
`docker compose up --wait` with their output discarded, and had no wait between
them.

### Reproduction

2026-12-24, on a scratch Compose project (server, database, model stand-in)
built from `77be9e58` plus the label change, then removed. A stand-in `docker`
on `PATH` made `compose kill server` return at once and send the signal 0.3 s
later. One run of each harness, each against a healthy server:

| `scripts/test-host.sh` | Result |
| --- | --- |
| Current, with the `docker wait` line removed | Failed: `interrupt restart: up failed (exit 1)`, `Running`, `Waiting`, `container …-server-1 exited (137)` |
| Current, unchanged | Restart succeeded; server healthy |
| As at `9a333526` | Failed with no output but the caller's `ERR` line; server exited 137 |

A first attempt at these three runs was started before the fixture build had
finished, with no database running, and is not used: the unchanged harness
failed there as `unhealthy`.

The first row is the error the issue's second comment reports from a local
browser run on 2026-12-24.

### Line 293, hosted

Cause: **likely, not proven**. The log has the `ERR` line and no `curl` error
beside it. Both `sign_in` functions run `curl -fsS`, which prints its error, so
the failing command was the kill or the `up`, whose output was discarded. The
third run above fails the same way. Not shown: that the kill returned early on
that runner, or which of the two commands failed. `up` failing for another
reason is not excluded.

### Line 291, original

Cause: **not reproducible from its record**. No output or log of that run was
kept, so which part of the line failed, the kill, the `up` or either sign-in, is
unknown. The same command fails as above when the kill returns early. That this
is what happened then is an inference from the shared command.

### Fix

[#1219](https://github.com/ric03uec/clawrium/pull/1219) (merge `c3132cad`),
already on `main`: the harness waits for the container to stop before `up`, and
prints what a failed step left behind. This change does not edit the harness.
The fault is in the test harness; no product fault was found.

Other places also kill the server and start it again without waiting for the
stop: `verify-host-operations.sh`, `verify-host-operations-cli.sh`,
`verify-host-enrollment-api.sh`, `verify-host-rotation-api.sh` and
`tests/live-http.browser.spec.ts`. No failure is recorded for them and they are
unchanged.

## Local tier runs

2026-12-24, each tier once, in this order.

| Tier | Revision | Result |
| --- | --- | --- |
| `make test-unit` | `f524d16b` | Passed |
| `make test-api` | `f524d16b` | Failed in the agents-on-hosts fixture at `verify-sandbox-agents-api.sh` line 573; the HTTPS steps and the other three fixtures passed |
| that fixture, once | `09c98de7` | Passed |
| `make test-cli` | `09c98de7` | Failed in the operations fixture at `verify-provider-update-cli.sh` line 83; the other fixtures and the client steps passed |
| that fixture, once | `89cdd441` | Passed |
| `make test-ui` | `89cdd441` | Passed |

**The `test-api` failure is not explained.** The check says that a removed
Claude Code agent left no file of its own on the host, and it printed only its
line, so what it found is not known. `09c98de7` makes it name the paths and
changes nothing it asserts. It passed on the one rerun. This change does not
touch agent install or removal.

**The `test-cli` failure was a fault in this change**, fixed in `89cdd441`:
`provider edit` decoded the reply into the value an earlier read had filled, so
a removed label was still printed although the server had removed it. The same
reuse could print old labels after `--credential` with `--label` before this
change.
