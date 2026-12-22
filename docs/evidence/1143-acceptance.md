# #1143 acceptance record — v26.12.4 starting contract

This is the first issue in v26.12.4. At the time this record was prepared,
the prior milestone's final issue (#1127) is closed and no v26.12.4 feature
issue has been started. This change deliberately adds no product capability;
it turns only the four lessons #1127 recorded into a reusable test and review
contract.

## The four applicable lessons

| #1127 lesson | v26.12.4 application and evidence |
| --- | --- |
| Compare rendered screens with the approved design. | Every sandbox-page and Hosts-page GUI change uses the capture matrix below. `scripts/test-learning-contract.sh` keeps the required views and dialog requirement explicit. The resulting images and their approved reference belong in the issue/PR that changes the screen. |
| Follow one operation across clients by its ID. | `expectOperationAcrossClients` in `tests/host-operation-tracking.ts` accepts operation-specific ID/type/log expectations and client log adapters. `a signed-in browser follows host history across navigation` exercises it for HTTP, `clawctl`, and the painted browser while running and terminal. |
| Plan for an interrupted remote change. | `interruptAndRetryAtSelectedStep` owns the selected-step lifecycle and `finally` release. The browser acceptance holds work, waits for its named state, restarts the isolated kernel, verifies the exact ID is `interrupted`, and retries it. |
| Wait for the state a concurrent test depends on. | Host operations in a shared sandbox are serial: one owned target is prepared, a test waits for a named API/history state (`waiting`, `running`, `succeeded`, `failed`, `interrupted`, or `ready`), and restores readiness before the next test. Fixed sleeps are not readiness evidence. Playwright's default file ordering (the project does not enable `fullyParallel`) keeps the shared browser fixture ordered; future sandbox specs must preserve that ordering and cleanup in `finally`. |

## Shared sandbox protocol

1. Allocate one uniquely named, owned Compose project and one target host for
   the sandbox. Do not use an owner runtime or a host allocated to another
   test.
2. Start the operation at one literal client surface and retain its returned
   operation ID. Query the HTTP history by that ID, use that ID in
   `clawctl host logs`, and locate the browser row with
   `data-operation-id="<id>"`; assert it while running and once terminal.
3. For interruption coverage, arm the owned fixture at a named step, wait for
   the named state that proves it has been reached, interrupt the server or
   fixture, then retry the operation and independently observe the terminal
   record. Cleanup restores the target even if the assertion fails.
4. Tests sharing that target run one after another. They use state polling or
   an explicit fixture readiness signal, not a duration, and leave the target
   in `ready` (or remove the test record) before the next test starts.

The current host-operation verifier still has two targets where it is proving
the product's cross-host scheduler. That is a product concurrency acceptance,
not a sandbox-page fixture. New sandbox-page coverage uses the one-target protocol
above; no pre-existing scheduler coverage is weakened or redefined.

## Required GUI capture matrix

For a sandbox page or the Hosts page, attach all applicable captures to the
changing issue/PR and compare them with its approved design reference.

| Surface | Desktop (1440 px or wider) | Narrow (390 px) | Dialog state |
| --- | --- | --- | --- |
| Sandbox list / populated state | required | required | required for every changed list-page dialog/action |
| Sandbox detail / populated state | required | required | required when the page has a dialog |
| Hosts list / populated state | required | required | required for every changed list-page dialog/action |
| Hosts detail / populated state | required | required | required for each changed dialog/action |

The capture matrix is intentionally a review record rather than a snapshot
test: the approved visual reference is issue-specific. Browser tests must
still exercise the literal painted flow, and the PR must name the reference
and the corresponding captures.

## Scope check

The four rows above are exactly the four learnings written by #1127:
rendered-design comparison, cross-client operation IDs, interrupted remote
changes, and named-state synchronization. No additional lesson, behavior,
or release/version change is carried into this milestone-start issue.

## Validation

`./scripts/test-learning-contract.sh` checks that this record retains all four
lessons and every capture-matrix dimension, that `AGENTS.md` retains the
corresponding guidance, and that the existing browser acceptance keeps the
literal shared-ID, interruption/retry, named-state, and serial-file hooks.
The normal UI tier executes the literal browser surfaces; this contract check
does not claim to replace that operator-surface evidence.
