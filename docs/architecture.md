# Kernel scaffold architecture

Clawrium is an actively rebuilt, self-hosted control-plane scaffold. The
current boundary deliberately implements server access and administration, not
host, provider, or agent operations.

- `backend/kernel/cmd/clawrium-server` starts the Go kernel. The kernel's
  `apps/` package owns HTTP boundaries: `apps/health` reports service state,
  `apps/access` owns the sole-admin account and session boundary, and
  `apps/gui` serves the built browser export. Reusable primitives live in
  `system/`, including encryption-key lifecycle and versioning.
- `backend/kernel/cmd/clawrium-admin` is a machine-local administrative
  command used for initial-password delivery and password recovery; it is not
  a network recovery API.
- `backend/client/cmd/clawctl` and `backend/client/apps/clawctl` provide the
  released HTTP client. It selects a server, signs in as `admin`, reports
  status, changes the password, and signs out. Host/provider/agent commands
  intentionally report unavailable.
- The Compose installation runs the kernel and Postgres. Postgres is on the
  private `database` network with no host port; the kernel joins the `edge`
  network and, in the default install, binds its HTTP port to loopback. The
  browser GUI is static content embedded in the kernel image, not a separate
  Node service.
- `clawrium-db` retains Postgres state and `clawrium-key` retains the kernel
  encryption key. Normal `docker compose down` retains them. The key volume has
  a durable initialization marker: a missing, unreadable, or malformed
  initialized key is fatal rather than silently replaced.
- Schema migration is versioned in `schema_migrations` and applied
  transactionally at kernel startup. A server upgrades older schemas and
  refuses a newer database schema.

Future work may add operation-specific apps and control-plane behavior, but it
does not exist in this release. The image includes Ansible as a prepared
runtime dependency; this scaffold does not execute playbooks.
