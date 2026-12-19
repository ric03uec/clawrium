# Issue #1096 validation ledger

Reviewed against `7ebdd7f6560c73e346d9a5d657e577f534a3e245..HEAD` before the
final independent ATX request. This is a source-and-runtime validation ledger,
not an ATX rating or a replacement for the later operator hand check.

## Acceptance matrix

| # | Criterion | Source inspection | Passing runtime evidence |
|---|---|---|---|
| 1 | First start creates the fixed admin and delivers a supplied or encrypted generated password once | `access.Bootstrap`, `writeInitialPassword`, `ConsumeInitialPassword` | `verify-compose.sh`: `auth bootstrap, one-time delivery...`; `TestConsumeInitialPasswordIsOneTimeAndPrivate` |
| 2 | Health and sign-in are the only unauthenticated routes | `Service.Handler` | `TestHealthIsOnlyUnauthenticatedRoute`; Compose unauthenticated protected request returned 401 |
| 3 | Correct admin sign-in works and wrong password has a clear failure | `Authenticate`, `signIn` | Compose correct/wrong sign-in checks; `TestPostgresAccountSerialization/old_password_sign-in_cannot_survive_a_queued_password_change` |
| 4 | Password change immediately rejects the old password and ends other sessions | `ChangePassword` locks account then deletes other session rows | Compose multi-session revocation checks; real-Postgres `current_session_survives_and_other_sessions_are_revoked` and `old_password_sign-in_cannot_survive_a_queued_password_change` |
| 5 | No account create/rename/remove interface exists; database permits only admin | migration constraints and no account-management route/command | Compose attempted second-account insert failed |
| 6 | Logout revokes; sessions expire after documented 12 hours | `revoke`, `SessionLifetime`, README | Compose logout and forced-expiry checks |
| 7 | Passwords are never stored or logged as plaintext | bcrypt hash, AES-GCM delivery file, no password logging paths | `TestConsumeInitialPasswordIsOneTimeAndPrivate`; Compose run completed without credential output |
| 8 | Failed sign-ins are per-address rate limited | `failed`, `blocked`, `clientIP` | `TestFiveFailuresTemporarilyBlockAnAddress`; Compose returned 429 after five failures |
| 9 | Machine-local documented reset revokes sessions | `clawrium-admin reset-password --password-stdin`, README | Compose local recovery check and revoked-cookie check |

## Coordinator regression matrix

| Concern | Evidence |
|---|---|
| Old-password sign-in racing a password change cannot leave a surviving session | Real PostgreSQL row-lock queue test `TestPostgresAccountSerialization/old_password_sign-in_cannot_survive_a_queued_password_change` passed. It waits for `pg_stat_activity` lock state before release; it is not a sleeps-only race. |
| Parallel password updates serialize and revalidate current credentials | Real PostgreSQL test `parallel_password_updates_serialize_and_revalidate` passed. The second call uses the retained caller session but must re-read the updated row and fails stale-current-password validation. |
| An already revoked request cannot change a password after an account-lock wait | Real PostgreSQL test `revoked_in-flight_session_cannot_mutate_after_waiting_for_account_lock` passed. It revokes the token while the operation is visibly waiting on the same `FOR UPDATE` row lock. |
| Pending bootstrap delivery is invalidated on change and reset | Real PostgreSQL test `password_change_and_reset_remove_an_unread_bootstrap_delivery` passed. |
| One-time delivery remains recoverable on output and decryption errors | `TestInitialPasswordOutputFailureDoesNotConsumeDelivery` and `TestInitialPasswordDecryptFailureDoesNotConsumeDelivery` passed. |
| One-time delivery has a single atomic claimant | `TestInitialPasswordIsClaimedByOnlyOneConsumer` passed; the implementation claims with rename before decrypt/output. |

## Live validation record

The full redacted stdout/stderr transcripts are retained at
`/tmp/clawrium1096it9276-postgres-integration.log`,
`/tmp/clawrium1096-final-gates.log`, and
`/tmp/clawrium1096-compose-acceptance.log`. They contain no passwords,
request bodies, cookies, or installation-key bytes. The recorded exits were:

- isolated real-Postgres integration: 0; its cleanup check reported zero
  matching containers;
- diff check, `go test ./...`, `go vet ./...`, both Go builds, and Compose
  config: 0;
- `./scripts/verify-compose.sh`: 0. Its random project was
  `clawrium109621587`; its ending `down -v --remove-orphans` removed both
  containers and networks. A post-run `docker ps -a` and `docker volume ls`
  query for that exact project produced no results.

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
ATX. Review-enabled configuration is absent, so this ledger documents the
manual fallback used while an explicit final ATX review is requested after the
settled commit. No ATX rating is claimed here until that independent result is
retained.
