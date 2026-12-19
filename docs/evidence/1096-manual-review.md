# Issue #1096 validation ledger

Current implementation range: `7ebdd7f6560c73e346d9a5d657e577f534a3e245..d7130c5f620495047cd66860045535e2d02b80db`.
This is source inspection plus separately executed local evidence; it is not an ATX rating, an assertion that ATX executed Docker, or a replacement for the later operator hand check.

## Acceptance matrix

| # | Criterion | Source inspection | Passing local runtime evidence |
|---|---|---|---|
| 1 | First start creates the fixed admin and delivers a supplied or encrypted generated password once | `Bootstrap` creates the account and `admin_initial_delivery` in one PostgreSQL transaction; local `ConsumeInitialPassword` commits deletion before output for at-most-once attempt semantics | Compose generated delivery, correct/wrong login, and one-time read checks; real-Postgres bootstrap and at-most-once fault-injection cases |
| 2 | Health and sign-in are the only unauthenticated routes | `Service.Handler` | `TestHealthIsOnlyUnauthenticatedRoute`; Compose protected request returned 401 |
| 3 | Correct sign-in works and wrong password has a clear failure | `Authenticate`, `signIn` | Compose correct/wrong sign-in checks; queued old-password change/reset cases |
| 4 | Password change rejects old password and ends other sessions | `ChangePassword` locks account, revalidates, and deletes other sessions | Compose multi-session checks; real-Postgres old-password, parallel-update, and current-vs-other-session cases |
| 5 | No account create/rename/remove interface exists; database permits only admin | migration account constraints; no management route/command | Compose attempted second-account insert failed |
| 6 | Logout revokes; sessions expire after documented 12 hours | `revoke`, `SessionLifetime`, README | Compose logout and forced-expiry checks |
| 7 | Passwords are never stored or logged as plaintext | bcrypt account hash and AES-GCM ciphertext delivery record; no credential logging | `TestEncryptInitialPasswordDoesNotPersistPlaintext`; Compose log redaction and generated delivery checks |
| 8 | Failed sign-ins are per-address rate limited | `failed`, `blocked`, `clientIP` | `TestFiveFailuresTemporarilyBlockAnAddress`; Compose returned 429 after five failures |
| 9 | Machine-local reset revokes sessions | `clawrium-admin reset-password --password-stdin`, README | Compose reset/revoked-session check; queued-reset real-Postgres case |

## Regression and blocker reconciliation

| Concern | Actual proof |
|---|---|
| Old password cannot create a surviving session across change/reset | The first two real-Postgres subtests wait on observed PostgreSQL account-row lock state, then assert rejected sign-in/no surviving session; these are not sleeps-only races. |
| Parallel updates and a revoked in-flight session revalidate | `parallel_password_updates_serialize_and_revalidate` and `revoked_in-flight_session_cannot_mutate_after_waiting_for_account_lock` passed against Compose PostgreSQL. |
| B1: bootstrap crash/ambiguous commit | Account and encrypted delivery state are inserted in the same transaction. The fault-injection test proves rollback before commit leaves neither row and an after-commit ambiguous return can be retried without losing the one delivery. |
| B2: terminal output versus delivery state | `ConsumeInitialPassword` deletes and commits encrypted delivery before output, then holds PostgreSQL advisory lock 1097 through output; change/reset take the transaction counterpart. Output or ambiguous-commit fault injection leaves no retryable delivery, and local reset establishes recovery credentials. Paused-writer change/reset cases observe the database advisory wait and prove mutation does not finish mid-attempt. |
| B3: Compose project collision/teardown | A 128-bit random run ID, exclusive `mkdir` lease, label/helper inventory, and lease-labelled helper gate teardown. Inventory errors fail closed. Collision proof preserves a pre-existing marker and exact standalone helper; a same-ID concurrent invocation refuses while the lease exists. |

## Executed evidence

`docs/evidence/1096-compose-final.log`, `1096-final-gates.log`, and `1096-collision-proof.log` are sanitized records of commands executed at `d7130c5f620495047cd66860045535e2d02b80db`. The Compose run exited 0, the host gates exited 0, and the collision refusals deliberately exited 1 while preserving fixtures. The runtime used only rootless Docker data/socket/temp paths under `/home/devashish/c1096r`; it did not use the full shared Docker daemon.

The later evidence/documentation commit `f92a6d793443f52bcb5df2276022eee072a9f16b` changes no implementation: `git diff --quiet d7130c5f..f92a6d79 -- backend scripts compose.yaml` exited 0. The corresponding tree identities are equal: `backend=9a60e9e96dd25475d630391acaba46134054fb4b`, `scripts=4833607c05df21c494a7f58a579ee20ebc0caa52`, and `compose.yaml=5fb38227de7b3bb2f85ec2d8556611d0a490381a`. Thus the committed logs remain execution evidence for the exact build/runtime/test source, while not claiming independent ATX execution.

The acceptance run exercised all eleven listed real-Postgres subtests, including the six pre-existing serialization cases plus bootstrap transaction, output failure/single claimant, paused consumer change/reset, and unread-delivery invalidation. It also passed migration, private-network, auth, key, database-outage, and cleanup checks. After completion: matching containers=0, volumes=0, networks=0, all `clawrium1096-*` task containers=0, all task volumes=0, and the private rootless socket/process were absent after graceful shutdown.

The integration runner stops its own disposable Compose server before its destructive suite and uses only that random project's private `database` network and `clawrium` database. It does not attach to or mutate an owner stack. No passwords, request bodies, cookies, DSNs, or key material occur in the committed evidence.

## Manual self-attestation

I inspected the final access lifecycle and verifier cleanup source for the reported B1/B2/B3 and coordinator defects. Generated passwords remain encrypted at rest with the installation key; account/delivery bootstrap is one transaction; delivery deletion commits before any terminal plaintext write; PostgreSQL advisory locking keeps reset/change from completing during an output attempt; and a failed delivery attempt is intentionally recovered by the documented local reset rather than retrying a possibly exposed credential. The verifier acquires an exclusive local lease before Docker mutation, refuses marker/resource/helper collisions and inventory errors, and removes only a helper carrying its own lease label; the passing local gates and rootless acceptance above are the manual quality/security validation. This is self-attestation, not an independent review or a claimed ATX score.

## Review history and next review scope

Retained completed ATX results are: `6b740aed-0476-49f8-b529-b47925444c9b` rendered 2/5/wrapper 2.5/5; `d4d8fd07-da47-471a-8115-e146f6a30308` rendered 2/5/wrapper 3/5; `b6b9819d-4ddb-4b3a-b918-20aa9ea8c6c8` rendered 2/5/wrapper 2.5/5 with no blockers; `74e7018d-b35a-4775-9349-fdbca4644b55` rendered 3/5/wrapper 3/5 with no blockers; and `1c62ba5a-46b9-48d3-b198-a49f34bc356c` rendered 2/5/wrapper 2.5/5 with B1/B2/B3 above. None is relabeled as final or passing.

The requested final sequential ATX review did not create a revision or result: at 2026-12-18T19:25:42-08:00, `atx review request --worktree ric03uec/clawrium-1096-admin-access` failed before submission while opening ATX's own database migration with `database or disk is full (13)`. The current workspace has no review-enabled configuration and coordinator discovery found no ATX MCP request-review transport. Read-only diagnostics showed `/` at 100% blocks while `/home` had 273G free; no shared daemon, ATX database, or unrelated data was changed. Under the applicable manual clause, this is the transport-unavailable fallback: self-attestation consists of the source inspection above, full Go test/vet/build/config gates, rootless live Compose acceptance, deterministic PostgreSQL tests, collision fixtures, and PR testing documentation. Historical ratings remain historical; no final ATX rating is claimed. A later ATX retry is optional after transport recovery.
