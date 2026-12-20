# Clawrium

> **Refactor in progress — do not use this repository yet.** Clawrium is under
> active rebuild; the instructions below describe the released scaffold, not a
> fleet management product.

Clawrium is a self-hosted control plane in its first usable release. It runs a
server whose **kernel** stores state in Postgres, serves an authenticated
browser GUI, and exposes the same access boundary to the `clawctl` HTTP client.
There is one bootstrap administrator (`admin`).

The previous Python product is **legacy and unsupported**. Its source and
history remain at the immutable
[`legacy-v26.11.0`](https://github.com/ric03uec/clawrium/tree/legacy-v26.11.0)
tag; its Python installation and commands are not instructions for this
product.

## What is available now

- A Docker Compose Linux server with persistent Postgres state and a persistent
  kernel encryption key.
- The browser GUI, served by the kernel at the server URL.
- One `admin` account: bootstrap sign-in, password change, logout, and
  machine-local password recovery.
- The released `clawctl` client for Linux and macOS, which can select a server,
  sign in, inspect status, change the password, and sign out.
- Optional HTTPS: managed public certificates, an explicitly trusted internal
  CA, or operator-supplied PEM files.

Hosts, providers, agents, integrations, additional users, and roles are not
available in this release. `clawctl hosts`, `clawctl providers`, and `clawctl
agents` intentionally report unavailable. In the terminology used here, a
**host** would run an **agent**; a **provider** is an external model or API
backend. Host, provider, and agent management are all unavailable. The
server/kernel/control plane currently provides only its own access and
administration boundary.

## Run a fresh local source checkout

Use this only for a fresh local project created from this checkout. It is
separate from any existing install and its Compose state: do not run these
commands in, copy into, or reuse an existing install directory. The tracked
[`build/.env.example`](build/.env.example) is a starter file; `build/.env` is ignored by Git and
must remain owner-only.

From the checkout root, make the private file without replacing an existing
configuration, then edit it in a trusted local editor. Set
`CLAWRIUM_ADMIN_PASSWORD` to a private password of 12--72 bytes before the
first start. The default port is loopback-only at `127.0.0.1:8080`; choose a
free number for `CLAWRIUM_PORT` if needed. `CLAWRIUM_DB_PASSWORD` is not used
by the source Compose file, but must be a distinct private value that is safe
in both dotenv and PostgreSQL URI syntax if you later use
`build/docker-compose.install.yml`. Do not put either password in a command
argument.

```bash
(
set -euo pipefail
cd build
test ! -e .env || { printf '%s\n' 'Refusing to overwrite existing .env' >&2; exit 1; }
umask 077
cp .env.example .env
chmod 0600 .env
${EDITOR:-vi} .env
)
```

Use one explicit project name for this source checkout in every lifecycle
command. The first start builds the server and GUI from the current checkout:

```bash
(
set -euo pipefail
cd build
project=clawrium-source
docker compose -p "$project" -f docker-compose.yml --env-file .env up -d --build --wait
docker compose -p "$project" -f docker-compose.yml --env-file .env ps
)
```

Open `http://127.0.0.1:8080` (or the selected `CLAWRIUM_PORT`) in a browser,
choose **Sign in**, and use username `admin` with the bootstrap password from
the private `.env`. Change it after first sign-in: a later password change does
not update `.env`, so its original bootstrap value can become stale and must
not be treated as authoritative. For the same source project, use these
commands to inspect, stop, and start it again:

```bash
(
set -euo pipefail
cd build
docker compose -p clawrium-source -f docker-compose.yml --env-file .env ps
docker compose -p clawrium-source -f docker-compose.yml --env-file .env stop
docker compose -p clawrium-source -f docker-compose.yml --env-file .env start --wait
)
```

To remove this fresh source project’s containers while retaining its named
volumes, from the checkout root run `(cd build && docker compose -p
clawrium-source -f docker-compose.yml --env-file .env down)`. Run the
first-start command again when a rebuild is wanted.

The immutable `v26.12.2` release predates this source-checkout template and
the `build/` layout. Do not try to download `build/.env.example` or these
current-checkout Compose paths from that tag; the released-install instructions
below intentionally retain their historical filenames and URLs.

## Install a local Linux server

These instructions use only immutable published inputs for `v26.12.2`. They
are for a Linux machine with Bash, `curl`, `od`, `tr`, `printf`, `mkdir`,
`install`, `grep`, `sha256sum`, Docker Engine, and the Docker Compose plugin.
The optional HTTPS download block also uses `chmod`. No source checkout,
Python, Node, or local build is needed. The ordinary local install does not
require the HTTPS overlays; those overlays require Compose plugin v2.24.4 or
newer because they use Compose `!reset`.

The default binds the server to loopback only, so it is reachable on this
machine at `http://127.0.0.1:8080` and Postgres has no host port. To use a
different local port, set `CLAWRIUM_PORT` in the private `.env` to a free port
number before starting; the binding remains `127.0.0.1:PORT`.

Run each shell block below directly in an **interactive Bash terminal**. Each
uses a parenthesized subshell: errors abort that block, while your terminal's
stdin remains available for password prompts and its working directory/PATH are
not changed. Every later block explicitly returns to the known install path.

Create an empty, private install directory. The generated database and initial
admin passwords are distinct hexadecimal values, are never printed, and the
owner-only `.env` file is not something to commit, share, `source`, or feed to
untrusted shell code. The bootstrap dotenv is only an initial input: after an
admin password change it is not authoritative.

```bash
(
set -euo pipefail
install_dir="$HOME/clawrium-26.12.2"
server_port=8080                   # use the same chosen port in later local URLs
mkdir -m 0700 -- "$install_dir"       # fails if this path already exists
cd -- "$install_dir"                  # failure stops before .env is written
curl -fLO https://raw.githubusercontent.com/ric03uec/clawrium/v26.12.2/compose.install.yaml

umask 077
db_password=$(od -An -N20 -tx1 /dev/urandom | tr -d ' \n')
admin_password=$(od -An -N20 -tx1 /dev/urandom | tr -d ' \n')
test "${#db_password}" -eq 40
test "${#admin_password}" -eq 40
test "$db_password" != "$admin_password"
{
  printf '%s\n' 'CLAWRIUM_IMAGE=ghcr.io/ric03uec/clawrium'
  printf '%s\n' 'CLAWRIUM_VERSION=26.12.2'
  printf 'CLAWRIUM_PORT=%s\n' "$server_port"
  printf 'CLAWRIUM_DB_PASSWORD=%s\n' "$db_password"
  printf 'CLAWRIUM_ADMIN_PASSWORD=%s\n' "$admin_password"
} > .env
unset db_password admin_password

docker compose -f compose.install.yaml --env-file .env up -d --wait
curl -fsS "http://127.0.0.1:$server_port/healthz"
)
```

`CLAWRIUM_IMAGE` is the repository name only; `compose.install.yaml` appends
`CLAWRIUM_VERSION` to form
`ghcr.io/ric03uec/clawrium:26.12.2`. Do not replace that tag with a mutable tag.
The health response should identify version `26.12.2` and a connected database.

Open `http://127.0.0.1:PORT` in a browser (replace `PORT` with the
`CLAWRIUM_PORT` chosen above), choose **Sign in**, enter username
`admin`, and read the initial password from the private `.env` you just
created. Change it after first sign-in. The GUI and `clawctl` use the same
admin account but have independent sessions; signing out revokes only the
current session.

Sessions expire after 12 hours. Five failed sign-in attempts from one address
cause a one-minute block. Passwords must be 12 through 72 bytes. A password
change immediately makes the old password unusable, keeps the caller's session,
and revokes every other session. A machine-local reset revokes all sessions.
Changing or resetting the password does not update `.env`: its bootstrap admin
value is then stale and must not be used as an authority.

If the password is lost, recover it only from the machine that runs Compose.
This command reads a replacement on standard input, never in an argument or
output, and revokes all sessions:

```bash
(
set -euo pipefail
install_dir="$HOME/clawrium-26.12.2"
cd -- "$install_dir"
test -f compose.install.yaml && test -f .env
pw=''
trap 'unset pw' EXIT
read -rsp 'New admin password: ' pw
printf '\n'
printf '%s' "$pw" | docker compose -f compose.install.yaml --env-file .env exec -T server clawrium-admin reset-password --password-stdin
)
```

## Install and use `clawctl`

Download exactly one released client matching the Linux architecture. The
following block supports `x86_64`/`amd64` and `aarch64`/`arm64`, verifies the
published checksum, and installs the binary without a source build:

```bash
(
set -euo pipefail
install_dir="$HOME/clawrium-26.12.2"
cd -- "$install_dir"
case "$(uname -m)" in
  x86_64|amd64) clawctl_arch=amd64 ;;
  aarch64|arm64) clawctl_arch=arm64 ;;
  *) printf 'Unsupported Linux architecture: %s\n' "$(uname -m)" >&2; exit 1 ;;
esac
clawctl_asset="clawctl-linux-$clawctl_arch"
curl -fLO "https://github.com/ric03uec/clawrium/releases/download/v26.12.2/$clawctl_asset"
curl -fLO https://github.com/ric03uec/clawrium/releases/download/v26.12.2/checksums.txt
grep "  $clawctl_asset$" checksums.txt | sha256sum -c -
install -d -m 0755 "$HOME/.local/bin"
install -m 0755 "$clawctl_asset" "$HOME/.local/bin/clawctl"
"$HOME/.local/bin/clawctl" version
)
```

It should print `26.12.2`. For a client on the same machine, use an isolated,
owner-only client state directory rather than changing an existing default
configuration; `CLAWRIUM_CONFIG_DIR` is the supported override.

```bash
(
set -euo pipefail
install_dir="$HOME/clawrium-26.12.2"
server_port=8080                   # match CLAWRIUM_PORT in the private .env
cd -- "$install_dir"
install -d -m 0700 .clawctl-config
export CLAWRIUM_CONFIG_DIR="$PWD/.clawctl-config"
clawctl_bin="$HOME/.local/bin/clawctl"
test -x "$clawctl_bin"
"$clawctl_bin" server set "http://127.0.0.1:$server_port"
"$clawctl_bin" sign-in
"$clawctl_bin" status
"$clawctl_bin" password change
"$clawctl_bin" sign-out
)
```

`sign-in` and `password change` prompt without echo. For automation, the
documented forms are `clawctl sign-in --password-stdin` (one password line) and
`clawctl password change --password-stdin` (current password, then new
password, on two lines). Never put passwords in command-line arguments.
`clawctl` stores the selected server, opaque session cookie, and, only for a
deliberately private-CA server, the optional CA-file path in owner-only local
configuration. Client and server must share a `YY.MM` release prefix; this
README uses matching `26.12.2` artifacts.

The browser GUI is the same URL, `http://127.0.0.1:8080`. It has no separate
Node service or GUI container.

## HTTPS (optional)

HTTPS is configuration support, not a reason to expose a local test install.
Do not change DNS, firewalls, trust stores, or request a public certificate
just to test this project. The default loopback installation above is the
recommended local setup.

For a real deployment, first fetch every overlay input from the same immutable
tag. Do this in the install directory, then use exactly one mode below:

```bash
(
set -euo pipefail
install_dir="$HOME/clawrium-26.12.2"
cd -- "$install_dir"
curl -fLO https://raw.githubusercontent.com/ric03uec/clawrium/v26.12.2/compose.https.yaml
curl -fLO https://raw.githubusercontent.com/ric03uec/clawrium/v26.12.2/compose.https.internal.yaml
curl -fLO https://raw.githubusercontent.com/ric03uec/clawrium/v26.12.2/compose.https.supplied.yaml
mkdir -p deploy/https
for file in Caddyfile.managed Caddyfile.internal Caddyfile.supplied validate-and-run.sh; do
  curl -fLo "deploy/https/$file" "https://raw.githubusercontent.com/ric03uec/clawrium/v26.12.2/deploy/https/$file"
done
chmod 0755 deploy/https/validate-and-run.sh
)
```

- **Managed public HTTPS:** for a DNS name you control, with its A/AAAA records
  pointing to the host and externally reachable HTTP/HTTPS ports. Caddy obtains
  and renews the public ACME certificate. This is supported configuration; it
  has not been verified here by issuing a public certificate.

  ```bash
  (
  set -euo pipefail
  cd -- "$HOME/clawrium-26.12.2"
  CLAWRIUM_DOMAIN=clawrium.example.net CLAWRIUM_ACME_EMAIL=ops@example.net \
    docker compose -f compose.install.yaml -f compose.https.yaml --env-file .env up -d --wait
  )
  ```

- **Internal HTTPS:** for an IP address or internal hostname without public
  trust. Caddy uses its internal CA; every browser and `clawctl` client must
  explicitly trust the exported CA root. Keep certificate verification enabled
  and configure `clawctl server set https://host:443 --ca-file /path/to/root.pem`.

  ```bash
  (
  set -euo pipefail
  cd -- "$HOME/clawrium-26.12.2"
  CLAWRIUM_ADDRESS=10.0.0.5 \
    docker compose -f compose.install.yaml -f compose.https.internal.yaml --env-file .env up -d --wait
  )
  ```

- **Supplied certificate:** provide an operator-managed DNS certificate and
  private key as existing absolute paths; they are mounted read-only and the
  operator renews them.

  ```bash
  (
  set -euo pipefail
  cd -- "$HOME/clawrium-26.12.2"
  CLAWRIUM_DOMAIN=clawrium.example.net \
    CLAWRIUM_TLS_CERT_FILE=/secure/path/fullchain.pem \
    CLAWRIUM_TLS_KEY_FILE=/secure/path/privkey.pem \
    docker compose -f compose.install.yaml -f compose.https.supplied.yaml --env-file .env up -d --wait
  )
  ```

For every HTTPS overlay, `CLAWRIUM_HTTP_PORT` and `CLAWRIUM_HTTPS_PORT` accept
normal Compose port inputs. Use `127.0.0.1:PORT` to keep a custom port on
loopback; a bare `PORT` binds all interfaces. The overlays remove the kernel's
host port and publish the proxy instead.

## Data and lifecycle

The `clawrium-db` volume holds Postgres state and `clawrium-key` holds the
kernel encryption key. HTTPS modes also retain Caddy account/certificate state
in `clawrium-caddy-data` and `clawrium-caddy-config`. A normal, scoped stop
removes containers but retains those volumes:

```bash
(
set -euo pipefail
cd -- "$HOME/clawrium-26.12.2"
docker compose -f compose.install.yaml --env-file .env down
)
```

Use the same file list when stopping an HTTPS mode. Removing volumes destroys
the database and encryption material; do that only as a deliberate fresh-start
decision, not as routine cleanup.

For architecture and release detail, see [the architecture notes](docs/architecture.md)
and [the release runbook](docs/release.md). Those documents are supplementary:
the local install, sign-in, client, and recovery steps above stand on their own.
