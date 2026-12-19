# Design-system bundle provenance

The immutable files in `src/design-system`, `src/lib/utils.ts`, `public/agents`, and `MANIFEST.sha256` were copied unchanged on 2026-12-19 from Clawrium's durable `ui-bundle/v26.12.1` orphan branch at `b1668f0cfdf351ffc72c4569ab7a130954a1f859`.

That bundle is pinned to `i7n/ui` commit `c569bd30d99c5eb9feb88eaafce09e34842ea035`. The bundle is deliberately vendored with no upstream package dependency; application wiring is under `src/app` and verification is under `scripts`.

Boundary map: `src/design-system` and `src/lib/utils.ts` are immutable vendor code; `src/app` owns routes and visual composition; `scripts` owns integrity and consumer-policy checks. The bundle branch has no shared history with `main` and was not merged or cherry-picked.
