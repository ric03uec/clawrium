## Scope

This PR vendors the supplied immutable v26.12.1 design-system bundle and provides a runnable visual reference preview. It adds catalogue coverage, shared shell navigation, non-functional placeholder routes, and a disabled fixed-admin sign-in preview. It does not implement server integration, real authentication, settings persistence, or fleet management.

## Integrity and validation

- Bundle verifier anchors the supplied manifest to its fixed SHA-256 and rejects changed, missing, altered-manifest, and symlink fixtures built only from the 48 known vendor files.
- Tracking verification resolves original TypeScript export contracts across direct, aliased, namespace, relative, and re-export forms; it rejects missing, invalid, and dynamic IDs with focused fixtures.
- DOM/component integration tests render all 37 registry IDs, open the actual Dialog, and exercise tabs, table search/sort, shell navigation, Settings footer, placeholders, and fixed-admin preview. They are nonvisual JSDOM tests, not a visual-equivalence claim.
- Passed: `npm run verify:bundle`, `npm run verify:tracking`, `npm test`, `npm run typecheck`, `npm run lint`, `npm run build`, `make test`, `make vet`, and `git diff --check`. The final full `npm audit --json` reports zero vulnerabilities.
- Frontend tooling is locked to Next.js and eslint-config-next 16.5.3, and test tooling is locked to patched Vitest 5.1.2.

## Review notes

The preview is loopback-only and intentionally isolated from the owner runtime. Browser automation and an independent private upstream visual baseline are unavailable here, so no screenshot or pixel-equivalence claim is made; the final reviewer should compare the live catalogue against the owner baseline and exercise dialog, tabs, table search/sort, and every navigation route.
