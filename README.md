# Clawrium

Clawrium is a self-hosted **control plane** for running Codex, Pi and Claude
Code agents on your own Ubuntu machines. You add a provider (a credential for a
model service), create an agent in a sandbox and give it the provider. When you
install or sync the sandbox on a host, the agent is installed there with its
credentials and reaches its model.

## Terms

| Term | Meaning |
| --- | --- |
| **control plane** | Your Clawrium installation: the server and its Postgres database. It holds everything you define. |
| **server** | The program you run with Docker. It serves the HTTP interface and the browser GUI. `clawctl` and the browser are its clients. |
| **kernel** | The part of the server that stores your records and performs every operation on a host. `clawctl` never opens SSH to a host. |
| **host** | An Ubuntu x86_64 machine that you enroll with the server. |
| **sandbox** | A named, unprivileged user account with its own SSH key, defined on the server and installed on one or more hosts. |
| **agent** | A Codex, Pi or Claude Code program, defined with a version and providers inside one sandbox. It lives in that sandbox for its whole life. |
| **provider** | A named credential for a model service, with a default model. Agents use it to reach the model; several agents can share one. |
| **default provider** | The one of an agent's providers that it uses. |
| **install** | The operation that creates a sandbox's account on a host and puts the sandbox's agents in it. |
| **sync** | The operation that brings an installed sandbox on a host up to date with the server. |

An agent exists on the server as soon as you create it. It **reaches a host only
when its sandbox is installed or synced there**. Creating or editing a provider
or agent changes no machine.

The only supported host platform is Ubuntu x86_64. Clawrium installs agents; it
does not start or stop them. **Integrations** is marked as later and does nothing
yet. The recorded checks use a stand-in for the model services, not the real
ones.

## Agents and providers

There are three agent types and four provider types. An agent takes only the
providers its type accepts; `clawctl agent get --types` shows the same.

| Provider type | Credential | Codex | Pi | Claude Code | Model service |
| --- | --- | --- | --- | --- | --- |
| `codex-chatgpt` | ChatGPT sign-in file | yes | no | no | `chatgpt.com`, `auth.openai.com` |
| `codex-api-key` | OpenAI API key | yes | yes | no | `api.openai.com` |
| `openrouter-api-key` | OpenRouter API key | no | yes | no | `openrouter.ai` |
| `claude-api-key` | Claude API key | no | yes | yes | `api.anthropic.com` |

All connections are outbound HTTPS. The **host** needs its providers' model
services and, for each agent type, the place its program is downloaded from:

| Agent type | Host downloads it from |
| --- | --- |
| `codex` | `registry.npmjs.org` |
| `pi` | `github.com` (which redirects to `*.githubusercontent.com`) |
| `claude-code` | `downloads.claude.ai` |

The **server** downloads no agent. It needs each provider's model service, to
check the credential and fetch its models: `chatgpt.com`, `api.openai.com`,
`openrouter.ai` or `api.anthropic.com`.

The legacy Python product is unsupported. Its source and history remain at the immutable [`legacy-v26.11.0`](https://github.com/ric03uec/clawrium/tree/legacy-v26.11.0) tag.

## Install

**The published v26.12.5 does not contain everything this README describes** (it
has no Pi or Claude Code agents, no OpenRouter or Claude providers, no guided
flows and no activity). To use all of it, follow
[Build from source](#build-from-source) in place of the Server and Client steps,
then continue at [Add a host](#add-a-host).

Use two machines. The **control-plane machine** runs Docker and serves the GUI
on `127.0.0.1:12000`. The **host** is the Ubuntu x86_64 machine where the agents
will be installed, reached from the server over SSH. Run commands on the
control-plane machine unless a step names the host. The server image provides
Ansible and the SSH client; the host does not need Docker, Ansible, Node, an
agent program or `clawctl`.

These steps are for an Ubuntu x86_64 control-plane machine. Give a cloud VM a
30 GB system disk. Install Docker, then log out and back in so that your new
group membership applies. If your Ubuntu release does not provide
`docker-compose-v2`, install Docker Engine and its Compose plugin from Docker's
official repository instead.

```bash
sudo apt-get update
sudo apt-get install -y curl ca-certificates openssl docker.io docker-compose-v2
sudo systemctl enable --now docker
sudo usermod -aG docker "$USER"
```

### Server

In a new `clawrium` directory, download the install file and create an
owner-only `.env` with two generated passwords. Run every later `docker compose`
command from this directory.

```bash
mkdir -p clawrium/build && cd clawrium
curl -fLo build/docker-compose.install.yml https://raw.githubusercontent.com/ric03uec/clawrium/v26.12.5/build/docker-compose.install.yml
umask 077
test -e .env || cat > .env <<EOF
CLAWRIUM_DB_PASSWORD=$(openssl rand -hex 20)
CLAWRIUM_ADMIN_PASSWORD=$(openssl rand -hex 20)
EOF
docker compose -f build/docker-compose.install.yml --env-file .env up -d --wait
```

Keep `.env`: the database password in it is needed on every start. Open
`http://127.0.0.1:12000`, sign in as `admin` with the
`CLAWRIUM_ADMIN_PASSWORD` from `.env` and change it. To use another port, add
`CLAWRIUM_PORT=<port>` to `.env` and use it in the addresses below.

### Client

Download `clawctl` and its checksums from the
[v26.12.5 release](https://github.com/ric03uec/clawrium/releases/tag/v26.12.5),
verify, and install it to `~/.local/bin`:

```bash
curl -fLO https://github.com/ric03uec/clawrium/releases/download/v26.12.5/clawctl-linux-amd64
curl -fLO https://github.com/ric03uec/clawrium/releases/download/v26.12.5/checksums.txt
mkdir -p ~/.local/bin
sha256sum -c --ignore-missing checksums.txt && install -m 0755 clawctl-linux-amd64 ~/.local/bin/clawctl
export PATH="$HOME/.local/bin:$PATH"
```

For another client machine, take `linux-arm64`, `darwin-amd64` or
`darwin-arm64` instead; on macOS verify with `shasum -a 256` in place of
`sha256sum`. The macOS clients are cross-built and have not been run on macOS.

Select the server and sign in. `sign-in` prompts without echo;
`--password-stdin` is available for automation, but never pass a password as an
argument.

```bash
clawctl server set http://127.0.0.1:12000
clawctl sign-in
clawctl status
clawctl --help
```

`clawctl` keeps the selected server, an opaque session cookie and (for a private
CA) a CA-file path in owner-only files, by default in `~/.config/clawrium` on
Linux. The browser and client have separate sessions. Sessions expire after 12
hours; five failed sign-ins from one address cause a one-minute block.

## Build from source

This builds the server and `clawctl` from `main` on an Ubuntu x86_64
control-plane machine, and needs no earlier step. Install the packages, then log
out and back in so that your new group membership applies:

```bash
sudo apt-get update
sudo apt-get install -y git make curl ca-certificates docker.io docker-compose-v2
sudo systemctl enable --now docker
sudo usermod -aG docker "$USER"
```

The server runs in the Compose project `clawrium-main`. If that project already
holds an installation, this build uses its data and upgrades the database, and
v26.12.5 cannot open it afterwards. **Back up first**, from the directory you
built it in:

```bash
umask 077
docker compose -p clawrium-main -f build/docker-compose.yml --env-file build/.env stop server
docker compose -p clawrium-main -f build/docker-compose.yml --env-file build/.env exec -T db pg_dump -U clawrium -d clawrium -Fc > clawrium-db.dump
docker compose -p clawrium-main -f build/docker-compose.yml --env-file build/.env cp server:/var/lib/clawrium - > clawrium-keys.tar
```

An installation made with the [Server](#server) steps keeps its own data, which
this build does not use. Both serve port 12000, so stop it first or choose
another port.

To update an existing source build, run `git pull` on `main` in its directory
after the backup, keep its `build/.env` and continue with `make build-server`.
Otherwise get the source and create the settings file. In the editor, set
`CLAWRIUM_ADMIN_PASSWORD` (12-72 bytes); `CLAWRIUM_PORT` changes the port.

```bash
git clone https://github.com/ric03uec/clawrium.git clawrium-source
cd clawrium-source
test -e build/.env || install -m 0600 build/.env.example build/.env
${EDITOR:-vi} build/.env
```

Build and start the server, then build `clawctl` and put it on your path. The
first build takes several minutes.

```bash
make build-server
docker compose -p clawrium-main -f build/docker-compose.yml --env-file build/.env up -d --wait
make build-cli
mkdir -p ~/.local/bin && install -m 0755 bin/clawctl ~/.local/bin/clawctl
export PATH="$HOME/.local/bin:$PATH"
```

A build from `main` still reports version 26.12.5. Open
`http://127.0.0.1:12000`, sign in as `admin` with the password you set and change
it. Then point `clawctl` at the server and sign in; `sign-in` prompts without
echo.

```bash
clawctl server set http://127.0.0.1:12000
clawctl sign-in
clawctl status
```

Later commands in this README that use `-f build/docker-compose.install.yml
--env-file .env` become, run from `clawrium-source`,
`-p clawrium-main -f build/docker-compose.yml --env-file build/.env`: for
example, to stop and start:

```bash
docker compose -p clawrium-main -f build/docker-compose.yml --env-file build/.env down
docker compose -p clawrium-main -f build/docker-compose.yml --env-file build/.env up -d --wait
```

The password recovery command changes the same way. Continue at
[Add a host](#add-a-host).

## Upgrade from v26.12.4

- The default port changes from `8080` to `12000`. A `CLAWRIUM_PORT` line in
  `.env` still chooses the port.
- The new server upgrades the database when it first starts, and v26.12.4 cannot
  open it afterwards. **Back up first.**

From the directory that holds your v26.12.4 `.env`, stop the server and back up
the database and the server's keys. Both files are secrets; keep them private.
Continue only if both commands succeed.

```bash
umask 077
docker compose -f build/docker-compose.install.yml --env-file .env stop server
docker compose -f build/docker-compose.install.yml --env-file .env exec -T db pg_dump -U clawrium -d clawrium -Fc > clawrium-26.12.4-db.dump
docker compose -f build/docker-compose.install.yml --env-file .env cp server:/var/lib/clawrium - > clawrium-26.12.4-keys.tar
```

Remove any `CLAWRIUM_VERSION` line from `.env`, then replace the install file and
start the new server:

```bash
curl -fLo build/docker-compose.install.yml https://raw.githubusercontent.com/ric03uec/clawrium/v26.12.5/build/docker-compose.install.yml
docker compose -f build/docker-compose.install.yml --env-file .env up -d --wait
```

Then replace `clawctl` as in [Client](#client) and run `clawctl server set` with
the new address and `clawctl sign-in`. With HTTPS, also download the
[overlay files](docs/release.md#https-inputs) again and add your overlay's
`-f` to `up`.

For a source-built v26.12.4, use `-p clawrium-main -f build/docker-compose.yml
--env-file build/.env` in the backup commands. Then remove the
`CLAWRIUM_VERSION` and `CLAWRIUM_PORT` lines from `build/.env`, check out the
`v26.12.5` tag and follow [Build from source](#build-from-source) from
`make build-server`.

## Add a host

The only supported host platform is **Ubuntu x86_64** (`ubuntu/x86_64`). Other
operating systems and architectures are discovered during validation and
refused.

Prepare the host first. It must be a machine you are authorized to administer,
and the control-plane machine must be able to connect to its SSH port. The
initial setup needs `sudo` on the host: it creates the enrolled SSH user and the
narrowly scoped root helpers used later to add and remove sandbox accounts.

A sandbox with an agent also needs the host's outbound addresses in
[Agents and providers](#agents-and-providers).

On the host, an administrator runs:

```bash
sudo apt-get update
sudo apt-get install -y openssh-server python3 sudo ca-certificates
sudo systemctl enable --now ssh
```

Clawrium cannot sign in to a new machine until you run a setup script on it
once. Replace the examples with
the host's reachable address as seen **from the server**: an IP address or DNS
name, with `:port` only if SSH is not on 22. `--user` names the Clawrium account,
`clawrium` by default. The setup script creates this account on the host. It is
not your own login and does not need to exist yet.

```bash
host_name=ubuntu-build-01
host_address=host.example.ts.net
clawctl host create "$host_name" "$host_address" --description 'Build machine' --label role=builder
```

`host create` saves the host in the `pending` state and prints its setup script,
which contains only a public key. A pending host is kept until you delete it,
cannot take a sandbox, and can be finished later. Print the script again with
`clawctl host setup "$host_name"`; it writes the script alone to standard
output, so it can be redirected to a file.

Sign in to the host yourself, with your own account that can use sudo, and run
the script once, by pasting it or with `bash <file>.sh`. It creates the Clawrium
account and lets Clawrium sign in to it with a key. It is safe to run again. Then
come back and validate and initialize:

```bash
clawctl host validate "$host_name"
clawctl host initialize "$host_name"
clawctl host check "$host_name"
clawctl host describe "$host_name"
clawctl hosts
```

`validate` has Clawrium sign in and check the machine identity and
`ubuntu/x86_64`. `initialize` finishes the setup and follows the initialization
operation. A subsequent `host check` performs a fresh bounded observation;
`describe` and `hosts` display the stored readiness and observation time without
rechecking. If initialization fails, correct the stated condition and retry with
`clawctl host initialize "$host_name"`.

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
  the agents and their credentials there. The private key stays on the server.
  `sandbox describe` reports the fingerprint.

```bash
sandbox_name=build-sandbox
clawctl sandbox create "$sandbox_name" --description 'Build isolation' --label purpose=build
```

A sandbox can be installed on **three hosts** by default; failed and
in-progress installs also count. `--max-install-count` (1 or more) sets the
limit for one sandbox, and `clawctl settings set
default-max-install-count 3` changes the default for new ones.
`clawctl settings get` shows it.

## Add a provider

Add a provider for each credential you have; one is enough. Clawrium keeps its
own encrypted copy of the credential and never shows it again. When you add one,
the server fetches the service's model list once with that credential, and you
choose the provider's default model from it. Nothing is saved if the service
refuses the credential.

For an API key, `clawctl` prompts without echo, or reads the key from standard
input; it is never an argument. Run the lines for the keys you have:

```bash
clawctl provider create openrouter --type openrouter-api-key
clawctl provider create claude --type claude-api-key
clawctl provider create codex-key --type codex-api-key
```

A ChatGPT sign-in is the `auth.json` file that Codex writes when you sign in with
ChatGPT, by default `~/.codex/auth.json` on the machine where you signed in. Put
a private copy on the control-plane machine and name it with `--file`. An expired
sign-in is refused.

```bash
clawctl provider create codex-signin --type codex-chatgpt --file "$HOME/.codex/auth.json"
```

`clawctl` lists the models and asks for one by name or number. `--model NAME`
gives it in the command instead, and is needed when the key comes from standard
input. `--description TEXT` and repeated `--label KEY=VALUE` are optional. In the
browser, use **Add provider** at `http://127.0.0.1:12000/providers`: **Test
connection**, then choose the default model.

```bash
clawctl provider get
```

The default model is the only model setting Clawrium holds. Changing it later is
not checked against the service; `clawctl provider check <provider>`, or **Test
connection**, says whether the service lists it. Choose any other model on the
machine, in the agent, knowing that **the next install or sync puts the
provider's default model back**, also over a choice the agent saved. In each
agent, `/model` chooses:

| Agent | Save the choice | Use it for one session | A session resumed after a sync |
| --- | --- | --- | --- |
| Codex | Enter | `s` | keeps the model it was using |
| Pi | Ctrl+S | Enter | keeps the model it was using |
| Claude Code | Enter | `s` | uses the provider's default model |

A saved choice goes into the agent's settings file. An install or sync writes
these files whole, so **anything else you put in them is lost** too:

- Codex: `~/.codex/config.toml`
- Pi: `~/.pi/agent/settings.json`; `~/.pi/agent/models.json` is replaced or
  removed
- Claude Code: `~/.claude/settings.json`

For an agent with no provider, they are removed.

## Create an agent in the sandbox

Run the line for the agent you want, with a provider you added:

```bash
clawctl agent create codex-agent --type codex --sandbox "$sandbox_name" --provider codex-key   # or codex-signin
clawctl agent create pi-agent --type pi --sandbox "$sandbox_name" --provider openrouter        # or claude, codex-key
clawctl agent create claude-agent --type claude-code --sandbox "$sandbox_name" --provider claude
clawctl agent get
```

A sandbox holds at most one agent of each type, and an agent cannot move to
another sandbox. To give an agent several providers, repeat `--provider`; the
first is the default provider unless you add `--default-provider NAME`.
`--version X.Y.Z` picks the program's version; `clawctl agent get --types` shows
the default. An agent may have no provider, but it cannot reach a model until you
give it one.

The agent's state is `configured` when it has a provider, `created` when it has
none, and `failed` when a provider it lists has been removed.

In the browser, **Create agent** on the **Agents** page or on a sandbox's
**Agents** tab is guided: choose the sandbox, create the agent or clone an
existing one under a new name, then add providers. **Create sandbox** on the
**Sandboxes** page does the same for a new sandbox and ends with installing it on
a host. You can stop after any step and finish later from the sandbox's page,
which shows what it still needs. **Clone** on an agent in the **Agents** list
opens the guided steps filled in from that agent; change anything, and nothing is
created until **Clone agent and open it**. Cloning is in the browser only.

## Install the sandbox on the host

```bash
clawctl sandbox install "$sandbox_name" --host "$host_name"
clawctl sandbox describe "$sandbox_name"
clawctl sandbox logs "$sandbox_name" --host "$host_name"
clawctl host describe "$host_name"
```

The install creates the sandbox's account, downloads each agent's program as
that account, places the credentials there (readable by that account only), and
sends **one real request** per agent to the model through its default provider.
`sandbox describe` then lists the host as `installed`. The first install
downloads a few hundred megabytes (Claude Code alone is over 300 MB) and can take
several minutes.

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
minutes without input. Start an agent there with `codex`, `pi` or `claude`. What you type and what is shown are not stored; the host's
log records that a terminal was opened and closed.

## In the browser

The top bar names the page you are on. Each list is a table with its actions in
its rows.

- **Dashboard** has a card each for sandboxes, hosts and providers, and the
  latest 50 recorded actions with their results: each create, change and deletion
  of a host, sandbox, agent or provider, each operation on a host or sandbox, each
  terminal session, and each connection test of a saved provider that you ask
  for. `clawctl dashboard`
  shows fleet totals only. Activity starts empty after an upgrade.
- **Sandboxes** shows the sandboxes and their topology. A sandbox's page shows
  what it still needs: an agent, a provider for each agent, and a host.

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
clawctl sandbox sync "$sandbox_name" --host "$host_name"
```

A sync makes the host match the server: it installs the agent's current version,
writes the current credentials over what is there, removes deleted agents,
credentials taken off or removed and old versions, and sends one request to the
model again. A change made while an install or sync is running is not part of
that run; the host then shows `configured` and needs another sync.

### Change an agent

```bash
clawctl agent edit pi-agent --add-provider claude --default-provider claude
clawctl agent edit pi-agent --remove-provider claude
clawctl agent edit pi-agent --version 1.10.0
clawctl agent edit pi-agent --name ci-agent
clawctl agent delete ci-agent    # type the agent's name, or add --yes
```

The first two assume `pi-agent` has `openrouter` and you also added `claude`.
`agent edit` also takes `--description`.

**Deleting a Claude Code agent ends every open Claude Code session in that
sandbox** at the next sync of each host.

### Change or delete a provider

A provider's name and type cannot change. A new API key is checked before it
replaces the old one; a new sign-in file is not checked, so run `provider check`
afterwards.

```bash
clawctl provider edit claude --credential      # prompts for the new key
clawctl provider edit codex-signin --credential --file "$HOME/.codex/auth.json"
clawctl provider edit claude --model MODEL     # a model the service lists
clawctl provider check claude
clawctl provider delete claude                 # type the name, or add --yes
```

`provider edit` also takes `--description`, `--label KEY=VALUE` (which replaces
all labels) and `--remove-label KEY` (which removes one and keeps the rest; repeat
it to remove more). Deleting a provider first shows the agents, sandboxes and hosts it
affects. It destroys the server's copy of the credential; the copy on a host
stays until that sandbox is synced or uninstalled. Each affected agent becomes
`failed` until you take the provider off it with
`agent edit <agent> --remove-provider <provider>`.

### Replace a sandbox key, uninstall and delete

```bash
clawctl sandbox edit "$sandbox_name" --replace-keys
clawctl sandbox sync "$sandbox_name" --host "$host_name"
```

If a sync can no longer reach the account with the key it has recorded, run
install again to recover it.

Uninstall removes the sandbox account, its home directory, including the agents
and their credentials, and the association with the host. Save any files you need
first. End sessions and workloads running as the sandbox user. If removal fails
immediately after a sync, let the host finish its user session and retry.

```bash
clawctl sandbox uninstall "$sandbox_name" --host "$host_name"
```

Deleting a sandbox uninstalls it from every associated host and deletes its
agents, record and operation history. Providers stay. `clawctl` shows the hosts
and agents, then asks you to type the exact current sandbox name; for an already
reviewed unattended deletion use `--confirm-name NAME`. If an uninstall fails,
the sandbox remains so that you can correct the host and retry.

```bash
clawctl sandbox delete "$sandbox_name"
# At the prompt, type exactly: build-sandbox
clawctl sandbox get
```

## Optional host maintenance and retirement

Update only the metadata you intend to change. Reinitialize reapplies the
fixed workflow, rotate-key replaces only the kernel-managed SSH credential,
and logs display operation history.

```bash
clawctl host edit "$host_name" --label environment=staging
clawctl host edit "$host_name" --name ubuntu-builder-primary
host_name=ubuntu-builder-primary
clawctl host reinitialize "$host_name"
clawctl host rotate-key "$host_name"
clawctl host logs "$host_name"
clawctl host check "$host_name"
```

An address move is optional and needs an independently reviewed machine. It
verifies the candidate machine identity; if it differs, `clawctl` displays the
candidate address, platform, and identity and prompts for the current host
name. For a reviewed noninteractive move, use `--confirm-name` with that exact
current name.

```bash
clawctl host edit "$host_name" --address 'new-host.example:22'
```

For normal deletion, the kernel first verifies the pinned host, uninstalls its
sandbox associations, removes only its managed access and state through its
fixed workflow, then removes the controller record. `clawctl` asks you to type
the exact current host name:

```bash
clawctl host delete "$host_name"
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
clawctl host delete "$host_name" --force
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

Run these from the `clawrium` directory on the control-plane machine.

If the admin password is lost, set a new one. It is read from standard input,
never from an argument, and all sessions are revoked.

```bash
stty -echo; printf 'New admin password: '; read -r pw; stty echo; echo
printf %s "$pw" | docker compose -f build/docker-compose.install.yml --env-file .env exec -T server clawrium-admin reset-password --password-stdin
unset pw
```

Stop the server and database, keeping their data:

```bash
docker compose -f build/docker-compose.install.yml --env-file .env down
```

Start them again with the earlier `up -d --wait` command. Do not add `-v` unless
you have decided to permanently destroy this installation's database and keys.
The key volume holds the key that encrypts provider credentials and sandbox
keys, so keep it together with the database volume.

## Optional HTTPS

Three Compose overlays remove the loopback port and publish Caddy on ports 80 and
443. First download the [overlay files](docs/release.md#https-inputs), then add
the variables for one mode to `.env` and start with that mode's overlay. Do not
expose a local test installation merely to try these modes. A source build has
the overlay files already: in these commands use
`-p clawrium-main -f build/docker-compose.yml` for the first file,
`build/.env` for `.env`, and keep the overlay's `-f`.

- **Managed public HTTPS** needs a DNS name you control, its A/AAAA records
  pointing at this machine, and ports 80 and 443 reachable from outside. Caddy
  obtains and renews the public certificate. Public certificate issuance and
  browser trust have not been tested.

  ```
  CLAWRIUM_DOMAIN=clawrium.example.net
  CLAWRIUM_ACME_EMAIL=ops@example.net
  ```

  ```bash
  docker compose -f build/docker-compose.install.yml -f build/docker-compose.https.yml --env-file .env up -d --wait
  ```

- **Internal HTTPS** is for an internal hostname that every client can resolve.
  Caddy uses its own CA, which every browser and `clawctl` client must trust. Use
  a name: with a bare IP address the TLS connection currently fails.

  ```
  CLAWRIUM_ADDRESS=clawrium.internal
  ```

  ```bash
  docker compose -f build/docker-compose.install.yml -f build/docker-compose.https.internal.yml --env-file .env up -d --wait
  docker compose -f build/docker-compose.install.yml -f build/docker-compose.https.internal.yml --env-file .env cp proxy:/data/caddy/pki/authorities/local/root.crt clawrium-root.crt
  clawctl server set https://clawrium.internal --ca-file "$PWD/clawrium-root.crt"
  clawctl sign-in
  ```

- **Supplied-certificate HTTPS** mounts your own PEM files, by absolute path,
  read-only. You renew them.

  ```
  CLAWRIUM_DOMAIN=clawrium.example.net
  CLAWRIUM_TLS_CERT_FILE=/secure/path/fullchain.pem
  CLAWRIUM_TLS_KEY_FILE=/secure/path/privkey.pem
  ```

  ```bash
  docker compose -f build/docker-compose.install.yml -f build/docker-compose.https.supplied.yml --env-file .env up -d --wait
  ```

To stop an HTTPS installation, add `--remove-orphans` to the `down` command so
that Caddy is removed too. The password recovery command works unchanged.

For implementation and release detail, see [the architecture notes](docs/architecture.md) and [the release runbook](docs/release.md).
