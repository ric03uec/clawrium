# #1214 acceptance record — README for what this milestone delivered

A documentation change: `README.md` and this record. No product or test file
changed. `docs/architecture.md` and `docs/testing.md` were read against the code
and left unchanged.

## Recorded walkthrough, 2026-12-24

The README's "Build from source" and later commands were followed against a fresh
clone of public `main` at `44594c71`.

### Machine and stand-ins

- A clean `ubuntu:24.04` container with host networking and the workstation's
  Docker socket. In it, the source-build package line installed Git, make,
  Docker's client and Compose 2.40.3 from Ubuntu. The Docker daemon was the
  workstation's (29.10.2), shared with other work.
- The host was the `test-host` fixture container. The model services, the npm
  registry, GitHub and `downloads.claude.ai` were the `model-service` stand-in of
  [docs/testing.md](../testing.md), which serves the published Codex, Pi and
  Claude Code packages cached on the workstation.
- Every key and the ChatGPT sign-in file were made up.

**Not shown:** a physical host or virtual machine, real downloads from the
package sources, a real key or sign-in, a real model service, `systemctl`,
`usermod` and the new login.

### Commands that differ from the README

| README | Run | Why |
| --- | --- | --- |
| `sudo` on each line | left out | the container runs as root |
| `-p clawrium-main`, `make build-server` | `-p clawrium-1214walk`, `SERVER_PROJECT=clawrium-1214walk` | a running installation uses `clawrium-main` |
| `-f build/docker-compose.yml` | the test and host-operations overlays added | the host and the stand-in |
| port `12000` | `12714`, set as `CLAWRIUM_PORT` in `build/.env` | 12000 is in use |
| `${EDITOR:-vi}` | `EDITOR` set to a script that writes the password and port | no terminal editor in the container |
| `host_address=host.example.ts.net` | `test-host:2222` | the fixture's address |
| run the setup script on the host | `host setup` to a file, then `docker compose exec -T test-host bash` | the fixture has no login yet |
| `--yes`, `--confirm-name` | used for some deletions | documented alternatives to typing the name |
| `--model MODEL`, `API key` | names the stand-in lists, made-up keys | no real service |

`HOME` was a temporary directory, so no existing `clawctl` settings were read or
written.

### What passed

- Build: the `.env` step (mode 0600), `make build-server`, `up -d --wait`,
  `make build-cli`, install to `~/.local/bin`, `server set`, the hidden
  `sign-in` prompt, `status`. Compose warned that `buildx` is not installed and
  built the image anyway.
- First sign-in and password change in the browser, then `clawctl sign-in`.
- Host: `host create`, `host setup`, the setup script, `validate`, `initialize`,
  `check`, `describe`, `hosts`.
- `sandbox create`, `settings get`, `provider get --types`, `agent get --types`;
  the compatibility table matches the last.
- Providers: OpenRouter and Codex API key at the hidden prompt with the model
  picked by number and by name, the ChatGPT sign-in with `--file`, Claude in the
  browser with **Test connection** and the model list. An expired sign-in file
  was refused when added. A key on standard input without `--model` listed the
  models and added nothing.
- The three `agent create` lines and `sandbox install`: Codex 0.180.0, Pi 1.11.0
  and Claude Code 2.1.352 installed and each got an answer from the stand-in.
  `codex`, `pi` and `claude` were on the path in the browser terminal.
- A default model changed to one the service does not list was accepted;
  `provider check` said so and exited 0. A replacement sign-in file that had
  expired was accepted; `provider check` then reported it.
- Changes: provider add and remove on an agent, version, rename, delete; new
  credential for the three kinds used; provider delete and `--remove-provider`;
  sandbox key replacement; `sync`, `uninstall` (account and home gone) and
  `sandbox delete`.
- Claude Code: a `claude` process was running as the sandbox user. After
  `agent delete` it still ran; after the sync it was gone.
- Host edit, reinitialize, rotate-key, logs, check and delete.
- Source-build recovery: the three backup commands (the key archive holds the
  encryption key), `down`, `up`, `git pull` and the password reset.
- The package lines of "Install" and "Add a host" installed in clean
  `ubuntu:24.04` containers.
- The HTTPS overlays merge with the source Compose file
  (`docker compose config`). No HTTPS installation was started.

### Browser, by hand at 1440 and 390 pixels

Driven with Google Chrome against the built server; captures were looked at and
not committed. Dashboard (three cards, activity), Providers (add, list, detail),
Sandboxes (list, topology), a complete and an incomplete sandbox page, its Hosts
and Agents tabs and terminal, the guided **Create sandbox** steps, **Clone** to
its result, Agents, Hosts and a host's tabs, Settings, Integrations. At 390
pixels wide tables scroll sideways and a long page title is shortened; the
milestone leaves that layout out.

### Not run

- "Install", "Server", "Client" and "Upgrade from v26.12.4": they describe the
  published v26.12.5 and their text changed only where it named Codex alone.
- The host address move, force deletion and the three HTTPS modes: their commands
  are unchanged.

## Where each agent saves a chosen model, 2026-12-24

Run with the programs themselves, not read from documentation: Codex 0.180.0, Pi
1.11.0 and Claude Code 2.1.352, installed and configured in an `ubuntu:24.04`
container by the sync's own program (`agent-step.py`, with the payload the
server sends). The container's network had no route out; the model services and
package sources were the stand-in, and the keys were made up.

In each program's terminal interface: choose another model with `/model` both
ways, read the settings file, send a prompt, quit, run the sync's `credentials`
step again, then resume that session and start a new one. The model was read
from the stand-in's record of requests, except for the new Pi session, where it
was read from the program's status line.

| Agent | `/model`, saved | `/model`, one session | After the sync: resumed session | After the sync: new session |
| --- | --- | --- | --- | --- |
| Codex (`codex resume --last`) | Enter wrote `model` and `model_reasoning_effort` to `~/.codex/config.toml` | `s` left the file unchanged | requested the session's model | requested the provider's default |
| Pi (`pi -c`) | Ctrl+S wrote `defaultModel` to `~/.pi/agent/settings.json` | Enter left the file unchanged | requested the session's model | showed the provider's default |
| Claude Code (`claude -c`) | Enter wrote `model` to `~/.claude/settings.json` | `s` left the file unchanged | requested the provider's default | requested the provider's default |

In each case the sync wrote the provider's default back over the saved choice.
**Not shown:** command-line model flags, settings files inside a project
directory, or other versions of the programs. The README makes no claim about
them.

## Checked again on the new main

The walkthrough and the model-choice checks above ran on `44594c71`. The branch
was then rebased onto `9cee786b`, the merge of
[#1231](https://github.com/ric03uec/clawrium/pull/1231). Its change was read
against the README, and nothing was run again in the browser or on a host:

- An activity entry reads as the action until it succeeds ("Install on …", then
  "Installed on …"). The README describes what Activity records, not its wording.
- The browser's delete confirmation for a Claude Code agent whose sandbox is on
  a host now mentions the ended sessions. The README states the behaviour and
  does not say that `clawctl agent delete` warns of it.
- The Claude provider and the Claude Code agent show the Claude logo. The README
  does not describe logos.

No README sentence changed.

## Automated checks

`make test-unit` passed locally on the rebased branch; it includes the two
learning-contract checks that read `docs/`. All
README Bash blocks parse, and its relative links and anchors resolve. The hosted
run covers the other tiers.

## Acceptance criteria

| Criterion | Evidence |
| --- | --- |
| Last product change of the milestone | 2026-12-24: only #1214 and the learnings issue #1215 are open. |
| Describes what exists and nothing more | Statements checked against the code and `clawctl --help`, and by the walkthrough above. |
| Three agent types, four provider types, which accepts which | README "Agents and providers"; matches `agent get --types`. |
| OpenRouter and Claude providers, one model fetch, default model, other choices on the machine | README "Add a provider"; both added in the walkthrough. |
| A new reader can reach an installed Pi or Claude Code agent on clean Ubuntu x86_64 | Walkthrough above, within its stated differences and limits. |
| No removed or superseded behaviour as current | The Codex-only introduction, two provider types, type default models and unchecked new sign-in are gone. |
| Maintainer verification | Open until the maintainer reviews the pull request. |
