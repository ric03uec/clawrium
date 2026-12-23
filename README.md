# Clawrium

Clawrium is a self-hosted **control plane**. Its **server** contains the
kernel, stores controller state in Postgres, serves the browser GUI, and is
the only component that performs host operations. `clawctl` is an HTTP client
to that server; it never opens SSH to a host.

A **host** is a managed Ubuntu machine. A **sandbox** is an independently
named, server-owned SSH identity and a dedicated unprivileged account that the
kernel can install on one or more ready hosts. An **install** creates that
account and verifies a connection with the sandbox key. A **sync** reconciles
the sandbox's current key on an installed host. Providers, agents, and
integrations are not manageable in this release; their browser pages are
placeholders.

The legacy Python product is unsupported. Its source and history remain at the immutable [`legacy-v26.11.0`](https://github.com/ric03uec/clawrium/tree/legacy-v26.11.0) tag.

## Release status

Build the server and `clawctl` from the same checkout of `main` to use the host
and sandbox commands below. For source-free installation of the publicly
released current version, follow [the v26.12.3 release runbook](docs/release.md).

## Install on Ubuntu x86_64

Use two machines for this walkthrough. The **control-plane machine** runs
Docker and serves the GUI on `127.0.0.1:8080`. The **target host** is the
Ubuntu machine you want to manage over SSH. Run commands on the control-plane
machine unless a step names the target. The Docker build provides Go, Node,
Ansible and the kernel's SSH client; the target does not need Docker, Go,
Ansible, or `clawctl`. If using a cloud image, give the control-plane VM a 30
GB system disk so Docker has room to pull images and build the server.

On a clean Ubuntu machine, install the required local tools, start Docker, and
open a new login shell after adding yourself to the Docker group. If your
Ubuntu release does not provide `docker-compose-v2`, install Docker Engine and
its Compose plugin from Docker's official Ubuntu repository before continuing.

```bash
sudo apt-get update
sudo apt-get install -y git curl ca-certificates docker.io docker-compose-v2
sudo systemctl enable --now docker
sudo usermod -aG docker "$USER"
```

Log out and back in so Docker recognizes the new group membership. In an empty directory you own, verify Docker access and clone the source:

```bash
uname -m  # expected: x86_64
command -v git docker
docker compose version
docker run --rm hello-world
git clone --branch main --single-branch https://github.com/ric03uec/clawrium.git clawrium-main
cd clawrium-main
git rev-parse --short HEAD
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

Build and start the server and database. These commands use the Compose project name `clawrium-main` throughout.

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

Open `http://127.0.0.1:8080`, sign in as `admin` with the private bootstrap password, and change it. After changing the password, use the new one for subsequent sign-ins.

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

Select this server and sign in. The client keeps its configuration for this walkthrough outside the checkout. `sign-in` prompts without echo; `--password-stdin` is available for automation, but never pass a password as an argument.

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

Prepare the target first. It must be an Ubuntu x86_64 machine that you are
authorized to administer, have `python3` and a reachable `sshd`, and allow the
control-plane machine to connect to its SSH port. The initial setup needs
`sudo` on the target: it creates the enrolled SSH user and the narrowly scoped
root helper used later for sandbox account provisioning. A clean target needs
no other utility. On the target, an administrator can run:

```bash
sudo apt-get update
sudo apt-get install -y openssh-server python3 sudo
sudo systemctl enable --now ssh
```

Then run the following commands from the checkout. Replace the examples with
the target's reachable address as seen **from the server** and the intended SSH
user. `--port` defaults to `22`; `--user` defaults to `clawrium`.

```bash
export CLAWRIUM_CONFIG_DIR="$HOME/.config/clawrium-main"
host_name=ubuntu-build-01
host_address=192.0.2.10
host_user=clawrium
./bin/clawctl host create "$host_address" --port 22 --user "$host_user" --alias "$host_name" --label role=builder
```

`host create` prints the chosen host name, an enrollment ID, and a
one-time setup block containing only the kernel-generated public key. In a
private interactive terminal, copy that exact printed block to the intended
host and execute it there as an administrator (the block uses `sudo` when
necessary). Do not reconstruct it, save it in a ticket or shell history, or
run it on an unverified machine. Keep the enrollment ID only in your active
terminal, then validate and initialize using the name printed by the server:

```bash
read -rp 'Enrollment ID printed by host create: ' enrollment_id
./bin/clawctl host validate "$host_name" "$enrollment_id"
./bin/clawctl host initialize "$host_name" "$enrollment_id"
./bin/clawctl host check "$host_name"
./bin/clawctl host describe "$host_name"
./bin/clawctl hosts
```

`validate` verifies SSH, the pinned machine identity, and `ubuntu/x86_64`
without registering the host. `initialize` registers it and follows the fixed
initialization operation. A subsequent `host check` performs a fresh bounded
observation; `describe` and `hosts` display the stored readiness and
observation time without rechecking. If initialization fails after
registration, correct the stated condition and retry with
`./bin/clawctl host initialize "$host_name"`.

The signed-in browser offers the same host workflow at
`http://127.0.0.1:8080/hosts`: use **Add host**, select a host from the
inventory for its detail view, and use its actions and operation logs. **Check
host** samples the host now. The detail view labels the current observation
separately from **Last known state**, which is retained when a current check is
unreachable. Its **Sandboxes** tab shows sandbox associations and links to
their detail pages. The **Providers**, **Agents**, and **Integrations**
navigation pages are placeholders.

## Create and install a sandbox

A sandbox is not a container or VM. It is a catalogue record in the control
plane, an SSH key held by the kernel, and—after installation—one dedicated,
unprivileged Ubuntu account on each associated host. The server creates and
keeps the private key encrypted; neither the browser, `clawctl`, nor the host
receives it. `clawctl sandbox describe` shows its public-key fingerprint,
derived identifier, and account name without exposing key material.

There are two controller-managed access credentials. The **host access key**
is generated and owned by the kernel when a host is enrolled; it authenticates
the server to the enrolled controller/host SSH account for host operations and
`host rotate-key` replaces it. The target's SSH server has its own host
identity, which the kernel pins during validation and verifies on every later
connection; it is not the host access key. The **sandbox key** is generated
and owned by the kernel for each sandbox; it authenticates the server as that
sandbox's dedicated account after installation. `sandbox edit --replace-keys`
makes a new sandbox key, and `sandbox sync` puts the current key on each
existing host. The enrolled controller/host SSH account—not a sandbox
account—has passwordless `sudo` only for the two controller-installed sandbox
provision/remove helpers. Sandbox accounts have no general sudo access.

The current default maximum is **3 hosts per new sandbox**. Installed,
in-progress, configured, and failed associations reserve an installation slot
until removed. Check the server setting; change it only if the default for
future sandboxes should change:

```bash
export CLAWRIUM_CONFIG_DIR="$HOME/.config/clawrium-main"
./bin/clawctl settings get
./bin/clawctl settings set default-max-install-count 3
```

Create a sandbox and install it on the ready host. The optional
`--max-install-count` is a whole number of 1 or more and overrides the current
default. The operation prints an ID that can be matched in the host and
sandbox operation history.

```bash
export CLAWRIUM_CONFIG_DIR="$HOME/.config/clawrium-main"
sandbox_name=build-sandbox
./bin/clawctl sandbox create "$sandbox_name" --description 'Build isolation' --label purpose=build --max-install-count 3
./bin/clawctl sandbox install "$sandbox_name" --host "$host_name"
./bin/clawctl sandbox describe "$sandbox_name"
./bin/clawctl sandbox logs "$sandbox_name" --host "$host_name"
```

Installing asks the kernel to use the host access key to create the dedicated
account and its authorized key, then proves it can connect using the sandbox
key. It creates that account's home directory and SSH authorization on the
target; it does not copy application data, install an agent, or make
providers, integrations, or agents available. The one-time host setup already
installed the root helper, so no additional target packages or manual sandbox
key copy are needed.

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

For normal deletion, the kernel first verifies the pinned host, uninstalls its
sandbox associations, removes only its managed access and state through its
fixed workflow, then removes the controller record. `clawctl` asks you to type
the exact current host name:

```bash
export CLAWRIUM_CONFIG_DIR="$HOME/.config/clawrium-main"
./bin/clawctl host delete "$host_name"
# At the prompt, type the exact current value of $host_name.
```

### If normal deletion reports an unreachable host

If ordinary deletion reports that the host is unreachable, its record remains.
Wait for the host and retry normal deletion. If the record must be removed
now, use force deletion and type the exact current host name when prompted.
This removes the host and its operation history from the server without
contacting the machine. Save the host-specific **Operator cleanup command**
that `clawctl` prints.

```bash
./bin/clawctl host delete "$host_name" --force
```

When that same host is reachable again, review the printed command and run it
locally on that host as the enrolled user or root. Do not invent a generic
cleanup command or run it on another machine. After verifying the machine
identity, it removes the marker-verified sandbox accounts and their homes,
the controller-generated public-key lines from the enrolled user's
`~/.ssh/authorized_keys`, and that user's
`~/.config/clawrium/host-state.json`; it does not delete unrelated accounts,
keys, or data. Forced deletion therefore leaves this targeted cleanup as the
operator's responsibility.

## Sandbox recovery, maintenance, and removal

To recover an installed sandbox after replacing its key, run a sync for every
host listed by `sandbox describe`. Sync reaches the account with its own
recorded sandbox key, updates that account's authorized keys, and verifies the
current key. If it can no longer reach the account with that key, run install
again to recover it. A failed install or sync can be retried after correcting
the stated condition; do not assume an interrupted remote operation did not
make a change.

```bash
./bin/clawctl sandbox edit "$sandbox_name" --replace-keys
./bin/clawctl sandbox sync "$sandbox_name" --host "$host_name"
./bin/clawctl sandbox logs "$sandbox_name" --host "$host_name"
```

Uninstalling a sandbox removes its dedicated account and home directory from
one host, then removes that association from the server. It therefore removes
data stored in that sandbox account's home directory. It does not remove the
host, its enrolled user, other sandbox accounts, or unrelated host data.

```bash
./bin/clawctl sandbox uninstall "$sandbox_name" --host "$host_name"
```

To delete a sandbox entirely, `clawctl` accepts its display name or immutable
identifier, displays the current host inventory, then asks you to type the
exact current display name. The deletion uninstalls it from every associated
host and deletes its catalogue record and operation history. If an uninstall
fails, the sandbox remains so that you can correct the host and retry; there
is no sandbox force-delete command.

```bash
./bin/clawctl sandbox delete "$sandbox_name"
# At the prompt, type exactly: build-sandbox
```

For an already reviewed unattended deletion, add
`--confirm-name "$sandbox_name"`; it must be the current display name even if
the command used the immutable identifier.

In the browser, use `http://127.0.0.1:8080/sandboxes` to create and select a
sandbox. Its detail page has **Overview**, **Hosts**, and **Settings** tabs:
the Hosts tab shows each association, offers install, sync, and uninstall
actions, and exposes the matching operation details; Settings changes metadata,
limits, keys, or deletes the sandbox. A host detail page has **Overview**,
**Sandboxes**, **Logs**, and **Settings** tabs; its Sandboxes tab shows the same
associations and its Logs tab includes their operation history. Browser
deletion presents the host inventory for confirmation.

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

For implementation and release detail, see [the architecture notes](docs/architecture.md) and [the release runbook](docs/release.md).
