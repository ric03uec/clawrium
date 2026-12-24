# #1200 acceptance record — decisions on the v26.12.5 learnings

First issue of v26.12.6. It changes rule 15 in `AGENTS.md` and adds this record.
Product behaviour is unchanged.

## Where each decision comes from

| Mark | Meaning |
| --- | --- |
| **M** | The text of the [v26.12.6 milestone](https://github.com/ric03uec/clawrium/milestone/17) or one of its issues. |
| **A** | Taken in. The owner approved these with the milestone as a whole, not one by one; the milestone text does not list them. This rests on the coordinator's statement of the milestone scope (2026-12-24), which is not on GitHub. |
| **I** | No decision in the milestone text. Dropped under the owner's instruction of 2026-12-24 to ignore anything in doubt. |

No learning is deferred to a later milestone. Dropped means this milestone does
nothing with it; no later milestone was named for any.

## The thirteen learnings in the #1181 table

Source: "Learnings and their sources" in [the #1181 record](1181-acceptance.md),
which links the pull requests and runs for each
([PR #1193](https://github.com/ric03uec/clawrium/pull/1193)). All are taken in.
Rule numbers refer to `AGENTS.md`, where #1193 put them and where they stay in
force.

| Learning | Decision | Applied in |
| --- | --- | --- |
| One hosted push per issue; report the first failure and wait | A | "Hosted CI" |
| No post-merge run, suite budget or failing step budget | A | "Hosted CI"; `.github/workflows/ci.yml` runs on pull requests only |
| Fix, rerun once, no repetition loops | A | "Hosted CI" |
| Echo off before a secret prompt | M (#1200) | Rule 3; `promptHidden` in `backend/client/apps/clawctl/provider.go`; the terminal check in `scripts/verify-provider-cli.sh`; #1203 requires it for the two new provider types |
| Say when there is no approved design | A | Rule 5 |
| Remove only your own Docker resources | A | Rule 7 |
| Network prefixes and single shards when the address pool is exhausted | A | Rule 7 |
| No shared restarted server under a second worker | A | Rule 10 |
| Failures print the underlying error | M (#1200) | Rule 12 |
| Assert only what the behaviour controls | M (#1200) | Rule 16, for #1213's activity records |
| Capture, then match, under `pipefail` | M (#1200) | Rule 13 |
| Carry deferred acceptance | A | Rule 14 |
| Neutralize format characters | M (#1200) | Rule 15, reworded here; #1203, #1204 and #1205 add the new names |

## The open findings #1181 recorded

| Finding | Decision | Applied in |
| --- | --- | --- |
| Agent names accept Unicode bidi controls | Refusing them: dropped, M (out of scope) | Nothing refuses them. Rule 15 still applies where names are printed. |
| Page-header descriptions truncated and tables scroll sideways at narrow width | Dropped, M (out of scope) | — |
| A clipped search box, recorded with the narrow-width finding ([PR #1185](https://github.com/ric03uec/clawrium/pull/1185)) | Dropped, I | — |
| Fonts loaded from `fonts.googleapis.com` | Taken in, M | #1201 |
| `clawctl` cannot clear a provider's last label | Taken in, M | #1206 |
| Unexplained failure at `scripts/verify-sandbox-agents-api.sh` line 291 | Taken in, M | #1206 |

## Recorded by #1181 as considered and not added

| Item | Decision | Where it stands |
| --- | --- | --- |
| Fixed host ports | Dropped, I | Already in `docs/testing.md`, "Host ports" |
| Put a new verifier in the fixture with most headroom | Dropped, I | — |
| Restore dependency caches; cause of the slow runs on PR 1191 unknown | Dropped, I | — |

## Earlier milestones

No undecided learning was found, so none is added here.

| Set | How it was decided |
| --- | --- |
| Seven rules of v26.12.1 (#1103) | Maintainer approved them into `AGENTS.md` ([approval](https://github.com/ric03uec/clawrium/pull/1116#issuecomment-7880670357)) |
| Four lessons of v26.12.3 (#1127) | Applied by #1143 ([record](1143-acceptance.md)) |
| Five learnings of v26.12.4 (#1153) | Applied by #1172 ([record](1172-acceptance.md)) |

Searched: the records in `docs/evidence` for unfixed or deferred items, and the
descriptions and comments of the learnings pull requests #1116, #1139, #1169 and
#1193 and their issues. Milestones before v26.12.1 belong to the previous
product and were not searched.

## Guidance for #1203, #1204, #1205 and #1213

| Need | Already said | Change |
| --- | --- | --- |
| Echo off before a key prompt | Rule 3 | None |
| Neutralize format characters in new names | Rule 15 also spoke of "accepting" a name, which reads as refusing it, and the milestone rules that out | Rule 15 reworded |
| Verifiers print the error and capture before matching | Rules 12 and 13 | None |
| Activity checks assert only what the behaviour controls | Rule 16 | None |

`docs/testing.md` is unchanged.

## Acceptance criteria

| Criterion | Recorded check |
| --- | --- |
| First issue; no other started until it closes | 2026-12-24: #1201–#1215 were open, and no open pull request or remote branch was for any of them. This holds only while none starts before #1200 closes. |
| Every #1181 learning listed with a decision, and undecided earlier ones | The four tables above. |
| Every learning taken in is applied | "Applied in" columns. No issue was edited. |
| The four named learnings applied to this milestone's work | "Guidance for #1203, #1204, #1205 and #1213". |
| Nothing carried over that #1181 did not record | Each row above is in the #1181 record; no undecided earlier learning was added. |
| Maintainer review and approval | On 2026-12-24 the owner directed to use the decisions in the milestone and move forward; the coordinator merges on green checks. The owner has not reviewed this diff. |
| No product behaviour changes (definition of done) | The #1200 work changes only `AGENTS.md` and this file. The same pull request carries a separate owner request in its own commit, a release tag guard fix in `scripts/`; it is not a learning and changes no product code. A test-only teardown fix in `tests/live-http.browser.spec.ts`, also not a learning, was added after the first hosted run failed. |
