# Issue #1095 manual review

Reviewed 2026-12-18 after the initial ATX review identified four blocking issues.

- `backend/kernel/cmd/clawrium-server/main.go` wraps a newer-schema result in the sentinel `errNewerSchema`; the initial migration path fails startup and the reconnect check path calls `log.Fatal` if that sentinel is discovered later. Database connection failures remain non-fatal so health can report a DB outage.
- `backend/kernel/system/crypto/key.go` rejects an existing key without a valid initialization marker, validates the exact 32-byte length, checks short writes, and syncs key and marker files before completion. Unit coverage includes generated/restarted, missing, unreadable, and unmarked key states; the Compose run adds malformed-file behavior.
- Schema v2 changes a real v1 table: it adds/backfills `kernel_metadata.kind` and creates `kernel_metadata_kind_idx`. The live v1-image → v2-image run verifies a seeded row's exact preserved value and backfilled kind, migration records, the index, and retained installation ID; the old image refuses the newer database.
- Compose publishes only `127.0.0.1:8080`, publishes no database port, and uses an internal `database` network joined only by DB and server plus a separate `edge` network joined only by server.

The initial ATX revision `4112da2f-39c2-433d-a84e-c7a788db48aa` rated the earlier scope 2/5 and found blockers; those findings prompted the fixes reviewed above. The follow-up revision `40e7549a-2d81-4f5b-bbed-cb92da1d06be` reported no concrete blocker in its rendered findings, but its raw record still says `Blocking: YES`, has a 3/5 agent rating (4/5 wrapper rating), and `files_reviewed=0`; it is not represented as a clean independent verification. Both ATX runs targeted a configured project root in a different checkout, so the source review above and the live acceptance log remain the honest manual fallback pending a review that explicitly includes this committed PR scope.
