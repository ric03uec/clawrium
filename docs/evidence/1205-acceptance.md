# #1205: what deleting a Claude Code agent left behind

Follow-up to the merged #1205 work. No evidence file for #1205 existed before this one.

## The failure

A local `make test-api` run for #1206 failed in the agents-on-hosts fixture, at
the search for files of the sandbox user named `*claude*` or `cc-*` right after
the Claude Code agent was deleted. The check printed only its line. **The path it
found could not be found afterwards, and the failure is unexplained.** The
explicit path list and the credential check before it had passed.

## What was tried

The pinned Claude Code 2.1.352 ran in a container without a network, as an
ordinary user, against a local TLS stand-in for `api.anthropic.com`, installed
and configured by the product's own `agent-step.py`. `strace` recorded what was
created outside `~/.claude`.

| Run | Seen outside `~/.claude` |
|---|---|
| Normal check | `~/.claude.json`, `~/.claude.json.lock`, `~/.claude.json.tmp.<pid>.<hex>`, `/tmp/claude-<uid>`, `/tmp/cc-socks` |
| Interactive first start, ended with SIGKILL after the answer | The same names; nothing extra stayed |
| Start killed after 0.3, 1 and 3 seconds | Nothing extra stayed |
| Start killed as it renamed a new `~/.claude.json` into place | `~/.claude.json.lock` and `~/.claude.json.tmp.<pid>.<hex>` stayed |
| Check whose parent step was killed with SIGKILL | The `claude --print` process stayed running |
| Agent deleted while an interactive session was open | The session stayed running and `~/.claude` and `~/.claude.json` were there again afterwards |

A later normal check cleared the lock but not the temporary file, and the
deletion as merged left the temporary file. The key was in no file but its own
when the temporary file was present.

No process outlived a normal check or the interactive first start. Files under
`~/.claude`, backups of `~/.claude.json` included, are removed with that
directory. `~/.claude.json.backup`, `~/.local/state/claude`, `~/.cache/claude`
and `/tmp/cc-daemon-<uid>` did not appear in these runs.

## What an operator could be left with

With the merged code, deleting a Claude Code agent could leave both faults:

- `~/.claude.json.tmp.<pid>.<hex>` (and `~/.claude.json.lock` if nothing ran
  since), after a Claude Code killed while writing its state.
- A session still running, which writes `~/.claude` and `~/.claude.json` again.

Uninstalling the sandbox removes the user's home, the files included.

## The change

Deletion first ends the sandbox user's processes that run Claude Code from
Clawrium's versions directory, which **ends an operator's open session**. It
then also removes that user's `~/.claude.json.lock` and `~/.claude.json.tmp.*`.

## Is the original failure explained?

No. A temporary file left by the fixture's SIGKILL of the interactive start fits
it: the name matches the search, it stays until deletion and the deletion did not
remove it. No normal run of that start produced one here, so this is a candidate
and not a shown cause.

## Checks

`verify-sandbox-agents-api.sh` now deletes the agent with a session open and with
a lock and a temporary file planted. Run alone (`api-agent-hosts`):

| Code under test | Result |
|---|---|
| Deletion as merged | Failed: `claude was still running after its agent was deleted` |
| Sessions ended, no file removal | Failed: `left behind: .../.claude.json.lock` and `.../.claude.json.tmp.1.0123456789ab` |

The first attempt at the second run also dropped the existing `/tmp` clean-up by
mistake and was stopped. It was then stuck at the older `pi --print` command:
Pi was waiting on a standard input that never ended. The same command with
`</dev/null` answered at once, and the fixture now gives it that. The product's
own check already passes an empty standard input.

The tier results are in the pull request.

## Not covered

Background sessions, programs an agent's tools start, and whether deleting a
Codex or Pi agent ends their open sessions.
