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

The browser GUI is a static Next export embedded in the kernel image, so production needs no Node or separate GUI process. Building an image requires the Node dependencies declared in `package-lock.json`; use `npm ci && npm run build` to validate the export locally before `docker compose build`.

The health response includes the kernel version, database state, pgvector status, and the actual installed `ansible` and `ansible-playbook` versions. The image includes Ansible for later milestones but this scaffold runs no playbooks.

## HTTPS deployment

The normal `compose.install.yaml` installation remains local-only and publishes
the kernel only on loopback. To expose Clawrium to the internet, use the HTTPS
overlay with a DNS name that you control, whose A/AAAA records already point to
the host, and with external ports 80 and 443 reachable:

```bash
CLAWRIUM_DOMAIN=clawrium.example.net \
CLAWRIUM_ACME_EMAIL=ops@example.net \
CLAWRIUM_VERSION=26.12.2 \
docker compose -f compose.install.yaml -f compose.https.yaml up -d
```

The overlay removes the kernel host port and publishes only Caddy on 80/443.
Caddy obtains and renews a publicly trusted ACME certificate automatically;
the named Caddy volumes retain the certificate and ACME account across normal
restarts. Plain HTTP is redirected before credentials reach the kernel. Do not
put another proxy in front of this stack unless it is configured to preserve
HTTPS end-to-end and you have separately reviewed that boundary.

If issuance fails, Caddy remains unavailable rather than falling back to an
unencrypted sign-in route. Inspect its logs with `docker compose logs proxy`;
common safe causes are a DNS record not pointing at this host, ports 80/443 not
being reachable, or an invalid/uncontrolled domain. This overlay uses the
Compose `!reset` tag and requires Docker Compose plugin v2.24.4 or newer. Never test a client with
TLS verification disabled: browsers and `clawctl` should use
`https://clawrium.example.net` normally once public issuance succeeds.

For an IP address or an internal hostname with no public domain, choose the
explicit private-CA mode instead:

```bash
CLAWRIUM_ADDRESS=10.0.0.5 docker compose -f compose.install.yaml -f compose.https.internal.yaml up -d
```

This uses Caddy's internal CA. It is encrypted but not publicly trusted; every
browser and `clawctl` host must explicitly trust the operator-exported Caddy CA
root before connecting. It is not evidence that a public-domain deployment is
trusted.

For an operator-managed certificate and key, use the supplied-PEM overlay:

```bash
CLAWRIUM_DOMAIN=clawrium.example.net \
CLAWRIUM_TLS_CERT_FILE=/secure/path/fullchain.pem \
CLAWRIUM_TLS_KEY_FILE=/secure/path/privkey.pem \
docker compose -f compose.install.yaml -f compose.https.supplied.yaml up -d
```

Both PEM paths are required and are mounted read-only. In this mode the
operator, not Caddy, is responsible for certificate renewal and replacement.

For a source-free installation, download the install overlay and its Caddyfile
from the same immutable release tag before starting; do not use a branch URL:

```bash
curl -fLO https://raw.githubusercontent.com/ric03uec/clawrium/v26.12.2/compose.install.yaml
curl -fLO https://raw.githubusercontent.com/ric03uec/clawrium/v26.12.2/compose.https.yaml
mkdir -p deploy/https
curl -fLo deploy/https/Caddyfile.managed https://raw.githubusercontent.com/ric03uec/clawrium/v26.12.2/deploy/https/Caddyfile.managed
curl -fLo deploy/https/validate-and-run.sh https://raw.githubusercontent.com/ric03uec/clawrium/v26.12.2/deploy/https/validate-and-run.sh
chmod 0755 deploy/https/validate-and-run.sh
```

## Initial admin access and recovery

The first successful database bootstrap creates exactly one account, named `admin`. By default its random password is encrypted with the persistent installation key and held as a one-time pending delivery in the private application database. From the machine running Compose, reveal it once after the stack is healthy:

```bash
docker compose exec -T server clawrium-admin initial-password
```

The machine-local command commits consumption before attempting terminal output, so a generated password is never retried after an output or ambiguous-commit failure. Terminal I/O and database commit cannot be made atomic: if the command reports a delivery failure, treat that generated password as unavailable and use the machine-local reset command below to establish a known password. Password changes and resets serialize with delivery attempts and clear any unread delivery. No readable password is persisted or written to service logs. To set the initial password yourself instead, export `CLAWRIUM_ADMIN_PASSWORD` before the very first `docker compose up` (use a secret manager or an untracked environment file, never a checked-in Compose value).

All routes except `GET /healthz` and `POST /api/auth/sign-in` require the `clawrium_session` HttpOnly cookie issued by sign-in. Sessions expire after 12 hours. `POST /api/auth/password` accepts `current_password` and `new_password`, retains the caller's session, and revokes every other session. `POST /api/auth/logout` revokes the caller's session. Five failed sign-ins from an address cause a one-minute temporary block.

If the password is lost, a machine-local operator can reset it and revoke every session without exposing a network recovery route:

```bash
read -rsp 'New admin password: ' pw; printf '%s' "$pw" | docker compose exec -T server clawrium-admin reset-password --password-stdin; unset pw
```

Use at least 12 characters. The command reads the password on standard input rather than a command-line argument; it does not print it.

## Terminal client

`clawctl` is a self-contained Go binary for operator Linux and macOS systems;
it does not require Python, Ansible, or a system C runtime. Build it with
`make client-build` (which uses `CGO_ENABLED=0`; release artifact packaging is
a later milestone).

```bash
clawctl server set http://127.0.0.1:8080
clawctl sign-in                 # hidden password prompt
clawctl status
clawctl password change         # hidden current/new password prompts
clawctl sign-out
```

For the deliberate internal-CA mode only, retain normal certificate validation
and name the exported Caddy root explicitly: `clawctl server set
https://host:443 --ca-file /secure/caddy-root.pem`. Do not use this option for
the managed public-DNS mode; its normal public trust needs no extra client
configuration.

For noninteractive use, `clawctl sign-in --password-stdin` reads one password
from standard input. `clawctl password change --password-stdin` reads current
and new passwords as two lines. Passwords are never command-line arguments,
output, or persistent local data. The local server address and opaque session
cookie are atomically stored in the OS configuration directory (typically
`~/.config/clawrium/clawctl.json` on Linux and
`~/Library/Application Support/clawrium/clawctl.json` on macOS) with
owner-only permissions (override the directory for automation with
`CLAWRIUM_CONFIG_DIR`). Unsafe credential-file permissions are rejected.

Setup, help, and version remain available before sign-in. `status` prints
useful health diagnostics before sign-in, but deliberately exits nonzero with
a `clawctl sign-in` hint until the protected server session check succeeds; a
saved cookie is never considered proof of a valid session. `hosts`,
`providers`, and `agents` intentionally report unavailable and exit nonzero
until later milestones implement fleet behavior.

The compatibility rule is explicit: client and server must share their
`YY.MM` release prefix (for example, `26.12.x`). `status` warns for a
different or malformed server version while still showing diagnostics.

At first start the kernel uses Go's `crypto/rand` to generate a 32-byte encryption key in its persistent key volume with mode `0600`. If the initialized key later becomes missing, unreadable, or malformed, startup fails deliberately rather than replacing it.

## Development

```bash
make full-test
```

`make full-test` runs the immutable GUI/tracking checks, TypeScript and Go
checks, real Compose/Postgres/auth/CLI integration, and a disposable
loopback-only SSH target. It is the required local release gate. For a
source-free production installation and the repeatable tag-based publication
process, see [docs/release.md](docs/release.md).
