# #1098 acceptance ledger

Historical production evidence below remains retained as recorded. This follow-up changes verifier, harness, tests, and Docker context rules, so it does **not** claim literal Docker-context equality with that run; the final follow-up evidence records the exact code SHA and scoped build/runtime inputs.

| Criterion | Evidence | Status |
| --- | --- | --- |
| One Go server serves GUI | [`1098-gui-cffe0276.log`](1098-gui-cffe0276.log), exit [`0`](1098-gui-cffe0276.exit): `/sign-in` and `/sign-in/`, referenced client JS/font MIME, and the running container command `/usr/local/bin/clawrium-server`. | live covered |
| Unauthenticated boundary | Same harness checks root plus Hosts, Agents, Providers, Integrations, Settings, Catalogue redirects; API session and unknown API stay JSON `401`. | live covered |
| Shell and empty fleet pages | Authenticated HTTP checks cover the shell and all four “not available yet” fleet routes; existing DOM composition tests remain nonvisual. | live + DOM covered |
| Settings | `tests/live-http.dom.test.tsx` runs the exported SignIn and Settings handlers with a test-only real-fetch/cookie bridge to the isolated server; it verifies live health and actual password mutation. | live component/HTTP covered |
| Logout/session revocation | Harness executes the exported shell logout handler, confirms browser-cookie clearance, then sends its captured old cookie to real HTTP and requires uncached `401`. | live covered |
| Shared account with clawctl | GUI component password change makes the old credential fail; built `clawctl` signs in, changes it again over the same server, then GUI sign-in accepts its new credential and rejects its old credential. | live covered |

The full source-equivalent Compose verifier passed at `c417404af5f3dc7e8248878b39d21a3c99eabcb6`; its retained log and exit are [`1098-compose-c417404a.log`](1098-compose-c417404a.log) and [`1098-compose-c417404a.exit`](1098-compose-c417404a.exit). The focused live harness additionally ran `TestPostgresAccountSerialization` against real isolated Postgres ten times (`-count=10`, 22.792s) with its security assertions unchanged, before recreating the owned stack for GUI state.

The harness uses only a loopback port (`18098` in the recorded run), leaves Postgres without a host port, restarts the server to confirm stable service version and database availability, and prints cleanup PASS only after Docker inventories prove its named containers, volumes, and networks are absent. It intentionally records no credentials, cookies, DSNs, or key bytes. JSDOM cannot paint pixels and emits its standard unsupported-navigation diagnostic after successful navigation attempts; the test asserts actual handler requests and cookie/session results, not painted navigation. Native visual/layout and interaction hand checking remains the post-merge owner step.

## Security review

The browser forms use same-origin JSON requests and omit credentials from URLs. The server accepts only `application/json` (including legal media-type parameters), rejects browser `Sec-Fetch-Site: cross-site` state changes, retains JSON API error responses, and uses redirects only for non-API documents. The static handler applies `no-store` to HTML and explicit MIME types with `nosniff`; public assets are limited to `_next`, favicon, and sign-in.

## Review attestation

No configured external review transport was available. Manual source review performed for the static routing/auth boundary, credential handling, cache policy, and generated-artifact pipeline; owner painted-browser hand check remains required after merge.
