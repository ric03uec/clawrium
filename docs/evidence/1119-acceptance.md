# #1119 design-system bundle and shell acceptance

## Scope and provenance

- Bundle source: the maintainer-supplied orphan branch `ui-bundle/v26.12.3`,
  commit `0a50205a19506c1d318be45509d2ff5e1dcecd67`.
- Upstream pin: `473016bba80d75baa5fa5c8d0ef479119b2bfe16`, copied 2026-12-20.
- Product logo: `gui/public/clawrium-logo.png` from `legacy-v26.11.0`, copied
  to `public/clawrium-logo.png`; SHA-256:
  `5d3427a034617003c0096e393bae61950166648a3d477d4b7fd35d81897c2a61`.
- `npm run verify:bundle` verifies the supplied 52-file manifest, every file
  byte digest, inventory, regular-file constraint, and changed/missing/
  manifest/symlink rejection fixtures. A direct diff against the supplied
  commit over the manifest inventory was empty.

## Browser evidence

The rendered, exported application was exercised in Chromium on 2026-12-20.
The test intercepts only its otherwise unavailable static-export session
endpoint, then renders `/hosts`, `/agents`, `/providers`, `/integrations`,
`/settings`, and `/catalogue`; it verifies the logo, plain navigation,
Configuration section, GitHub footer link, collapse action, and persistence
after navigation to `/agents`.

- Expanded shell: [`1119-shell-expanded.png`](1119-shell-expanded.png)
- Collapsed shell: [`1119-shell-collapsed.png`](1119-shell-collapsed.png)

The expanded capture shows Agents first, Configuration above Hosts, Providers,
and Integrations, and the requested Settings/GitHub/collapse/version footer.
The collapsed capture shows the section’s divider form and icon-only shell.

## Chronological validation record

1. `npm run verify:bundle` passed after the replacement.
2. The first `npm run typecheck` could not start because this clean checkout
   had no installed frontend dependencies (`tsc: not found`). `npm ci` then
   installed the lockfile-pinned dependencies; this did not change tracked
   dependencies.
3. The first browser-export attempt built successfully but failed before page
   load because Playwright's managed Chromium executable was absent. The rerun
   used the already-installed `/usr/bin/google-chrome` explicitly through
   `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH` and passed both browser tests.
4. After the fixes, `npm run lint`, `npm run test:dom`, `npm run build`, and
   `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH=/usr/bin/google-chrome
   CLAWRIUM_BROWSER_TEST_PORT=31919 ./scripts/test-browser-export.sh` passed.
   The DOM suite emits existing JSDOM navigation and zero-size chart warnings;
   Vitest reported 11 passed, 2 skipped, and no failures.
