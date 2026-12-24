# #1181 acceptance record — v26.12.5 learnings

Last issue of v26.12.5. This changes `AGENTS.md` and adds this record.

## Start gate

Recorded check, 2026-12-23: #1172–#1180 were closed and #1181 was the only open
issue in milestone 16.

## Learnings and their sources

Rule numbers refer to `AGENTS.md`. PR numbers are in `ric03uec/clawrium`.

| Rule in `AGENTS.md` | What happened | Source |
| --- | --- | --- |
| Hosted CI: one push, report the first failure and wait | #1173 took four hosted runs: a shard timeout and the suite budget, the budget again, then a credential echo and the budget. | PR 1185, runs 51441487027, 51444883364, 51446366751, 51447671630; coordinator's instruction |
| Hosted CI: no post-merge run, suite budget or failing step budget | All three were removed. The suite budget failed at 185 s of 180 s and the step budget failed two runs, with the acceptance scripts passing. | PR 1185, PR 1191 (run 51487968074 and its rerun) |
| Hosted CI: fix, rerun once, no repetition loops | A test-script fix was proved with 2000 compiled runs and 40 fixture runs; the owner judged this far too slow. | PR 1183; coordinator's record for the owner's judgment |
| 3: echo off before a secret prompt | `clawctl provider create` showed a key that arrived before echo was off. | PR 1185, run 51446366751 |
| 5: say when there is no approved design | The repository holds no design reference for these screens. | PR 1191 |
| 7: remove only your own Docker resources | A worker removed 11 Compose projects without confirming they were its own, during #1172. | Coordinator's record only; no GitHub record found |
| 7: what to do when the address pool is exhausted | Local tiers failed for lack of networks; network prefixes and shards run alone got them through. | PRs 1182, 1185–1192 |
| 10: no shared restarted server under a second worker | A second Playwright worker shared the server that the history test restarts. | PR 1185, run 51441487027 |
| 12: failures print the underlying error | Three hosted or local failures have no known cause because the check discarded it. | PRs 1187 and 1189 (`verify-https.sh`), 1190 (history route), 1191 (`verify-provider-update-api.sh`) |
| 13: capture, then match, under `pipefail` | Main went red after a green PR 1182. | PR 1183, run 51428797081 |
| 14: carry deferred acceptance | "Gone after sync" (#1177) and removal of a deleted agent (#1175) could only be shown in #1178. | PRs 1189, 1190 |
| 15: neutralize format characters | A bidi control in an agent name reaches terminal output. | ATX review reported in PR 1190 |

## Removed or corrected

| Guidance before | Change | Why |
| --- | --- | --- |
| "If hosted checks fail, diagnose and batch corrections locally." | Replaced by report and wait. | PR 1185 |
| Rule 7: move tests to an isolated daemon when networks are exhausted. | The prefixes and single shards come first; the daemon is the fallback. | The milestone never needed one. |
| Rule 10: a step over its budget warns and does not fail. | Removed from rule 10. | `scripts/run-test-tier.sh` enforces it and `docs/testing.md` states it. |

## Considered and not added

- **Fixed host ports** (PR 1186): `scripts/verify-host-operations.sh` rejects a
  fixture with no reserved ports and `docs/testing.md` states the rule.
- **Put a new verifier in the fixture with most headroom** (PR 1189, 174 s of
  180 s): the step budget no longer fails a run.
- **Restore dependency caches** (PR 1185): the removed push run saved the Go and
  npm caches, so a PR that changes `go.sum` or `package-lock.json` starts cold.
  The slow runs on PR 1191 are not explained by this: it records the Go cache
  restored from the same key as on the faster #1190 run. Cause unknown.

## Open findings, not fixed here

- Agent names accept Unicode bidi controls (PR 1190).
- At narrow width page-header descriptions are truncated and tables scroll
  sideways; the design-system stylesheet loads fonts from
  `fonts.googleapis.com` (PR 1191, "Left as is"; PR 1185 also records a clipped
  search box).
- `clawctl` cannot clear a provider's last label (PR 1188).

## Acceptance criteria

| Criterion | Recorded check |
| --- | --- |
| Last issue, started after the others closed | Start gate above. |
| Drawn from this milestone, each with its source | Learnings table; the rules in `AGENTS.md` link their sources. |
| Each a rule with what and when | `AGENTS.md`, "Hosted CI" and rules 3, 5, 7, 10, 12–15. |
| Guidance updated, wrong or obsolete rules removed or corrected | "Removed or corrected". |
| Short; nothing code, tests or tooling enforce | "Considered and not added". |
| Maintainer review and approval | The owner's instruction to merge when the checks pass. |
