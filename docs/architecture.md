# Architecture

Clawrium is a self-hosted control plane. One server holds every definition and
performs every host operation; `clawctl` and the browser are its HTTP clients.

## Components

- `backend/kernel/cmd/clawrium-server` starts the Go kernel. Each package under
  `backend/kernel/apps/` owns one HTTP boundary:
  - `access`: the sole-admin account and sessions.
  - `operations`: host enrollment, initialization, checks, key rotation, moves,
    deletion and operation history.
  - `sandboxes`: sandbox records and keys, install, sync, uninstall, the browser
    terminal and settings.
  - `agents`: the agents defined inside sandboxes. It acts on no host.
  - `providers`: model-service credentials, stored encrypted and never returned.
  - `dashboard`: the read-only fleet totals (`GET /api/dashboard`).
  - `activity`: the latest 50 recorded actions (`GET /api/activity`, paged,
    newest first). The other apps write each record in the transaction that
    saves the change, after removing credentials from any failure reason.
    `clawctl` does not read it.
  - `health` and `gui`: service state and the embedded browser export.
- `backend/kernel/system/` holds reusable primitives, including encryption-key
  lifecycle.
- `backend/kernel/cmd/clawrium-admin` is a machine-local command for initial
  password delivery and password recovery, not a network API.
- `backend/client/cmd/clawctl` with `backend/client/apps/clawctl` is the HTTP
  client. It never opens SSH to a host.
- `src/` is the browser GUI, exported as static files and embedded in the server
  image. There is no Node service.

## Host operations

The server reaches hosts over SSH with pinned host identities, using shipped
Ansible playbooks and fixed commands; there is no general command runner for
clients. A host is Ubuntu x86_64. A person runs a generated setup script on it
once, which creates the account the server signs in with and two root helpers
that add and remove sandbox accounts.

A sandbox is an unprivileged account with its own SSH key. Changes to agents and
providers are recorded on the server and reach a host only when its sandbox is
installed or synced there.

## Deployment and data

- The Compose installation runs the server and Postgres. Postgres is on a
  private `database` network with no host port. By default the server's port is
  bound to loopback; the HTTPS overlays replace it with Caddy.
- `clawrium-db` holds Postgres data. `clawrium-key` holds the key that encrypts
  provider credentials and sandbox keys, and `clawrium-hosts` holds the
  per-host SSH keys and known hosts. The source Compose file keeps both on
  `clawrium-key`. `docker compose down` retains the volumes. A missing,
  unreadable or malformed key after initialization is fatal rather than
  silently replaced.
- The schema is versioned in `schema_migrations` and migrated in transactions at
  startup. A server upgrades older schemas and refuses a newer one.
