# Issue 1097 layout and acceptance record

## Layout mapping

The read-only reference `/home/devashish/workspace/i7n/platform` separates
backend executable entry points (`backend/api/cmd`), registered application
boundaries (`backend/api/apps`), and reusable system code. This change follows
the same boundary in the reset repository:

| Reference boundary | Clawrium boundary |
| --- | --- |
| command entry point | `backend/client/cmd/clawctl` |
| application/client boundary | `backend/client/apps/clawctl` HTTP command handling |
| reusable client system state | `backend/client/system/config` |
| protected server application | `backend/kernel/apps/access` |

The reference repository was inspected read-only and was not modified.

## Acceptance matrix

| Criterion | Evidence |
| --- | --- |
| Native operator client | `make client-build` uses `CGO_ENABLED=0`; all four target builds were inspected. Linux amd64/arm64 are statically linked with `ldd` reporting no dynamic executable; macOS targets are cross-build-only evidence, not native runtime. |
| Server selection and local credentials | `server set`, atomic `0600` config, and config permission tests. |
| Status | `status` reads health plus protected `/api/auth/session`; it shows address, both versions, session state, and DB state. |
| Unauthenticated failure | `status` prints its diagnostics but exits nonzero with a sign-in hint for absent or invalid sessions. Setup/help/version remain bootstrap exceptions. |
| Unreachable server | All HTTP calls use a five-second client timeout and actionable address-specific error. |
| Password lifecycle | Existing access route preserves caller session and revokes other sessions; CLI sends only hidden/stdin values. |
| Fleet placeholders | `hosts`, `providers`, and `agents` report unavailable and exit 1. |
| Compatibility | Exact `YY.MM.patch` parsing is enforced; a different or malformed server version emits a warning while retaining status diagnostics. |

## Isolated runtime walkthrough

An isolated Docker Compose project, `clawrium-1097-459bc9cb`, used port
`18097`, separate volumes, and a separate test-only config directory. Its
resources were removed with its exact project name after the walkthrough.
No owner project resources, configuration, or port `8080` were read or
modified. Redacted command outcomes were:

```text
server set → exit 0
sign-in with wrong password → exit 1: invalid username or password
sign-in with correct password → exit 0
status → server/client 26.12.1; session signed in; database connected
second session + password change → first session retained; second status signed out
sign-out → exit 0
agents → exit 1: not available in 26.12.1
status without a session → diagnostic plus exit 1: run `clawctl sign-in`
status against 127.0.0.1:1 → exit 1: unreachable within 5s
```

Final isolated CLI transport run used Compose project `clawrium1097cli-final`,
port `18198`, and `/tmp/clawrium1097cli-final-config`; its redacted output is
`/tmp/clawrium1097cli-final.log`. It exercised wrong and correct sign-in,
authenticated status, password change, sign-out, signed-out status (exit 1),
and an unavailable fleet group (exit 1). The project and its exact volumes and
networks were removed at completion.

The complete isolated Compose verifier ran as project
`clawrium1096-1097composefinal` and exited 0 after all migration, auth,
PostgreSQL serialization, key, and outage checks; its retained terminal handle
was `term_cdcf78fc-4292-4690-89ab-b65aaa67d52d`.

## Static client build evidence

Tested executable source: `c834061ab8c0281fb8353bce933c9b06280b954f`.
The successor evidence-only commit changes no executable source. Commands and
redacted captured output are retained in `/tmp/1097-static-crossbuild.log`:

| Target | Output path | `file` / dependency evidence |
| --- | --- | --- |
| Linux amd64 | `/tmp/clawctl-linux-amd64` | ELF x86-64, statically linked; `ldd`: `not a dynamic executable` |
| Linux arm64 | `/tmp/clawctl-linux-arm64` | ELF ARM aarch64, statically linked; `ldd`: `not a dynamic executable` |
| macOS amd64 | `/tmp/clawctl-darwin-amd64` | Mach-O x86_64 cross-build only |
| macOS arm64 | `/tmp/clawctl-darwin-arm64` | Mach-O arm64 cross-build only |

Every command was `CGO_ENABLED=0 GOOS=<target-os> GOARCH=<target-arch> go
build -o <output-path> ./backend/client/cmd/clawctl`, exit 0. The native Linux
static binary was exercised by `TestCLIAuthenticationAndStatusRegressions`
against an `httptest` transport; that executable-level test passed and includes
stale-cookie, expired, unavailable, malformed-response, and version-warning
cases.

`docs/evidence/1097-compose-final.log` is the unmodified retained terminal
transcript from the already-passed verifier, including all eleven PostgreSQL
subtests visible in its retained window and `COMPOSE_EXIT=0`; its header
truthfully records that the terminal's earlier scrollback was unavailable when
captured.

## Review attestation

No `.claude/itx-config.json` is present, so automated review is not enabled.
Manual review covered the final range's static CGO-disabled build contract,
URL validation, redirect suppression, finite timeouts, private atomic
credential persistence, no password arguments/output, actual server-side
session validation, stale-cookie sign-in rejection, honest status failures,
version warnings, and session revocation semantics.
