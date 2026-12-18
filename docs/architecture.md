# Kernel scaffold architecture

Issue #1095 introduces the smallest server-side boundary for the rebuilt product:

- `backend/kernel/cmd/clawrium-server` is the Go kernel process and the future owner of all persisted state and host actions.
- Like the reference platform's `backend/api`, the kernel separates HTTP boundaries under `apps/` from reusable infrastructure under `system/`: this issue establishes `apps/health` and `system/crypto`. Future server features add sibling apps rather than accumulating route logic in the executable.
- `compose.yaml` owns two services: the loopback-published kernel and an internal-only Postgres 17 image with pgvector. Postgres is attached only to the private `database` network; the server alone also joins the `edge` network for its loopback-published health endpoint.
- `clawrium-db` and `clawrium-key` are named volumes. Normal `docker compose down` retains them; only `down -v` removes them.
- Schema migration is versioned in the `schema_migrations` table and is applied transactionally by the kernel at startup. The image embeds the schema compatibility version at build time; it upgrades older schemas and refuses to run against a newer database schema.
- The encryption-key volume has a durable initialization marker. An empty volume creates a 32-byte Go `crypto/rand` key once; a later missing or unreadable key is fatal rather than silently replaced.

There are deliberately no users, API clients, host operations, playbook execution, command-line client, or browser UI in this issue. The image packages Ansible only so later kernel work can depend on a known runtime; `/healthz` reports the discovered executables.
