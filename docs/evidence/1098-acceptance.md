# #1098 acceptance ledger

Tested source: `a6f83681` on `feat/1098-server-gui`, based on `84e9df3af2016ded6f653516831d0b4e47163fde`.

| Criterion | Evidence | Status |
| --- | --- | --- |
| One server serves GUI | `make build` runs `npm run build`, copies the export into the Go embed tree, then builds the kernel; Docker follows the same flow. | automated build passed |
| Unauthenticated pages redirect | `access.TestHealthIsOnlyUnauthenticatedRoute` checks page redirect and API JSON boundary. | automated unit passed |
| Shell and empty fleet pages | DOM composition test covers shell navigation and “not available yet” placeholders. | automated DOM passed |
| Settings | DOM test covers password controls; `/healthz` is fetched for live version/database. | automated DOM passed |
| Logout/session revocation | Existing access integration behavior remains covered by access tests. | automated unit passed |
| Shared account with clawctl | Existing client/access contract tests cover the shared HTTP routes. | automated unit passed |

The isolated Compose verifier completed with `compose acceptance checks passed`; its raw redacted output is [`1098-compose-verify.log`](1098-compose-verify.log). It owned and removed project `clawrium1096-1b4bcd03c0ceacf7d6cd5ae917ac42d3` resources.

## Security review

The browser forms use same-origin JSON requests and omit credentials from URLs. The server accepts only `application/json` (including legal media-type parameters), rejects browser `Sec-Fetch-Site: cross-site` state changes, retains JSON API error responses, and uses redirects only for non-API documents. The static handler applies `no-store` to HTML and explicit MIME types with `nosniff`; public assets are limited to `_next`, favicon, and sign-in.

## Review attestation

No configured external review transport was available. Manual source review performed for the static routing/auth boundary, credential handling, cache policy, and generated-artifact pipeline; owner painted-browser hand check remains required after merge.
