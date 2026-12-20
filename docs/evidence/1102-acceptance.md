# #1102 README acceptance evidence

Date: 2026-12-19. These checks ran in a local Linux environment, not a fresh
external VM. No remote deployment, DNS/firewall/trust-store change, public ACME
issuance, release publication, or owner-runtime change was performed.

Private test directories contained `.env`, client session state, downloaded
binaries, and browser output. They were mode `0700` and removed after the
records below were captured. The original first-pass private harness/logs were
also deliberately removed with their private credentials; this committed
allowlist is the durable, sanitized record of what it actually ran. It does not
contain a rendered Compose configuration, passwords, cookies, private keys, or
`Config.Env` data.

## Acceptance criteria

| Criterion | Evidence |
| --- | --- |
| Historical notice remains before merge | README begins with the active-refactor/do-not-use notice and links `legacy-v26.11.0`. |
| Last product change | Task dispatch states every milestone product issue except #1102 and learnings #1103 is closed; #1103 was not started. |
| Only existing functionality described | README is limited to the Compose server/kernel, Postgres, GUI, sole admin access, `clawctl`, and HTTPS modes; it explicitly says host, provider, agent, integration, extra-user, and role management are unavailable. |
| Clean Linux install/sign-in is self-contained | The retained successful run below downloaded tagged `compose.install.yaml`, used an already-present exact published image with `--pull never`, checked health and rendered sign-in DOM, verified the released client checksum, and completed client sign-in/status/sign-out. |
| Shared terminology | README defines a provider as an external model/API backend and explicitly distinguishes unavailable host/provider/agent management from current server/kernel/control-plane access. |
| Legacy status/location | README calls the previous Python product legacy and unsupported and links the verified immutable `legacy-v26.11.0` tag. |
| Active rebuild and unavailable capabilities | The opening notice and availability section retain rebuild status and explicitly list unavailable capabilities. |
| No legacy commands as current | README contains only Docker Compose and released Go-client procedures; it gives no Python installation or legacy fleet commands. |

## Copy-paste failure checks

The executable no-Docker fixture
[`1102-readme-fail-closed-fixture.sh`](1102-readme-fail-closed-fixture.sh)
exercises the documented `set -euo pipefail` setup/client patterns. Its
recorded output was `existing_path_exit=1 cd_failure_exit=1
checksum_failure_exit=1 no_unrelated_write=passed`:

| Case | Command boundary exercised | Exit | Assertion |
| --- | --- | ---: | --- |
| Existing install path | `mkdir -m 0700 -- "$install_dir"` | 1 | No `.env` appeared in the existing path. |
| Failed `cd` | a test-local `cd` function returned failure after exclusive `mkdir` | 1 | No `.env` appeared in the new directory. |
| Bad release checksum | `grep ... | sha256sum -c -` under `pipefail` | 1 | No client install target appeared. |

The executable bounded-PTY fixture
[`1102-readme-pty-fixture.sh`](1102-readme-pty-fixture.sh) starts from an
unrelated directory with no preexisting `clawctl` on `PATH`, stubs only curl,
Docker, and random generation, and runs the README's parenthesized walkthrough
patterns. It supplies four dummy passwords only over PTY stdin (never argv),
asserts each group leaves the caller in the unrelated directory, asserts the
installed client path is used, and records every Compose stub cwd. Its exit was
`0` with `README PTY walkthrough fixture passed`; all three captured Compose
calls used the private install directory. It is a shell/terminal behavior
fixture, not a live-install or owner browser hand-check.

## Published-artifact local run

The successful corrected harness is intentionally not byte-for-byte the README:
it used a unique Compose project, random private directory, `CLAWRIUM_PORT=18144`,
`--pull never` because the exact image was already present, a private `client-bin`
instead of `$HOME/.local/bin`, and a private `CLAWRIUM_CONFIG_DIR`. Those are test
isolation substitutions, not additional reader requirements. It otherwise ran
the documented tagged raw Compose download, safe dotenv generation, published
client asset/checksum, and client HTTP commands. Password input was supplied to
the documented stdin form; this is not a browser hand-check.

| Preflight / identity | Actual retained result |
| --- | --- |
| Project and port | `clawrium_1102r2-1797732932-3897663`; loopback `18144` |
| Project inventory | `docker compose -p <project> ps --all --format json`: exit 0, empty |
| Image inventory | `docker image inspect ghcr.io/ric03uec/clawrium:26.12.2`: exit 0, present; no pull performed |
| Port inventory | `ss -ltnH '( sport = :18144 )'`: exit 0, empty |
| Image index / selected manifest | `sha256:e62aeb24325e591340576c06aefcb7cdbdbb59988a9b40a020134e42cf5f07e9` / linux-amd64 `sha256:86f8fae7d909772f8f6774579f531c58427ea9235c1df5ce2ec677bc3f4e406c` |
| Tagged source input | `compose.install.yaml` SHA-256 `d88f8aead37f7a3040d03a6cd943f124a18c3c44d8a58c1a4805c4bc14d3c3f2` |
| Private dotenv | mode `0600`; distinct generated values asserted, never recorded |

`docker compose -p <project> -f compose.install.yaml --env-file .env up
--pull never -d --wait` created only the prefixed `db-1` and `server-1`
containers, `clawrium-db`/`clawrium-key` volumes, and `database`/`edge`
networks. It completed successfully. The actual assertions were:

- `/healthz` JSON was `healthy`, version `26.12.2`, database `connected`.
- `/` returned `302`; headless Chrome then rendered `/sign-in` and its DOM
  contained `Sign in` and the password label. This is a rendered DOM assertion,
  not an owner usability approval.
- Published `clawctl-linux-amd64` verified `OK` against `checksums.txt`;
  `clawctl version` was `26.12.2`; isolated client `server set`,
  `sign-in --password-stdin`, `status`, and `sign-out` all exited 0. Status
  reported matching client/server `26.12.2`, `Session: signed in`, and
  `Database: connected`.

The first final-run attempt used the wrong rendered password-label assertion.
Its actual work exit was `1`; it had already passed project/image/port
preflight, source checksum, dotenv mode, Compose health, and root `302`, and
its `down --volumes --remove-orphans` exit was `0`. This failure is retained to
show the wrapper did not mask a failed assertion. The corrected run had:

```text
work_exit=0 down_exit=0 post_container_inventory_exit=0
post_volume_inventory_exit=0 post_network_inventory_exit=0
post_containers=none post_volumes=none post_networks=none
```

Thus the cleanup command removed only acquired project containers, both acquired
volumes, and both acquired networks. The private paths were then removed only
after those empty ownership inventories. Existing `owner8080`, `review31805`,
and `preview31801` resources were not touched.

## Documentation and security checks

`git diff --check` passed. Markdown links were checked: repository-relative
documents exist, immutable release inputs downloaded, and the legacy tag was
verified through the GitHub remote. Commands were manually compared with
`compose.install.yaml`, all HTTPS overlays, access/session code, client parsing,
and published checksums; all six README Bash fences passed `bash -n`. `make
lint` and `make test` both passed after the final documentation changes; owner
README hand verification remains pending and is not self-attested here.
