# Design-system bundle provenance

The immutable files in `src/design-system`, `src/lib/utils.ts`, `public/agents`, and `MANIFEST.sha256` were copied unchanged on 2026-12-22 from the owner-authorized candidate at `i7n/ui` commit `11cdf5982ee33eed60498a615084b794d5a79777` (Storybook PR [#10](https://github.com/i7n-inc/storybook/pull/10)). The candidate adds `action-list` and `picker-dialog`; it must be regenerated and byte-verified against the final merged SHA before this Clawrium draft can be merged.

The bundle is deliberately vendored with no upstream package dependency; application wiring is under `src/app` and verification is under `scripts`. The candidate export contains 54 immutable files and `MANIFEST.sha256` has SHA-256 `b05b8295eec2b5fdbf3ba2c84931d224d5b304d0ec18f2e6c4e068a288e952cf`.

Boundary map: `src/design-system` and `src/lib/utils.ts` are immutable vendor code; `src/app` owns routes and visual composition; `scripts` owns integrity and consumer-policy checks. No private source or development files are included in the vendor inventory.
