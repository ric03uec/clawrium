# #1103 agent-guidance review

## Start gate and scope

Read-only GitHub verification found milestone
[`v26.12.1`](https://github.com/ric03uec/clawrium/milestone/13) with #1094
through #1102 closed and #1103 as its sole open issue. In particular, the
#1102 result records closure at `2026-12-20T04:29:35Z`; this branch starts at
the expected `origin/main` `8e76a0574b54811924371b62f69440dee3a7a803`.

This change adds the current root `AGENTS.md`; no tracked root guidance
existed after the reset. The Python/fleet/ITX-specific pre-reset guidance is
reset history, not a file removed by this change, and was not restored because
it does not describe the rebuilt product. No product, runtime, artifact, or
owner environment was changed.

## Source and nonredundancy matrix

| Guidance decision | Milestone evidence reviewed | Why it remains agent guidance |
| --- | --- | --- |
| Literal operator-surface proof | [#1102 acceptance comment](https://github.com/ric03uec/clawrium/issues/1102#issuecomment-7880487407), [#1098 browser check](https://github.com/ric03uec/clawrium/issues/1098#issuecomment-7874548903) | Fixtures test selected shell patterns; they do not prove a complete interactive walkthrough or painted UI. |
| Chronological, scoped evidence | [#1098 acceptance comment](https://github.com/ric03uec/clawrium/issues/1098#issuecomment-7874548903), [PR #1114 review](https://github.com/ric03uec/clawrium/pull/1114#pullrequestreview-6427068449) | A test exit cannot police how people retain failures or describe the source/evidence boundary. |
| Secret-safe commands and artifacts | [#1096 owner-runtime and credential record](https://github.com/ric03uec/clawrium/issues/1096#issuecomment-7860493319), [PR #1107](https://github.com/ric03uec/clawrium/pull/1107) | Existing checks cover product paths and Docker context; they cannot prevent a future agent from exposing a secret in prose, argv, or evidence. |
| Client/server ownership choices | [PR #1105](https://github.com/ric03uec/clawrium/pull/1105), [PR #1108](https://github.com/ric03uec/clawrium/pull/1108) | `docs/architecture.md` records present ownership, but no schema or linter selects the right boundary for new behavior. |
| Painted bundle integration | [#1101 visual acceptance comment](https://github.com/ric03uec/clawrium/issues/1101#issuecomment-7873379162), [PR #1111](https://github.com/ric03uec/clawrium/pull/1111) | Manifest/tracking/DOM checks reject byte drift but cannot detect integration appearance. |
| Distinct trust-evidence classes | [#1099 publication record](https://github.com/ric03uec/clawrium/issues/1099#issuecomment-7875721289), [#1100 local-only record](https://github.com/ric03uec/clawrium/issues/1100#issuecomment-7878635170), [PR #1114 review](https://github.com/ric03uec/clawrium/pull/1114#pullrequestreview-6427068449) | Build, checksum, and private-CA tests cannot establish native execution or public trust. |
| Owner-runtime authority and isolated cleanup | [#1096 owner-runtime record](https://github.com/ric03uec/clawrium/issues/1096#issuecomment-7860493319), [#1098 isolated-check record](https://github.com/ric03uec/clawrium/issues/1098#issuecomment-7874548903), [#1100 local-only record](https://github.com/ric03uec/clawrium/issues/1100#issuecomment-7878635170) | Ownership fixtures bound known test projects; they do not authorize unrelated reads, mutations, or cleanup. |

## Manual checks still required

The guidance links resolve to the cited issue, pull request, and review
records, and each rule states its trigger plus required action or avoidance.
`AGENTS.md` was compared with the current Makefile, architecture, design-system
provenance, and verifier coverage to avoid repeating enforced command details.
Maintainer approval of this #1103 pull request is **PENDING** and must be
recorded before merge; this document does not self-attest it.
