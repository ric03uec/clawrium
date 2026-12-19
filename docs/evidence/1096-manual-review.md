# Issue #1096 validation ledger

Reviewed against `7ebdd7f6560c73e346d9a5d657e577f534a3e245..6fbd74065bf155341f0ed4750b2b1d0750a5f835`
before the final independent ATX request. This is a source-and-runtime validation
ledger, not an ATX rating or a replacement for the later operator hand check.

## Acceptance matrix

| # | Criterion | Source inspection | Passing runtime evidence |
|---|---|---|---|
| 1 | First start creates the fixed admin and delivers a supplied or encrypted generated password once | `access.Bootstrap`, `writeInitialPassword`, `ConsumeInitialPassword` | `verify-compose.sh`: `auth bootstrap, one-time delivery...`; `TestConsumeInitialPasswordIsOneTimeAndPrivate` |
| 2 | Health and sign-in are the only unauthenticated routes | `Service.Handler` | `TestHealthIsOnlyUnauthenticatedRoute`; Compose unauthenticated protected request returned 401 |
| 3 | Correct admin sign-in works and wrong password has a clear failure | `Authenticate`, `signIn` | Compose correct/wrong sign-in checks; real-Postgres queued change and queued reset sign-in cases |
| 4 | Password change immediately rejects the old password and ends other sessions | `ChangePassword` locks account then deletes other session rows | Compose multi-session revocation checks; real-Postgres `current_session_survives_and_other_sessions_are_revoked` and `old_password_sign-in_cannot_survive_a_queued_password_change` |
| 5 | No account create/rename/remove interface exists; database permits only admin | migration constraints and no account-management route/command | Compose attempted second-account insert failed |
| 6 | Logout revokes; sessions expire after documented 12 hours | `revoke`, `SessionLifetime`, README | Compose logout and forced-expiry checks |
| 7 | Passwords are never stored or logged as plaintext | bcrypt hash, AES-GCM delivery file, no password logging paths | `TestConsumeInitialPasswordIsOneTimeAndPrivate`; Compose run completed without credential output |
| 8 | Failed sign-ins are per-address rate limited | `failed`, `blocked`, `clientIP` | `TestFiveFailuresTemporarilyBlockAnAddress`; Compose returned 429 after five failures |
| 9 | Machine-local documented reset revokes sessions | `clawrium-admin reset-password --password-stdin`, README | Compose local recovery and revoked-session check; real-Postgres queued-reset sign-in case |

## Coordinator regression matrix

| Concern | Evidence |
|---|---|
| Old-password sign-in racing a password change cannot leave a surviving session | Real PostgreSQL row-lock queue test `TestPostgresAccountSerialization/old_password_sign-in_cannot_survive_a_queued_password_change` passed. It waits for `pg_stat_activity` lock state before release; it is not a sleeps-only race. |
| Old-password sign-in racing a reset cannot leave a surviving session | Real PostgreSQL row-lock queue test `TestPostgresAccountSerialization/old_password_sign-in_cannot_survive_a_queued_reset` passed and asserts the resulting session count is zero. |
| Parallel password updates serialize and revalidate current credentials | Real PostgreSQL test `parallel_password_updates_serialize_and_revalidate` passed. The second call uses the retained caller session but must re-read the updated row and fails stale-current-password validation. |
| An already revoked request cannot change a password after an account-lock wait | Real PostgreSQL test `revoked_in-flight_session_cannot_mutate_after_waiting_for_account_lock` passed. It revokes the token while the operation is visibly waiting on the same `FOR UPDATE` row lock. |
| Pending bootstrap delivery is invalidated on change and reset | Real PostgreSQL test `password_change_and_reset_remove_an_unread_bootstrap_delivery` passed. |
| One-time delivery remains recoverable on output and decryption errors | `TestInitialPasswordOutputFailureDoesNotConsumeDelivery` and `TestInitialPasswordDecryptFailureDoesNotConsumeDelivery` passed. |
| One-time delivery has a single atomic claimant | `TestInitialPasswordIsClaimedByOnlyOneConsumer` passed; the implementation claims with rename before decrypt/output. |

## Live validation record

The current-source runtime evidence is committed in
`docs/evidence/1096-compose-final.log` and `docs/evidence/1096-final-gates.log`.
It was executed at `6fbd74065bf155341f0ed4750b2b1d0750a5f835` (the code commit
immediately before the documentation/evidence commit). The rootless isolated
Compose run exited 0, ran all six named `TestPostgresAccountSerialization`
subtests through its private database network, and reported zero matching
containers, zero matching volumes, and a stopped private daemon. The host-side
diff check, full Go tests, vet, both builds, and Compose config exited 0.

`docs/evidence/1096-readiness-rerun.log` remains retained evidence of the
earlier shared-daemon capacity failure; it is not presented as successful
current-source proof. The final rootless run used task-owned data and temporary
paths under `/home/devashish/c1096r`, not the shared Docker daemon.

The Compose test is live evidence for the stack surface; the row-lock tests
are live evidence for transactional ordering. Source inspection above records
which code provides each property rather than treating either script as proof
by itself.

## Review reconciliation and scope

The retained ATX revision `6b740aed-0476-49f8-b529-b47925444c9b` is completed
(rendered 2/5, wrapper 2.5/5). Its sign-in-race observation predates the
committed `Authenticate` account-row `FOR UPDATE` behavior and is now directly
reconciled by the deterministic real-Postgres queue test above, rather than by
an assertion alone. Its two delivery-ordering warnings are addressed by
`4c147995` (restore delivery after failed decrypt/output) and `5b3f92d6`
(atomic rename claim); the new output-error test closes the previously missing
runtime evidence.

ITX remains prohibited by the owner, but that prohibition does not prohibit
ATX. Review-enabled configuration is absent. ATX revision
`d4d8fd07-da47-471a-8115-e146f6a30308` independently reviewed the earlier
committed range through `7854981c`, rendered 2/5 (wrapper 3/5), and correctly
blocked release because the PostgreSQL test could skip and was not wired into
the required Compose gate. The follow-up commit makes that test mandatory in
`verify-compose.sh`, using the isolated private database network and an offline
read-only Go module cache. A final sequential ATX review is required for the
follow-up range; no final rating is claimed until it completes.

ATX follow-up `b6b9819d-4ddb-4b3a-b918-20aa9ea8c6c8` completed against
`7ebdd7f..f083bee9`, rendered 2/5 (wrapper 2.5/5), and reported no blocking
issues. Its retained warnings identified shared live-server database state and
DSN-in-container metadata; `7045e9c5` stops the server during the destructive
suite and mounts the DSN as a mode-0600 temporary secret file instead. No new
ATX rating is claimed for that last narrow remediation; the completed review
handle and its attribution are retained above. A single full-range ATX request
for the exact settled source and committed artifacts remains required; its
result must be recorded without inventing a rating. The owner/operator hand
check remains a later, separate action.
