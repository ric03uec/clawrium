# Clawrium

> **Current main is source software.** The host workflow below is built from a fresh checkout of current `main`; it is not a claim about a published release.

Clawrium is a self-hosted **control plane**. Its **server** contains the kernel, stores controller state in Postgres, serves the browser GUI, and is the only component that performs host operations. `clawctl` is an HTTP client to that server. A **host** is a managed Ubuntu machine; an **agent** would run on a host, and a **provider** is an external model or API backend. Agents and providers are not implemented or configured by this guide.

The legacy Python product is unsupported. Its source and history remain at the immutable [`legacy-v26.11.0`](https://github.com/ric03uec/clawrium/tree/legacy-v26.11.0) tag.

## Release status

The latest published GitHub release is [`v26.12.1`](https://github.com/ric03uec/clawrium/releases/tag/v26.12.1). It predates the current-main host lifecycle. Do not download a published `clawctl` binary and expect `host create`, `host validate`, `host initialize`, `host check`, `host edit`, or `host delete` to exist. This README instead builds both server and `clawctl` from the same verified checkout, whose development version is currently `26.12.2`.

## Clean Ubuntu x86_64 source install

This is one independently followable, isolated path for a new Ubuntu x86_64 control-plane machine. It needs Git, Docker Engine, and Docker Compose v2; the Docker build supplies Node, Go, Ansible, and the SSH client, so Ubuntu does not need a system Go installation. It binds the server only to `127.0.0.1`.

On a clean Ubuntu machine, install the required local tools, start Docker, and
open a new login shell after adding yourself to the Docker group. If your
Ubuntu release does not provide `docker-compose-v2`, install Docker Engine and
its Compose plugin from Docker's official Ubuntu repository before continuing.

Use an empty directory that you own. These commands deliberately refuse a dirty checkout and use a unique Compose project, so they do not inspect or alter another installation.

```bash
set -euo pipefail
sudo apt-get update
sudo apt-get install -y git curl ca-certificates docker.io docker-compose-v2
sudo systemctl enable --now docker
sudo usermod -aG docker "$USER"
printf '%s\n' 'Start a new login shell now, then resume below.'
exit
```

In that new login shell, verify Docker access and obtain the fresh checkout:

```bash
set -euo pipefail
uname -m | grep -qx 'x86_64'
command -v git docker
docker compose version
docker run --rm hello-world
git clone https://github.com/ric03uec/clawrium.git clawrium-main
cd clawrium-main
git fetch --prune origin main
git switch --detach origin/main
test "$(git rev-parse HEAD)" = "$(git rev-parse origin/main)"
test -z "$(git status --porcelain)"
printf 'Verified current main: %s\n' "$(git rev-parse --short HEAD)"
```

Create the private bootstrap file once. In the editor, set
`CLAWRIUM_ADMIN_PASSWORD` to a private 12--72-byte admin password. Do not put
it in command arguments, commit the file, or copy it to a host.

```bash
(
set -euo pipefail
cd build
test ! -e .env || { printf '%s\n' 'Refusing to overwrite build/.env' >&2; exit 1; }
umask 077
cp .env.example .env
chmod 0600 .env
${EDITOR:-vi} .env
)
```

Build and start the kernel from that checkout. `clawrium-main` is just an
example project name: retain one unique name for this installation in every
Compose command.

```bash
(
set -euo pipefail
cd build
project=clawrium-main
docker compose -p "$project" -f docker-compose.yml --env-file .env up -d --build --wait
docker compose -p "$project" -f docker-compose.yml --env-file .env ps
curl -fsS http://127.0.0.1:8080/healthz
)
```

Open `http://127.0.0.1:8080`, sign in as `admin` with the private bootstrap password, and change it. A later password change does not update `build/.env`; that bootstrap value is then stale and is not an authority.

Build a matching client from the same commit with Docker's Go image. The result is a static Linux x86_64 binary at `bin/clawctl`; `bin/` is ignored by Git. This source build and the source-built server share the same development release prefix.

```bash
(
set -euo pipefail
install -d -m 0700 bin
docker run --rm --user "$(id -u):$(id -g)" --env HOME=/tmp --env GOPATH=/tmp/go --env GOCACHE=/tmp/go-build \
  --volume "$PWD:/src" --workdir /src golang:1.26-bookworm \
  sh -ceu 'CGO_ENABLED=0 go build -trimpath -o bin/clawctl ./backend/client/cmd/clawctl'
test -x bin/clawctl
./bin/clawctl version
)
```

Set an isolated client state directory, select this server, sign in, and prove the client/server surface before managing hosts. `sign-in` prompts without echo; `--password-stdin` is available for automation, but never pass a password as an argument.

```bash
(
set -euo pipefail
client_state="$HOME/.config/clawrium-main"
install -d -m 0700 "$client_state"
export CLAWRIUM_CONFIG_DIR="$client_state"
./bin/clawctl server set http://127.0.0.1:8080
./bin/clawctl sign-in
./bin/clawctl status
./bin/clawctl --help
)
```

`clawctl` stores only the selected server, an opaque session cookie, and (for an intentionally private CA) a CA-file path in owner-only local state. The browser and client have separate sessions. Sessions expire after 12 hours; five failed sign-ins from one address cause a one-minute block.

## Add and manage one host

The only supported host platform is **Ubuntu x86_64** (`ubuntu/x86_64`). Other operating systems and architectures are discovered during validation and refused. The kernel, not `clawctl`, creates and owns the managed SSH key, pins the host identity, runs fixed platform-specific workflows, and retains controller artifacts. `clawctl` never opens SSH to the host.

Prepare the target first. It must be an Ubuntu x86_64 machine that you are authorized to administer, have `python3` and a reachable `sshd`, and allow the control-plane machine to connect to its SSH port. On the target, an administrator can run:

```bash
sudo apt-get update
sudo apt-get install -y openssh-server python3 sudo
sudo systemctl enable --now ssh
```

Then run the following commands from the verified checkout. Replace the examples with that target's reachable address and intended SSH user. `--port` defaults to `22`; `--user` defaults to `clawrium`.

```bash
export CLAWRIUM_CONFIG_DIR="$HOME/.config/clawrium-main"
host_name=ubuntu-build-01
host_address=192.0.2.10
host_user=clawrium
./bin/clawctl host create "$host_name" "$host_address:22" --user "$host_user" --label role=builder
```

`host create` prints an enrollment ID and a one-time setup block containing only the kernel-generated public key. In a private interactive terminal, copy that exact printed block to the intended host and execute it there as an administrator (the block uses `sudo` when necessary). Do not reconstruct it, save it in a ticket or shell history, or run it on an unverified machine. Keep the enrollment ID only in your active terminal, then validate and initialize:

```bash
export CLAWRIUM_CONFIG_DIR="$HOME/.config/clawrium-main"
./bin/clawctl host validate "$host_name" 'enrollment-id-printed-by-create'
./bin/clawctl host initialize "$host_name" 'enrollment-id-printed-by-create'
./bin/clawctl host check "$host_name"
./bin/clawctl host describe "$host_name"
./bin/clawctl hosts
```

The literal placeholder above is not a credential to reuse: replace it twice with the ID just printed by your own `host create`. `validate` verifies SSH, the pinned machine identity, and `ubuntu/x86_64` without registering the host. `initialize` registers it and follows the fixed initialization operation. A subsequent `host check` performs a fresh bounded observation; `describe` and `hosts` display the stored readiness and observation time without rechecking. If initialization fails after registration, correct the stated condition and retry with `./bin/clawctl host initialize "$host_name"`.

The signed-in browser offers the same workflow at
`http://127.0.0.1:8080/hosts`: use **Add host**, select a host from the
inventory for its detail view, and use its actions and operation logs. **Check
host** samples the host now. The detail view labels the current observation
separately from **Last known state**, which is retained when a current check is
unreachable. The **Providers**, **Agents**, and **Integrations** navigation
pages are placeholders; their management is not available yet.

Update only the metadata you intend to change. Reinitialize reapplies the
fixed workflow, rotate-key replaces only the kernel-managed SSH credential,
and logs display operation history.

```bash
export CLAWRIUM_CONFIG_DIR="$HOME/.config/clawrium-main"
./bin/clawctl host edit "$host_name" --label environment=staging
./bin/clawctl host edit "$host_name" --name ubuntu-builder-primary
host_name=ubuntu-builder-primary
./bin/clawctl host reinitialize "$host_name"
./bin/clawctl host rotate-key "$host_name"
./bin/clawctl host logs "$host_name"
./bin/clawctl host check "$host_name"
```

An address move is optional and needs an independently reviewed target. It
verifies the candidate machine identity; if it differs, `clawctl` displays the
candidate address, platform, and identity and prompts for the current host
name. For a reviewed noninteractive move, use `--confirm-name` with that exact
current name.

```bash
./bin/clawctl host edit "$host_name" --address 'new-host.example:22'
```

For normal deletion, the kernel first verifies the pinned host, removes only its managed access and state through its fixed workflow, then removes the controller record. You must type the exact host name, or supply it explicitly for an unattended, already-reviewed action:

```bash
export CLAWRIUM_CONFIG_DIR="$HOME/.config/clawrium-main"
./bin/clawctl host delete "$host_name" --confirm-name "$host_name"
```

### Forced deletion is deliberately narrow

Try ordinary deletion first. If it reports an unreachable host and advertises
force eligibility, use `--force`; it is not appropriate for authentication,
host-identity, input, or cleanup failures. The direct force command selects the
forced deletion path: it removes the controller record but does **not** reach
the offline host. On success, `clawctl` prints one exact, host-specific
`Operator cleanup command`.

```bash
export CLAWRIUM_CONFIG_DIR="$HOME/.config/clawrium-main"
./bin/clawctl host delete "$host_name" --force --confirm-name "$host_name"
```

When that same host is reachable again, review the printed command and run it locally on that host as the enrolled user or root. Do not invent a generic cleanup command or run it on another machine. The returned command removes only the controller-generated public-key lines from that enrolled user's `~/.ssh/authorized_keys` and that user's `~/.config/clawrium/host-state.json`; it does not delete the user, unrelated keys, or other data. Forced deletion therefore leaves this targeted cleanup as the operator's responsibility.

## Recovery and lifecycle

If the admin password is lost, recover only from the machine that owns this isolated Compose project. The replacement is read from standard input and is never an argument or output; it revokes all sessions.

```bash
(
set -euo pipefail
cd build
pw=''
trap 'unset pw' EXIT
read -rsp 'New admin password: ' pw
printf '\n'
printf '%s' "$pw" | docker compose -p clawrium-main -f docker-compose.yml --env-file .env exec -T server clawrium-admin reset-password --password-stdin
)
```

A scoped stop retains persistent Postgres and kernel-key volumes:

```bash
(
set -euo pipefail
cd build
docker compose -p clawrium-main -f docker-compose.yml --env-file .env down
)
```

Do not add `-v` unless you have independently decided to permanently destroy this installation's database and encryption key. For the same checkout, start again with the earlier `up -d --build --wait` command.

## Optional HTTPS

The source checkout includes supported Compose overlays for a real deployment.
They remove the kernel's loopback host port and publish Caddy instead; use the
same `-p clawrium-main` project and `--env-file .env` arguments. Do not expose
the local test installation merely to exercise these modes.

- **Managed public HTTPS** requires a DNS name you control, its A/AAAA records
  pointing at this machine, and externally reachable ports 80 and 443. Caddy
  obtains and renews the public certificate; this is configuration support,
  not evidence that public certificate issuance or browser trust has been
  tested here.

  ```bash
  (
  set -euo pipefail
  cd build
  CLAWRIUM_DOMAIN=clawrium.example.net CLAWRIUM_ACME_EMAIL=ops@example.net \
    docker compose -p clawrium-main -f docker-compose.yml -f docker-compose.https.yml --env-file .env up -d --build --wait
  )
  ```

- **Internal HTTPS** is for an IP address or internal hostname. Caddy uses its
  own internal CA; every browser and `clawctl` client must explicitly trust
  the exported root. Keep certificate verification enabled and select the
  server with `clawctl server set https://host:443 --ca-file /path/to/root.pem`.

  ```bash
  (
  set -euo pipefail
  cd build
  CLAWRIUM_ADDRESS=192.0.2.20 \
    docker compose -p clawrium-main -f docker-compose.yml -f docker-compose.https.internal.yml --env-file .env up -d --build --wait
  )
  ```

- **Supplied-certificate HTTPS** mounts operator-managed, absolute PEM paths
  read-only; the operator is responsible for renewal.

  ```bash
  (
  set -euo pipefail
  cd build
  CLAWRIUM_DOMAIN=clawrium.example.net \
  CLAWRIUM_TLS_CERT_FILE=/secure/path/fullchain.pem \
  CLAWRIUM_TLS_KEY_FILE=/secure/path/privkey.pem \
    docker compose -p clawrium-main -f docker-compose.yml -f docker-compose.https.supplied.yml --env-file .env up -d --build --wait
  )
  ```

Agents, providers, integrations, additional users, and roles are outside this local source-install path.

For implementation and release detail, see [the architecture notes](docs/architecture.md) and [the release runbook](docs/release.md).
