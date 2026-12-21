# Design-system bundle provenance

The immutable files in `src/design-system`, `src/lib/utils.ts`, `public/agents`, and `MANIFEST.sha256` were copied unchanged on 2026-12-20 from Clawrium's durable `ui-bundle/v26.12.3` orphan branch at `0a50205a19506c1d318be45509d2ff5e1dcecd67`.

That bundle is pinned to `i7n/ui` commit `473016bba80d75baa5fa5c8d0ef479119b2bfe16`. The bundle is deliberately vendored with no upstream package dependency; application wiring is under `src/app` and verification is under `scripts`.

Boundary map: `src/design-system` and `src/lib/utils.ts` are immutable vendor code; `src/app` owns routes and visual composition; `scripts` owns integrity and consumer-policy checks. The bundle branch has no shared history with `main` and was not merged or cherry-picked.
