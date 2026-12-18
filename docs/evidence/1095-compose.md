# Issue #1095 Compose acceptance evidence

Run this real-Linux-Docker evidence suite from the repository root:

```bash
./scripts/verify-compose.sh
```

The script starts an isolated Compose project with a fresh named volume, asserts the live `/healthz` response (version, database, pgvector, and discovered Ansible runtime), confirms Postgres has no host port and only joins the private database network while the kernel binds `127.0.0.1` and is the sole edge-network member, then verifies data survives a server restart.

It builds a schema-v1 image to create the original database and then builds a distinct schema-v2 image against that same persisted database, proving the transactional upgrade path and retained data without a runtime migration bypass. It also confirms that schema-v1 refuses the now-newer schema-v2 database. The suite stops Postgres and observes an HTTP 503/unhealthy response, restores it and observes recovery, deletes an initialized key and then makes the key path unreadable to confirm both explicit refusal paths, and finally performs normal `down` and asserts no project services remain. Its trap removes evidence volumes after the test; production operators use ordinary `docker compose down` to retain them.

## Recorded run

On 2026-12-18, a Linux Docker Engine 29.10.2 / Docker Compose v5.8.1 run of `./scripts/verify-compose.sh` exited 0 with `compose acceptance checks passed`; its full command transcript is [`1095-compose-final.log`](1095-compose-final.log). The healthy response recorded kernel version `26.12.1`, `database: connected`, `pgvector_enabled: true`, and `ansible [core 2.14.18]` / `ansible-playbook [core 2.14.18]`; during the deliberate DB outage it returned HTTP 503 with `status: unhealthy` and `pgvector_enabled: false`, then recovered after Postgres restarted.

The same run built a schema-v1 image, inserted the `upgrade_probe` v1 row, then built the schema-v2 image against that same volume and recorded schema migration 2, a preserved installation identifier, a preserved `upgrade_probe` value, the v2 `kind=system` backfill, and the v2 `kernel_metadata_kind_idx` index. It also built the schema-v1 image against that upgraded database and recorded its explicit refusal of newer schema 2, observed no published Postgres port, asserted one server member on the edge network and two members on the private database network, rejected a deleted key, an unreadable key path, and a malformed 31-byte key without replacement, and ended with no Compose project services or volumes left by the isolated test cleanup.

| Issue criterion | Evidence |
| --- | --- |
| One-command Linux start | README command and clean-volume Compose run |
| Health/version/DB/pgvector/Ansible | Live JSON captured by the Compose suite |
| Bootstrap, persistence, upgrade | Distinct schema-v1 and schema-v2 image builds, migration rows, and retained installation ID |
| Local-only server; private DB | Resolved Compose config plus live port and network assertions |
| DB outage and recovery | Live HTTP 503 followed by recovered health |
| Clean shutdown/persistent normal data | `down` assertion in isolated suite; README documents normal `down` versus `down -v` |
| Encryption-key lifecycle | Unit tests plus live missing and unreadable initialized-key refusal checks |
