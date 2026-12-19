# #1101 acceptance evidence

| Acceptance criterion | Evidence and outcome |
| --- | --- |
| 1. Immutable bundle | `npm run verify:bundle` exited 0. It anchors `MANIFEST.sha256` to `a94649eee3cb4cfb579751f42a67c989ab919fafec0fc196bb033ab2e66bc84a`, validates 48 unique safe entries and the exact inventory. |
| 2. Tamper resistance | The same command creates an isolated `/tmp/clawrium-bundle-*` copy and proves changed-file, missing-file, and altered-manifest fixtures exit through rejection paths; it does not mutate the real bundle. |
| 3. Provenance and boundary | [design-system-provenance.md](../design-system-provenance.md) records `ui-bundle/v26.12.1` / `b1668f0cfdf351ffc72c4569ab7a130954a1f859`, upstream `c569bd30d99c5eb9feb88eaafce09e34842ea035`, and the app/vendor/script boundary. Platform layout was read-only compared: this checkout maps route composition to `src/app`, with immutable shared UI in `src/design-system`, rather than importing platform runtime concerns. |
| 4. Catalogue coverage | `/catalogue` imports a rendered case for every 37 registry primitives (7 base, 28 design-system, 2 data), including the openable dialog, tabs, table, and chart. Build emitted the catalogue route successfully. |
| 5. Visual shell and routes | Shared `PreviewShell` uses original `AppShell` and `Brand`; `/hosts`, `/agents`, `/providers`, `/integrations`, and `/settings` are distinct non-functional preview surfaces. `/sign-in` uses original `AuthCard` and names only the administrator. |
| 6. Tracking enforcement | `npm run verify:tracking` exited 0 after TypeScript AST inspection of every `src/app/**/*.tsx` consumer. It enforces three kebab-case segments for tracked imported primitives while explicitly excluding upstream structural parts; missing and invalid fixtures both demonstrably fail in child processes. |
| 7. Tooling gates | `npm run lint`, `npm run typecheck`, `npm test`, and `npm run build` each exited 0. ESLint 9 has a checked-in flat config; the production build generated all nine preview routes. |
| 8. Preview and interaction transport | A supervised loopback preview is running at `http://127.0.0.1:31801` (PID recorded in `/tmp/clawrium-1101-preview/pid`); post-start curl returned 200 for `/catalogue` and `/settings`. This is transport/readiness evidence only, not a visual assertion. |
| 9. Review attestation | Self-review ran `git diff --check` with exit 0 and reconfirmed bundle verifier output. Browser automation remained unavailable on this worker, so no screenshot or visual-equivalence claim is made. |

No independent owner-supplied upstream catalogue/screenshot baseline was present and private upstream was not fetched. Maintainer hand check: open the live preview, compare `/catalogue` with the owner baseline, then open the dialog, switch tabs, search/sort the data table, and follow every sidebar/footer route. This PR intentionally does not implement #1098 authentication, settings persistence, or fleet actions.
