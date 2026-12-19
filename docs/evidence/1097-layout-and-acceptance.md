# Issue 1097 layout and acceptance record

## Layout mapping

The read-only reference `/home/devashish/workspace/i7n/platform` separates
backend executable entry points (`backend/api/cmd`), registered application
boundaries (`backend/api/apps`), and reusable system code. This change follows
the same boundary in the reset repository:

| Reference boundary | Clawrium boundary |
| --- | --- |
| command entry point | `backend/client/cmd/clawctl` |
| application/client boundary | `backend/client/cmd/clawctl` HTTP command handling |
| reusable client system state | `backend/client/system/config` |
| protected server application | `backend/kernel/apps/access` |

The reference repository was inspected read-only and was not modified.

## Acceptance matrix

| Criterion | Evidence |
| --- | --- |
| Native operator client | Go source only; `go build` and Linux amd64/arm64 plus macOS amd64/arm64 cross-build commands run. Cross-build proves compilation, not native runtime. |
| Server selection and local credentials | `server set`, atomic `0600` config, and config permission tests. |
| Status | `status` reads health plus protected `/api/auth/session`; it shows address, both versions, session state, and DB state. |
| Unauthenticated failure | Protected commands exit nonzero with a sign-in hint. Setup/status/help/version are documented exceptions needed to establish a session. |
| Unreachable server | All HTTP calls use a five-second client timeout and actionable address-specific error. |
| Password lifecycle | Existing access route preserves caller session and revokes other sessions; CLI sends only hidden/stdin values. |
| Fleet placeholders | `hosts`, `providers`, and `agents` report unavailable and exit 1. |
| Compatibility | The explicit `YY.MM` rule is tested by status behavior in the recorded walkthrough. |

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
status against 127.0.0.1:1 → exit 1: unreachable within 5s
```

## Review attestation

No `.claude/itx-config.json` is present, so automated review is not enabled.
Manual review covered URL validation, redirect suppression, finite timeouts,
private atomic credential persistence, no password arguments/output, actual
server-side session validation, and session revocation semantics.
