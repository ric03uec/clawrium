# Design-system bundle provenance

The immutable files in `src/design-system`, `src/lib/utils.ts`, `public/agents`, and `MANIFEST.sha256` were copied unchanged on 2026-12-24 from the maintainer-supplied, immutable `i7n/ui` revision `3192dd1238b22a0ef9646d612dec5b5095e814cc`. That pin adds the metric card with help, the step indicator, the checklist, the plan card, the Pi and OpenRouter logos, and the fonts served from `src/design-system/fonts` with their licence texts.

The bundle is deliberately vendored with no upstream package dependency; application wiring is under `src/app` and verification is under `scripts`. The candidate export contains 74 immutable files and `MANIFEST.sha256` has SHA-256 `f912b1be324d5f2ddb949befaa168659494d74c933c3ba4b3472aff7a0486408`.

Boundary map: `src/design-system` and `src/lib/utils.ts` are immutable vendor code; `src/app` owns routes and visual composition; `scripts` owns integrity and consumer-policy checks. No private source or development files are included in the vendor inventory.
