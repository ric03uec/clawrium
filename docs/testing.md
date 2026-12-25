# Shared test fixtures

Use these for provider, agent and sandbox tests. Each is exercised by
`scripts/verify-test-host.sh` (in `make test-cli`), the Go tests of
`backend/kernel/system/modelstub` (`make test-unit`) or
`tests/screen-captures.test.tsx` (`make test-ui`).

## Step times

`scripts/run-test-tier.sh` prints `TEST_DURATION` for every step. A step over 180
seconds also prints `WARNING: TEST_BUDGET_EXCEEDED`; it fails only when its test
fails.

## Model service stand-in

No automated test calls the real service.

- **Kernel Go tests:** `stub := modelstub.Start(t)`, give `stub.Client()` to the
  code under test, then `stub.Refuse(credential, reason)` and `stub.Requests()`.
- **API, CLI and browser tests:** every host-operations Compose project runs it
  as `model-service`, answering for `api.openai.com`, `chatgpt.com`,
  `auth.openai.com`, `api.anthropic.com` and `openrouter.ai` from the server and
  the test hosts. `scripts/test-host.sh model-url` prints its control address:
  `POST /refuse` `{credential,reason}` rejects a credential, `POST /unlist`
  `{credential,reason}` makes only its model lists fail, `POST /accept`
  `{credential}` undoes both, then `GET /requests` and `POST /reset`. Model lists
  are paged as each service pages them, two to a page.

It accepts any credential it was not told to refuse, and records each request
unchanged, so use made-up credentials only.

Log redaction blanks any word that shares six characters with a credential. A
made-up credential must share no such run with text the test expects to read in a
log or a reason. An old and a new credential must not contain one another, or an
assertion that the old one is gone matches the new one.

## Agent packages

A sandbox install or sync downloads each agent's published program. In a
fixture the stand-in also answers `registry.npmjs.org` (Codex) and `github.com`
(Pi's releases) and `downloads.claude.ai` (Claude Code's), from packages that
`scripts/test-host.sh packages` (run by `acquire`) downloads from the real
services once per machine into `CLAWRIUM_TEST_PACKAGES`, by default
`~/.cache/clawrium-test/packages`. Only Codex 0.180.0 and 0.179.0, Pi 1.11.0 and
1.10.0 and Claude Code 2.1.352 and 2.1.351 are there; any other version is
reported as not found. Claude Code's two are about 320 MB each.

The stand-in answers the model requests the three programs make: `/responses`
(OpenAI and ChatGPT), `/v1/messages` (Claude, gzipped by Claude Code) and
`/api/v1/chat/completions` (OpenRouter).

## Host ports

`scripts/verify-host-operations.sh` reserves a fixed port pair for each fixture
that runs beside another. A new parallel fixture or shard needs its own entry in
its table. Two runs of the same fixture on one machine collide.

## The test host

`scripts/test-host.sh` needs `CLAWRIUM_HOSTOPS_URL` and
`CLAWRIUM_HOSTOPS_PROJECT`, which `scripts/verify-host-operations.sh` provides.
Call it from a verifier script there, or with `execFileSync` from Playwright.

| Command | Effect |
| --- | --- |
| `run -- CMD` | `acquire`, run CMD, `release` |
| `acquire` | wait until no other test holds the host, then create a clean Ubuntu machine and enroll it as `test-host` |
| `release` | uninstall every sandbox on it, remove the host record, destroy the machine |
| `exec ARGS` | run a command on the machine as root |
| `listing` | print accounts, the files under `/home` and the sudoers entries; `diff` two to show a test changed nothing |
| `signin MARKER` | print a made-up ChatGPT sign-in file Codex accepts; use it for any `codex-chatgpt` provider that may reach a host |

`acquire` can take longer than Playwright's default 30 seconds; raise the
timeout of a test that calls it.

### Acting during an install or sync

1. `hold [--before] TARGET [PATTERN]` pauses a host command whose arguments
   match PATTERN. For example, `hold /usr/local/libexec/clawrium-provision-sandbox`
   (install) or `hold mv '*.ssh/authorized_keys'` (sync). For the model request
   use `hold-model /responses`.
2. Start the operation, then `reached` (or `model-reached`).
3. Change the provider or agent, or interrupt: `interrupt restart` restarts the
   server; `interrupt disconnect` drops the SSH connections.
4. `unhold` (or `release-model`), then assert the operation by its ID.

## Screen captures

`tests/screen-captures.ts` names the set. Call `captureScreen(page, name)` from
the Playwright test and run it with `CLAWRIUM_CAPTURE_DIR` set. Keep the images
as test output or workflow artifacts, never committed, and compare them beside
the design reference.
