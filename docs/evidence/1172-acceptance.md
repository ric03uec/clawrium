# #1172 acceptance record — v26.12.5 starting contract

First issue of v26.12.5. It adds test fixtures and records; product behaviour
is unchanged (no file under `src/` or shipped kernel or client code changed).

## The five learnings of #1153

The source is [#1153 / PR #1169](https://github.com/ric03uec/clawrium/pull/1169).

| Learning | Applied in this milestone |
| --- | --- |
| Batching hosted CI | Applied. #1172 is committed locally, checked locally and pushed once; the AGENTS.md rule governs #1173–#1181. |
| Normal enrollment and a clean operating system in acceptance | Applied. `scripts/test-host.sh` creates a new Ubuntu machine with no preconfigured account and enrolls it through the setup script, validate and initialize. |
| Inspecting linked screen captures | Applied. `tests/screen-captures.ts` fixes the set for the GUI issues; #1179 opens the images beside the design reference. #1172 changes no screen. |
| Responding to shared Docker network exhaustion | Applied. The new fixtures run inside an existing Compose project and add no network; the opt-in network prefixes and the move to an isolated daemon still apply. |
| Exercising overlapping changes at interruption and confirmation boundaries | Applied. Interruption: `test-host.sh hold` and `interrupt`. Confirmation: #1175 and #1177 change the target from a second client while the delete confirmation is open. |

No learning is not applicable.

## Acceptance criteria

| Criterion | Evidence |
| --- | --- |
| First issue of the milestone | Recorded check, 2026-12-23: all of #1172–#1181 were open and no other had a pull request. The order holds only while no one starts #1173 before #1172 closes. |
| The five learnings are listed | The table above; `scripts/test-1172-contract.sh`. |
| Each learning applied or not applicable with a reason | The table above; the same script checks the named fixtures exist. |
| One model service stand-in; no test calls the real service | `modelstub` tests (`make test-unit`); `scripts/verify-test-host.sh` reaches it by the real names from the server and the host (`make test-cli`); `scripts/test-model-service-contract.sh`. |
| Host tests serial, clean before and after, normal enrollment | `scripts/verify-test-host.sh`: a second test waits and gets a clean machine. |
| Change or interrupt during a sandbox install or sync | `scripts/verify-test-host.sh`: a change during a held install, a server restart and a dropped connection during held syncs, and a held model request. |
| Agreed screen-capture set | `tests/screen-captures.ts`, `tests/screen-captures.test.tsx` (`make test-ui`). The maintainer's merge approval of this issue's pull request is the agreement. |
| Nothing carried over beyond #1153 | The table has #1153's five learnings and no other. |
| Maintainer review and approval | On the pull request, before merge. |

## Scope and assumptions

- "The one test host" is the disposable `test-host` container of a test stack,
  because hosted CI cannot use a physical machine. No real machine was touched.
- The host tests that predate this milestone keep their `ssh-target` fixtures
  and preconfigured account, including the two-host scheduler coverage. The
  rule applies to provider, agent and sandbox tests written from here on.
- Providers and agents do not exist yet, so the change made during an install is
  a sandbox change.
- The stand-in's replies are the minimum OpenAI-shaped answers. #1173 and #1178
  extend it where the real client needs more.
