# Issue #1095 Compose acceptance evidence

Run this real-Linux-Docker evidence suite from the repository root:

```bash
./scripts/verify-compose.sh
```

The script starts an isolated Compose project with a fresh named volume and uses bounded retries that fail on exhaustion. Every healthy retry asserts HTTP 200 plus version `26.12.1`, connected database, pgvector, and the expected discovered `ansible` / `ansible-playbook` versions; it confirms Postgres has no host port and only joins the private database network while the kernel binds `127.0.0.1` and is the sole edge-network member.

It builds a schema-v1 image to create the original database and then builds a distinct schema-v2 image against that same persisted database, proving the transactional upgrade path and retained data without a runtime migration bypass. It also confirms that schema-v1 refuses the now-newer schema-v2 database. The suite stops Postgres and observes an HTTP 503/unhealthy response, restores it and observes recovery, performs an ordinary `docker compose down` and `up` to verify both seeded DB data and the identical initialized key survive recreation, then tests missing, a genuinely unreadable regular key under UID/GID 65534, a non-regular key path, and a malformed initialized key. Its trap removes evidence volumes after the test; production operators use ordinary `docker compose down` to retain them.

## Recorded run

On 2026-12-18, a Linux Docker Engine 29.10.2 / Docker Compose v5.8.1 run of `./scripts/verify-compose.sh` exited 0 with `compose acceptance checks passed`; its full command transcript is [`1095-compose-final.log`](1095-compose-final.log). The healthy response recorded kernel version `26.12.1`, `database: connected`, `pgvector_enabled: true`, and `ansible [core 2.14.18]` / `ansible-playbook [core 2.14.18]`; during the deliberate DB outage it returned HTTP 503 with `status: unhealthy` and `pgvector_enabled: false`, then recovered after Postgres restarted.

The same run built a schema-v1 image, inserted the `upgrade_probe` v1 row, then built the schema-v2 image against that same volume and recorded schema migration 2, a preserved installation identifier, a preserved `upgrade_probe` value, the v2 `kind=system` backfill, and the v2 `kernel_metadata_kind_idx` index. It also built the schema-v1 image against that upgraded database and recorded its explicit refusal of newer schema 2, observed no published Postgres port, asserted one server member on the edge network and two members on the private database network, verified that ordinary down left no services and the following up preserved the seeded DB row plus identical key checksum, rejected a deleted key, a genuinely unreadable root-owned regular key when run as UID/GID 65534, a non-regular key path, and a malformed 31-byte key without replacement, and ended with no Compose project services or volumes left by the isolated test cleanup.

| Issue criterion | Evidence |
| --- | --- |
| One-command Linux start | README command and clean-volume Compose run |
| Health/version/DB/pgvector/Ansible | Bounded live HTTP 200 health assertion for all expected fields and executable versions |
| Bootstrap, persistence, upgrade | Distinct schema-v1 and schema-v2 image builds, migration rows, and retained installation ID |
| Local-only server; private DB | Resolved Compose config plus live port and network assertions |
| DB outage and recovery | Live HTTP 503 followed by recovered health |
| Clean shutdown/persistent normal data | Live ordinary `down` then `up` proves no services remain and seeded DB data plus identical key survive; README documents normal `down` versus `down -v` |
| Encryption-key lifecycle | Unit tests plus live missing, unreadable regular-file (UID/GID 65534), non-regular, and malformed initialized-key refusal checks |
