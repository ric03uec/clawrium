Implements #1098's embedded static GUI on the Go server: sign-in, protected shell/placeholders, live Settings password change, logout, and the built `clawctl` client sharing the same account/session API.

Validation completed on production source `cffe0276cb64f55464cb8b1d0b033cb6071d6816`:

- Historical full isolated Compose verifier: `docs/evidence/1098-compose-c417404a.log` (exit 0). This follow-up adds verifier/harness tests and Docker context exclusions, so it does not claim literal Docker-context equality; final scoped evidence is recorded separately.
- `scripts/verify-gui-integration.sh`: isolated loopback-only Compose run, Go-served `/sign-in` assets/MIME, auth/API boundary, shell/placeholders, Settings health, logout/revocation, restart continuity, and cleanup. Its sanitized record is `docs/evidence/1098-gui-cffe0276.log` (exit 0).
- The harness executes exported SignIn and Settings handlers through a test-only fetch/cookie bridge to real HTTP, then proves GUI→clawctl→GUI password interoperability using a freshly built client.
- `TestPostgresAccountSerialization` ran against isolated Postgres ten times (`-count=10`) with unchanged security assertions.

The component bridge is a nonvisual JSDOM integration test; it is not a pixel/rendering claim. After merge, the owner should open the deployed loopback server in a native browser, sign in, visit Hosts/Agents/Providers/Integrations/Settings/Catalogue, change the password, sign out, and confirm the prior session no longer works. Keep this PR Draft for coordinator review; no closing keyword is included.

Final follow-up code SHA: `fccf0d3e6e3fc2e5871dbc060f433cc1a3b52dc7`. Its distinct sanitized GUI/CLI acceptance artifact is `docs/evidence/1098-gui-fccf0d3e-final-fccf0d3e-1797712300.log` with exit `0`; it adds fail-closed verifier ownership fixtures, stale-context proof, uncached auth checks, and actual exported GUI handler coverage. The only remaining validation is the owner’s native painted-browser hand check.

The settled verifier source `aadf4a68db7ff52f8ed559d676ce353910eefbc5` also has a fresh full isolated Compose result: `docs/evidence/1098-compose-aadf4a68.log` (exit `0`). Its host gates passed (`npm` lint/build/audit, `make` test/lint/build, immutable bundle verification, and bounded collision/context fixtures); the PR remains Draft and the only remaining validation is the owner’s native painted-browser hand check.
