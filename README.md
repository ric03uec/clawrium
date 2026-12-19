# Clawrium

> **Refactor in progress — do not use this repository yet.**

Clawrium is being rebuilt as a client-server product. The previous Python
product is [legacy and unsupported](https://github.com/ric03uec/clawrium/tree/legacy-v26.11.0).

The legacy source, its full Git history, and its published packages remain
available at the [`legacy-v26.11.0`](https://github.com/ric03uec/clawrium/tree/legacy-v26.11.0)
tag. No new legacy release is planned.

This repository intentionally contains only the starting point for the new
project. The new server, CLI, GUI, documentation, and deployment stack will
arrive in later v26.12.1 issues.

## Run the server locally (Linux)

With Docker Engine and Docker Compose installed, start the complete stack with one command:

```bash
docker compose up --build -d
```

The kernel is reachable only on the local machine at `http://127.0.0.1:8080/healthz`. Postgres has no published host port. Compose creates persistent named volumes for Postgres and the kernel encryption key; `docker compose down` stops and removes the services while retaining that data. To deliberately discard all data and create a fresh install, use `docker compose down -v`.

The health response includes the kernel version, database state, pgvector status, and the actual installed `ansible` and `ansible-playbook` versions. The image includes Ansible for later milestones but this scaffold runs no playbooks.

At first start the kernel uses Go's `crypto/rand` to generate a 32-byte encryption key in its persistent key volume with mode `0600`. If the initialized key later becomes missing, unreadable, or malformed, startup fails deliberately rather than replacing it.

## Development

```bash
go test ./...
go vet ./...
docker compose -f compose.yaml config
./scripts/verify-compose.sh
```
