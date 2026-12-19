## Scope

This PR vendors the supplied immutable v26.12.1 design-system bundle and provides a runnable visual reference preview. It adds catalogue coverage, shared shell navigation, non-functional placeholder routes, and a disabled fixed-admin sign-in preview. It does not implement server integration, real authentication, settings persistence, or fleet management.

## Integrity and validation

- Bundle verifier anchors the supplied manifest to its fixed SHA-256 and rejects changed, missing, altered-manifest, and symlink fixtures built only from the 48 known vendor files.
- Tracking verification scans application consumers and runs missing/invalid negative fixtures.
- Passed: `npm run verify:bundle`, `npm run verify:tracking`, `npm test`, `npm run typecheck`, `npm run lint`, `npm run build`, `make test`, `make vet`, and `git diff --check`.
- Frontend tooling is locked to Next.js and eslint-config-next 16.5.3; `npm audit --omit=dev` on the updated lock reported no vulnerabilities.

## Review notes

The preview is loopback-only and intentionally isolated from the owner runtime. Browser automation and an independent private upstream visual baseline are unavailable here, so no screenshot or pixel-equivalence claim is made; the final reviewer should compare the live catalogue against the owner baseline and exercise dialog, tabs, table search/sort, and every navigation route.
