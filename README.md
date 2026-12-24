# Clawrium

Clawrium is a self-hosted **control plane** for running Codex agents on your
own Ubuntu machines. You add a Codex provider, create a Codex agent in a
sandbox and give it the provider. When you install or sync the sandbox on a
host, the agent is installed there with its credentials and reaches its model.

## Terms

| Term | Meaning |
| --- | --- |
| **control plane** | Your Clawrium installation: the server and its Postgres database. It holds everything you define. |
| **server** | The program you run with Docker. It serves the HTTP interface and the browser GUI. `clawctl` and the browser are its clients. |
| **kernel** | The part of the server that stores your records and performs every operation on a host. `clawctl` never opens SSH to a host. |
| **host** | An Ubuntu x86_64 machine that you enroll with the server. |
| **sandbox** | A named, unprivileged user account with its own SSH key, defined on the server and installed on one or more hosts. |
| **agent** | A Codex program, defined with a version and providers inside one sandbox. It lives in that sandbox for its whole life. |
| **provider** | A named Codex credential with a default model. Agents use it to reach the model; several agents can share one. |
| **default provider** | The one of an agent's providers that it uses. |
| **install** | The operation that creates a sandbox's account on a host and puts the sandbox's agent in it. |
| **sync** | The operation that brings an installed sandbox on a host up to date with the server. |

An agent exists on the server as soon as you create it. It **reaches a host only
when its sandbox is installed or synced there**. Creating or editing a provider
or agent changes no machine.

This version has one agent type, Codex, and two provider types:
`codex-chatgpt` (a ChatGPT sign-in file) and `codex-api-key` (an API key). The
only supported host platform is Ubuntu x86_64. Clawrium installs agents; it
does not start or stop them. **Integrations** is marked as later and does nothing yet.

The legacy Python product is unsupported. Its source and history remain at the immutable [`legacy-v26.11.0`](https://github.com/ric03uec/clawrium/tree/legacy-v26.11.0) tag.

## Release status

The latest published release, [v26.12.4](docs/release.md), has no providers or
agents. To use what this README describes, build the server and `clawctl` from
one source checkout, as below.

## Install on Ubuntu x86_64

Use two machines for this walkthrough. The **control-plane machine** runs
Docker and serves the GUI on `127.0.0.1:12000`. The **host** is the Ubuntu
machine where the agent will be installed, reached from the server over SSH.
Run commands on the control-plane machine unless a step names the host. The
Docker build provides Go, Node, Ansible and the kernel's SSH client; the host
does not need Docker, Go, Ansible, Node, Codex, or `clawctl`. If using a cloud
image, give the control-plane VM a 30 GB system disk so Docker has room to pull
images and build the server.

On a clean Ubuntu machine, install the required local tools, start Docker, and
open a new login shell after adding yourself to the Docker group. If your
Ubuntu release does not provide `docker-compose-v2`, install Docker Engine and
its Compose plugin from Docker's official Ubuntu repository before continuing.

```bash
sudo apt-get update
sudo apt-get install -y git make curl ca-certificates docker.io docker-compose-v2
sudo systemctl enable --now docker
sudo usermod -aG docker "$USER"
```

Log out and back in so Docker recognizes the new group membership. In an empty directory you own, verify Docker access and clone the source:

```bash
uname -m  # expected: x86_64
command -v git make docker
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

Build the server from the checkout:

```bash
make build-server
```

Start the server and database. These commands use the Compose project name `clawrium-main` throughout.

```bash
(
set -euo pipefail
cd build
project=clawrium-main
docker compose -p "$project" -f docker-compose.yml --env-file .env up -d --wait
docker compose -p "$project" -f docker-compose.yml --env-file .env ps
curl -fsS http://127.0.0.1:12000/healthz
)
```

Open `http://127.0.0.1:12000`, sign in as `admin` with the private bootstrap password, and change it. After changing the password, use the new one for subsequent sign-ins.

Build a matching client from the same commit. The result is a static Linux x86_64 binary at `bin/clawctl`; `bin/` is ignored by Git. This source build and the source-built server share the same development release prefix.

```bash
make build-cli
./bin/clawctl version
```

Select this server and sign in. The client keeps its configuration for this walkthrough outside the checkout. `sign-in` prompts without echo; `--password-stdin` is available for automation, but never pass a password as an argument.

```bash
(
set -euo pipefail
client_state="$HOME/.config/clawrium-main"
install -d -m 0700 "$client_state"
export CLAWRIUM_CONFIG_DIR="$client_state"
./bin/clawctl server set http://127.0.0.1:12000
./bin/clawctl sign-in
./bin/clawctl status
./bin/clawctl --help
)
```

`clawctl` stores only the selected server, an opaque session cookie, and (for an intentionally private CA) a CA-file path in owner-only local state. The browser and client have separate sessions. Sessions expire after 12 hours; five failed sign-ins from one address cause a one-minute block.

## Add a host

The only supported host platform is **Ubuntu x86_64** (`ubuntu/x86_64`). Other
operating systems and architectures are discovered during validation and
refused.

Prepare the host first. It must be a machine you are authorized to administer,
and the control-plane machine must be able to connect to its SSH port. The
initial setup needs `sudo` on the host: it creates the enrolled SSH user and the
narrowly scoped root helper used later for sandbox account provisioning.

A sandbox with an agent also needs outbound HTTPS from the host: to
`registry.npmjs.org` to download Codex, and to the model service
(`api.openai.com` for an API key; `chatgpt.com` and `auth.openai.com` for a
ChatGPT sign-in file). The server needs `api.openai.com` to check an API key.

On the host, an administrator runs:

```bash
sudo apt-get update
sudo apt-get install -y openssh-server python3 sudo ca-certificates
sudo systemctl enable --now ssh
```

Clawrium cannot sign in to a new machine until you run a setup script on it
once. Run the following commands from the checkout. Replace the examples with
the host's reachable address as seen **from the server**: an IP address or DNS
name, with `:port` only if SSH is not on 22. `--user` names the Clawrium account,
`clawrium` by default. The setup script creates this account on the host. It is
not your own login and does not need to exist yet.

```bash
export CLAWRIUM_CONFIG_DIR="$HOME/.config/clawrium-main"
host_name=ubuntu-build-01
host_address=host.example.ts.net
./bin/clawctl host create "$host_name" "$host_address" --description 'Build machine' --label role=builder
```

`host create` saves the host in the `pending` state and prints its setup script,
which contains only a public key. A pending host is kept until you delete it,
cannot take a sandbox, and can be finished later. Print the script again with
`./bin/clawctl host setup "$host_name"`; it writes the script alone to standard
output, so it can be redirected to a file.

Sign in to the host yourself, with your own account that can use sudo, and run
the script once, by pasting it or with `bash <file>.sh`. It creates the Clawrium
account and lets Clawrium sign in to it with a key. It is safe to run again. Then
come back and validate and initialize:

```bash
./bin/clawctl host validate "$host_name"
./bin/clawctl host initialize "$host_name"
./bin/clawctl host check "$host_name"
./bin/clawctl host describe "$host_name"
./bin/clawctl hosts
```

`validate` has Clawrium sign in and check the machine identity and
`ubuntu/x86_64`. `initialize` finishes the setup and follows the initialization
operation. A subsequent `host check` performs a fresh bounded observation;
`describe` and `hosts` display the stored readiness and observation time without
rechecking. If initialization fails, correct the stated condition and retry with
`./bin/clawctl host initialize "$host_name"`.
`./bin/clawctl dashboard` shows the totals and the latest activity that the
browser's **Fleet dashboard** shows.

The browser offers the same workflow at `http://127.0.0.1:12000/hosts`: **Add
host** saves the host and shows the script, and the host's page offers the script
again, then **Validate host** and **Initialize host**. **Check status** on the
host's **Settings** tab samples the host now. The detail view labels the current observation separately from **Last
known state**, which is retained when a current check is unreachable. Its
**Sandboxes** tab shows the sandboxes on the host and their agents.

## Create a sandbox

Creating a sandbox records its name and encrypted private key on the server.
Nothing changes on a host until you install it.

Clawrium uses two SSH credentials:

- **Host access key.** The kernel creates this key during enrollment and uses it
  to sign in as the enrolled host user for initialization, status checks,
  sandbox installation and removal. The setup script grants that user permission
  to run the two sandbox account-management helpers with `sudo`. The host also
  presents its own SSH identity, which the kernel pins during validation.
- **Sandbox key.** Each sandbox has its own key. The kernel uses it to sign in
  as the sandbox's unprivileged account, both to verify the account and to put
  the agent and its credentials there. The private key stays on the server.
  `sandbox describe` reports the fingerprint.

```bash
export CLAWRIUM_CONFIG_DIR="$HOME/.config/clawrium-main"
sandbox_name=build-sandbox
./bin/clawctl sandbox create "$sandbox_name" --description 'Build isolation' --label purpose=build
```

A sandbox can be installed on **three hosts** by default; failed and
in-progress installs also count. `--max-install-count` (1 or more) sets the
limit for one sandbox, and `./bin/clawctl settings set
default-max-install-count 3` changes the default for new ones.
`./bin/clawctl settings get` shows it.

## Add a Codex provider

There are two provider types. Add the one you have a credential for, or both.
Clawrium keeps its own encrypted copy of the credential and never shows it
again. `./bin/clawctl provider get --types` lists each type's models.

**API key** (`codex-api-key`). `clawctl` prompts for the key without echo, or
reads it from standard input; it is never an argument. The server checks the key
by listing models at `api.openai.com` and saves nothing if that is refused, so
the key needs permission to read models.

```bash
./bin/clawctl provider create codex-key --type codex-api-key
```

**ChatGPT sign-in file** (`codex-chatgpt`). This is the `auth.json` file that
Codex writes when you sign in with ChatGPT, by default `~/.codex/auth.json` on
the machine where you signed in. Put a private copy on the control-plane
machine and name it with `--file`. The file is stored as it is and is not
checked until a sandbox is installed or synced.

```bash
./bin/clawctl provider create codex-signin --type codex-chatgpt --file "$HOME/.codex/auth.json"
```

Both commands accept `--model NAME`, `--description TEXT` and repeated
`--label KEY=VALUE`. Without `--model`, the provider gets its type's default
model. In the browser, use **Add provider** at
`http://127.0.0.1:12000/providers`.

```bash
./bin/clawctl provider get
./bin/clawctl provider describe codex-key
```

## Create an agent in the sandbox

Set `provider_name` to a provider you added.

```bash
provider_name=codex-key   # or codex-signin
./bin/clawctl agent create build-agent --type codex --sandbox "$sandbox_name" --provider "$provider_name"
./bin/clawctl agent describe build-agent
```

A sandbox holds at most one agent of each type, so one Codex agent. An agent
cannot move to another sandbox. To give it both providers, repeat `--provider`;
the first is the default provider unless you add `--default-provider NAME`.
`--version X.Y.Z` picks a Codex version; `./bin/clawctl agent get --types` shows
the default version. An agent may have no provider, but it cannot reach a model
until you give it one.

The agent's state is `configured` when it has a provider, `created` when it has
none, and `failed` when a provider it lists has been removed.

In the browser, use **Create agent** at `http://127.0.0.1:12000/agents`, or
**Create agent** on the sandbox's **Agents** tab.

## Install the sandbox on the host

```bash
./bin/clawctl sandbox install "$sandbox_name" --host "$host_name"
./bin/clawctl sandbox describe "$sandbox_name"
./bin/clawctl sandbox logs "$sandbox_name" --host "$host_name"
./bin/clawctl host describe "$host_name"
```

The install creates the sandbox's account, downloads Codex as that account,
places the credentials there (readable by that account only), and sends **one
real request** to the model through the default provider. `sandbox describe`
then lists the host as `installed`. The first
install downloads well over 100 MB and can take several minutes.

If a step fails, the output, the log and `sandbox describe` name the agent, the
step and the reason, and the host is `failed`. Fix the cause and run the same
`sandbox install` again. If everything installs and only the model request is
not answered (a usage limit, a refused credential, a timeout), the host is
`installed` with a warning naming the agent and the reason; a later `sandbox
sync` that gets an answer clears it. An agent with no provider is installed with
a warning and no request.

In the browser, open the sandbox at `http://127.0.0.1:12000/sandboxes`; its
**Hosts** tab offers **Install on host**, **Sync**, **Uninstall** and, under
**View details**, the log of the latest operation.

### Open a terminal in the sandbox

On the same tab, **SSH** opens a terminal in the browser as the sandbox's user on
that host. The server makes the SSH connection with the sandbox's key, which the
browser never receives. It needs your signed-in session and closes when you
disconnect, leave the page, sign out or uninstall the sandbox, or after 30
minutes without input. What you type and what is shown are not stored; the host's
log records that a terminal was opened and closed.

## Change providers and agents, then sync

A change is made on the server only. The sandbox becomes `configured` on each
host where it was `installed`, until you sync it there.

| Change | Host needs a sync |
| --- | --- |
| Create or delete an agent | Yes |
| Change an agent's version | Yes |
| Add or remove an agent's provider, or change its default provider | Yes |
| Replace a provider's credential or change its default model | Yes, for every sandbox with an agent that has it |
| Delete a provider | Yes, for every sandbox with an agent that had it |
| Replace a sandbox's key | Yes |
| Rename an agent; change a description or labels; rename a sandbox or change its limit | No |

`agent` and `provider` commands that leave hosts waiting print `Needs sync:`
with the command to run. The browser shows **Hosts need a sync**.

```bash
./bin/clawctl sandbox sync "$sandbox_name" --host "$host_name"
```

A sync makes the host match the server: it installs the agent's current version,
writes the current credentials over what is there, removes deleted agents,
credentials taken off or removed and old versions, and sends one request to the
model again. A change made while an install or sync is running is not part of
that run; the host then shows `configured` and needs another sync.

### Change an agent

```bash
./bin/clawctl agent edit build-agent --add-provider codex-signin --default-provider codex-signin
./bin/clawctl agent edit build-agent --remove-provider codex-signin
./bin/clawctl agent edit build-agent --version 0.179.0
./bin/clawctl agent edit build-agent --name ci-agent
./bin/clawctl agent delete ci-agent    # type the agent's name, or add --yes
```

The first command assumes you added `codex-signin` and created the agent with
`codex-key`. `agent edit` also takes `--description`.

### Change or delete a provider

A provider's name and type cannot change. A new API key is checked before it
replaces the old one.

```bash
./bin/clawctl provider edit codex-key --credential   # prompts for the new key
./bin/clawctl provider edit codex-signin --credential --file "$HOME/.codex/auth.json"
./bin/clawctl provider edit codex-key --model gpt-6.1-sol
./bin/clawctl provider delete codex-key              # type the name, or add --yes
```

`provider edit` also takes `--description` and `--label` (which replaces all
labels). Deleting a provider first shows the agents, sandboxes and hosts it
affects. It destroys the server's copy of the credential; the copy on a host
stays until that sandbox is synced or uninstalled. Each affected agent becomes
`failed` until you take the provider off it with
`agent edit <agent> --remove-provider <provider>`.

### Replace a sandbox key, uninstall and delete

```bash
./bin/clawctl sandbox edit "$sandbox_name" --replace-keys
./bin/clawctl sandbox sync "$sandbox_name" --host "$host_name"
```

If a sync can no longer reach the account with the key it has recorded, run
install again to recover it.

Uninstall removes the sandbox account, its home directory, including the agent
and its credentials, and the association with the host. Save any files you need
first. End sessions and workloads running as the sandbox user. If removal fails
immediately after a sync, let the host finish its user session and retry.

```bash
./bin/clawctl sandbox uninstall "$sandbox_name" --host "$host_name"
```

Deleting a sandbox uninstalls it from every associated host and deletes its
agents, record and operation history. Providers stay. `clawctl` shows the hosts
and agents, then asks you to type the exact current sandbox name; for an already
reviewed unattended deletion use `--confirm-name NAME`. If an uninstall fails,
the sandbox remains so that you can correct the host and retry.

```bash
./bin/clawctl sandbox delete "$sandbox_name"
# At the prompt, type exactly: build-sandbox
./bin/clawctl sandbox get
```

## Optional host maintenance and retirement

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

An address move is optional and needs an independently reviewed machine. It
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

A scoped stop retains persistent Postgres and kernel-key volumes. The key volume holds the key that encrypts provider credentials and sandbox keys, so keep both volumes together:

```bash
(
set -euo pipefail
cd build
docker compose -p clawrium-main -f docker-compose.yml --env-file .env down
)
```

Do not add `-v` unless you have independently decided to permanently destroy this installation's database and encryption key. For the same checkout, start again with the earlier `up -d --wait` command.

## Optional HTTPS

The source checkout includes supported Compose overlays for a real deployment.
They remove the kernel's loopback host port and publish Caddy instead; use the
same `-p clawrium-main` project and `--env-file .env` arguments. They start the
image that `make build-server` built. Do not expose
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
    docker compose -p clawrium-main -f docker-compose.yml -f docker-compose.https.yml --env-file .env up -d --wait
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
    docker compose -p clawrium-main -f docker-compose.yml -f docker-compose.https.internal.yml --env-file .env up -d --wait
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
    docker compose -p clawrium-main -f docker-compose.yml -f docker-compose.https.supplied.yml --env-file .env up -d --wait
  )
  ```

For implementation and release detail, see [the architecture notes](docs/architecture.md) and [the release runbook](docs/release.md).
