# #1215 acceptance record — learnings from v26.12.6

Last issue of the milestone. It changes `AGENTS.md` and `docs/testing.md` and
adds this record. No product, bundle or test behaviour changes.

Read: #1200–#1214 and their comments; pull requests #1216–#1232 with their
descriptions and commit messages (GitHub shows no review or review comment on any
of them); and the logs of the failed hosted runs, two for #1216
([1](https://github.com/ric03uec/clawrium/actions/runs/51662380046), [2](https://github.com/ric03uec/clawrium/actions/runs/51663844176/attempts/1)) and one for #1228
([3](https://github.com/ric03uec/clawrium/actions/runs/51719359122)). `PR n` below links the pull request.

**Not covered by this milestone's recorded evidence:** a real key, a real model
service and a physical host. Every provider and agent type was shown against
stand-ins and test containers only.

## Learnings

| Learning and source | Effect | Proposed change | Done |
| --- | --- | --- | --- |
| A migration needs both schema numbers. [PR 1221](https://github.com/ric03uec/clawrium/pull/1221): a `test-api` run failed with `schemaVersion` still 25. The Dockerfile half comes from reading `main.go` and `Dockerfile`; no run showed it. | A failed tier; a stale Dockerfile number breaks a build from source and stops a release only after the tag is pushed (`make test-release` in the release gate); it would not ship in a release image. | Raise both. | Rule added (18) |
| `docker compose kill` can return before the container is stopped. [PR 1219](https://github.com/ric03uec/clawrium/pull/1219), [PR 1222](https://github.com/ric03uec/clawrium/pull/1222), [PR 1228](https://github.com/ric03uec/clawrium/pull/1228) | `up --wait` failed with exit 137, or the server never started. | `docker wait` before `up`. | Rule corrected (10) |
| New assertions were wrong on first run. [PR 1230](https://github.com/ric03uec/clawrium/pull/1230) (an empty `reason` is omitted; deleting an installed sandbox also records its uninstall), [PR 1231](https://github.com/ric03uec/clawrium/pull/1231) (a running record has no reason) | Failed tiers and reruns. | Take expectations from the criterion and check them against a real run; run the changed verifier or spec alone first. | Rule corrected (16) |
| What an agent program does differs between Codex, Pi and Claude Code. [PR 1221](https://github.com/ric03uec/clawrium/pull/1221), [PR 1223](https://github.com/ric03uec/clawrium/pull/1223), [PR 1232](https://github.com/ric03uec/clawrium/pull/1232) | Retries, files left after deletion and model saving were found only by running the programs. | Run the pinned version. | Rule added (17) |
| Pi waits on standard input that never ends. [PR 1223](https://github.com/ric03uec/clawrium/pull/1223) | A fixture run hung. | `</dev/null` when run unattended. | Rule added (17) |
| The unit tier has no database. [PR 1230](https://github.com/ric03uec/clawrium/pull/1230) | A criterion's definition of done named a tier that could not show it. | Prove it where it can be shown and say so. | Rule corrected (2) |
| Some one-off failures had no cause in the log. [PR 1222](https://github.com/ric03uec/clawrium/pull/1222), [PR 1227](https://github.com/ric03uec/clawrium/pull/1227) | "Fix the cause" could not be followed. | Rerun once, record as unexplained, make the check print what it saw. | Rule corrected ("Hosted CI") |
| Provider labels printed format characters unescaped. [PR 1222](https://github.com/ric03uec/clawrium/pull/1222) | A label could reorder the text around it. | Neutralize labels as well as names. | Rule corrected (15) |
| Test credentials collided with redaction or each other. [PR 1219](https://github.com/ric03uec/clawrium/pull/1219), [PR 1220](https://github.com/ric03uec/clawrium/pull/1220), [PR 1221](https://github.com/ric03uec/clawrium/pull/1221) | Blanked log lines and false matches failed tiers. | State the constraint beside the stand-in. | Added to `docs/testing.md` |
| Ambiguous browser locators. [PR 1224](https://github.com/ric03uec/clawrium/pull/1224) | Two tests failed. | Name elements exactly. | Not taken: Playwright already fails on an ambiguous locator |
| A route handler was still running when the page closed. [PR 1216](https://github.com/ric03uec/clawrium/pull/1216) | A hosted run failed. | Wait for handlers before closing. | Not taken: seen once |
| A test aborted every read of an agent and the failed read replaced the message under test. [PR 1228](https://github.com/ric03uec/clawrium/pull/1228) | A hosted run failed. | Answer held reads instead of failing them. | Not taken: seen once; the page behaviour is under "Open findings" |
| A check printed only its line, a harness discarded output. [PR 1216](https://github.com/ric03uec/clawrium/pull/1216), [PR 1222](https://github.com/ric03uec/clawrium/pull/1222) | Causes stayed unknown. | Print what failed. | Already rule 12 |
| Criteria that no agent type could show yet were carried. [PR 1219](https://github.com/ric03uec/clawrium/pull/1219), [PR 1220](https://github.com/ric03uec/clawrium/pull/1220) | They were shown in #1204 and #1205. | Carry them explicitly. | Already rule 14 |

## How the existing rules were checked

Each section of `AGENTS.md` was read against the pull requests above, and what it
names was looked up in the repository:

- CI runs on `pull_request` only (`.github/workflows/ci.yml`).
- A step over budget only warns (`scripts/run-test-tier.sh`).
- The network prefix variables and `make test-ui-hosts-*` targets exist.
- No tracked image, video, font or archive is outside the stated exceptions
  (searched by file extension).
- `scripts/test-learning-contract.sh` pins four rule titles; none changed.

No rule was found wrong or obsolete, so none is removed. The corrections are in
the table.

## Open findings

Not work for this issue, and no issues were opened for them.

### Tests and hosted runs

| Seen | Where | Cause |
| --- | --- | --- |
| `bundled-fonts.browser.spec.ts` failed once in a full browser tier, sign-in title in a fallback font; passed alone | [PR 1220](https://github.com/ric03uec/clawrium/pull/1220) | Unknown |
| "Sandboxes: the table is under the top bar" (`list-tables.browser.spec.ts`) stayed loading for 5 s at 390 px; its group passed alone | [PR 1229](https://github.com/ric03uec/clawrium/pull/1229) | Unknown |
| The agents-on-hosts API fixture stopped while enrolling its host (`verify-sandbox-agents-api.sh` line 71); passed alone | [PR 1227](https://github.com/ric03uec/clawrium/pull/1227) | Unknown |
| The catalogue help tooltip stayed hidden after an early click | [PR 1221](https://github.com/ric03uec/clawrium/pull/1221) | Unknown |
| `@host-delete` exceeded 90 s in full local browser runs; its limit is now 180 s | [PR 1222](https://github.com/ric03uec/clawrium/pull/1222) | Unknown |
| A leftover-file check failed once after a Claude Code agent was deleted | [record](1205-acceptance.md) | Unknown; a temporary file is a candidate |
| `verify-host-operations.sh`, `verify-host-operations-cli.sh`, `verify-host-rotation-api.sh` and `tests/live-http.browser.spec.ts` still restart the server without waiting for the stop | Read on `e4356769` | Known; no failure recorded for them |
| Hosted `test-api` took 4m26s to 5m56s on #1216–#1229, 6m12s on #1230, 7m18s on #1231 and 5m21s on #1232 | Check times of those pull requests | Not established; not shown to be a trend |
| 384 `clawrium-ops1120-*` images on the workstation, left in place | `docker images`, 2026-12-24 | Not investigated |

### Agents and providers

| Seen | Where |
| --- | --- |
| A sync writes each agent's settings file whole, so a person's additions are lost and a model saved on the machine returns to the provider's default for new sessions. A resumed session keeps its model in Codex and Pi, not in Claude Code. | [record](1214-acceptance.md), [PR 1221](https://github.com/ric03uec/clawrium/pull/1221) |
| After a default model change, the provider keeps the earlier test result, which names the old model, until the next check | `backend/kernel/apps/providers/providers.go`, read on `e4356769`: a model change leaves the stored check as it was |
| Replacing a ChatGPT sign-in file accepts an expired one; adding refuses it | [record](1214-acceptance.md) |
| `clawctl provider check` exits 0 when the service does not list the default model | [record](1214-acceptance.md) |
| `clawctl provider create` without `--model` records no activity when the key is refused; no create request is sent | [PR 1230](https://github.com/ric03uec/clawrium/pull/1230) |
| `clawctl agent delete` does not say that the next sync ends open Claude Code sessions; the browser does | [PR 1231](https://github.com/ric03uec/clawrium/pull/1231) |
| A refused key makes Claude Code send three requests | [PR 1221](https://github.com/ric03uec/clawrium/pull/1221) |
| The Claude Code release manifest's signature is not verified | [PR 1221](https://github.com/ric03uec/clawrium/pull/1221) |
| Not checked: background sessions, programs an agent's tools start, and open Codex or Pi sessions after their agent is deleted | [record](1205-acceptance.md) |
| Log redaction blanks any word sharing six characters with a credential | `backend/kernel/system/redact/redact.go` |
| Host and sandbox labels, and host names on a sandbox's Hosts tab, are printed without neutralizing format characters | [PR 1222](https://github.com/ric03uec/clawrium/pull/1222) (labels); `src/app/sandboxes/page.tsx` (Hosts tab) |

### Screens and the design-system bundle

A bundle change needs a design-system change that the maintainer reviews.

| Seen | Where |
| --- | --- |
| Topology host cards label agents "codex", "pi" and "claude-code"; the card has no separate label | [PR 1231](https://github.com/ric03uec/clawrium/pull/1231); `src/app/sandboxes/topology.tsx` |
| The host card cuts a detail's value to one line | [PR 1227](https://github.com/ric03uec/clawrium/pull/1227) |
| The step indicator has no skipped state | [PR 1228](https://github.com/ric03uec/clawrium/pull/1228) |
| The activity table may return to page 1 when a new entry arrives | [design detail](https://github.com/ric03uec/clawrium/issues/1213#issuecomment-8056048725), [PR 1230](https://github.com/ric03uec/clawrium/pull/1230) |
| A table's count reads 0 while loading or after a failed load | [PR 1225](https://github.com/ric03uec/clawrium/pull/1225) |
| Searching a table for "Complete" also matches "Incomplete" | [PR 1226](https://github.com/ric03uec/clawrium/pull/1226) |
| At phone width with the sidebar collapsed, the top bar's subtitle is cut to a few characters | [PR 1224](https://github.com/ric03uec/clawrium/pull/1224) |
| On the agent page a failed background read can replace the reason of a refused change | [PR 1228](https://github.com/ric03uec/clawrium/pull/1228) |

## Acceptance criteria

| Criterion | Recorded check |
| --- | --- |
| Last issue, started after the others closed | 2026-12-24: #1215 is the only open issue in milestone 17. |
| Drawn from this milestone, each with source, effect and change | "Learnings". |
| Each a rule with what and when | `AGENTS.md`, "Hosted CI" and rules 2, 10, 15–18; `docs/testing.md`. |
| Guidance updated; wrong or obsolete rules removed or corrected | "Learnings" and "How the existing rules were checked". |
| Short; nothing code, tests or tooling enforce | "Not taken" rows; `AGENTS.md` grows by 32 lines net. |
| Maintainer review and approval | **Pending.** |
