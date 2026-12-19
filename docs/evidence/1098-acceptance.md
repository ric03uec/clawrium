# #1098 acceptance ledger

Tested source: `46f93d52684a257fe030326a5317720accf4b639` on `feat/1098-server-gui`, based on `84e9df3af2016ded6f653516831d0b4e47163fde`.

| Criterion | Evidence | Status |
| --- | --- | --- |
| One server serves GUI | `gui.TestEmbeddedProductionExportContainsRealClientAssets`, `TestStaticHandlerRoutesAndHead`, and `make test` (which rebuilds the ignored export first). | unit/build covered |
| Unauthenticated pages redirect | `TestStaticHandlerRoutesAndHead` covers sign-in slash forms, assets, MIME, HEAD, API/traversal fallback; access tests cover auth redirects/JSON. | unit covered |
| Shell and empty fleet pages | `tests/preview.dom.test.tsx` and `tests/auth-interactions.dom.test.tsx`. | DOM covered; painted-browser check remains owner-only |
| Settings | DOM tests cover live health load/error and safe password request/result handling. | DOM covered; isolated full-stack GUI flow not yet claimed |
| Logout/session revocation | DOM tests cover logout failure/duplicate guard; access suite covers server-side revocation. | split-layer covered; isolated full-stack GUI flow not yet claimed |
| Shared account with clawctl | No completed cross-client production run. | not claimed |

The final isolated Compose verifier at this source exited `1`; raw output and exit are [`1098-compose-final.log`](1098-compose-final.log) and [`1098-compose-final.exit`](1098-compose-final.exit). It reached lifecycle/auth checks but failed `TestPostgresAccountSerialization/old_password_sign-in_cannot_survive_a_queued_reset`; its owned `clawrium1096-1098final46f93d52` containers, volumes, and networks were removed. This is a blocker, not a passing claim.

## Security review

The browser forms use same-origin JSON requests and omit credentials from URLs. The server accepts only `application/json` (including legal media-type parameters), rejects browser `Sec-Fetch-Site: cross-site` state changes, retains JSON API error responses, and uses redirects only for non-API documents. The static handler applies `no-store` to HTML and explicit MIME types with `nosniff`; public assets are limited to `_next`, favicon, and sign-in.

## Review attestation

No configured external review transport was available. Manual source review performed for the static routing/auth boundary, credential handling, cache policy, and generated-artifact pipeline; owner painted-browser hand check remains required after merge.
