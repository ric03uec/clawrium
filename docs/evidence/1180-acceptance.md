# #1180 acceptance record — README for v26.12.5

A documentation change: `README.md` and this record. No product or test file
changed.

## Recorded walkthrough, 2026-12-23

The README's commands were run in order from a fresh clone of public `main` at
`04cc32f5`, against the repository's clean test-host fixture.

### What passed

- Control plane: the private `build/.env` (mode 0600), `up -d --build --wait`,
  `/healthz`, the Docker-built `clawctl` (26.12.4), `server set`, the hidden
  `sign-in` prompt, `status`.
- Host: `host create`, the printed setup block applied on the host, `validate`,
  `initialize`, `check`, `describe`, `hosts`.
- `settings get`, `sandbox create`, `provider get --types`, `provider create`
  for both types (key at the hidden prompt; sign-in file with `--file`),
  `agent create`, `sandbox install`, `sandbox describe`, `sandbox logs`,
  `host describe`, `agent get --types`. Codex 0.180.0 was on the host, its
  credential files had mode 0600, and the stand-in received the model request.
- Changes: agent add, remove and default provider, version, rename and delete;
  provider credential (both types), model and delete; sandbox key replacement.
  Each row of "Change providers and agents, then sync" that says "Yes" left the
  host `configured` and a sync returned it to `installed`; agent rename and
  agent, sandbox and provider description left it `installed`.
- `sandbox uninstall` (account and home gone), `sandbox delete`, host edit,
  reinitialize, rotate-key, logs, check and delete, and the password reset.
- The package lines for both machines installed in clean `ubuntu:24.04`
  containers.
- All README Bash blocks parse and the relative links resolve.

### How it differed from a clean machine, and what was not run

- The control-plane commands ran on a shared Ubuntu 26.04.1 x86_64 workstation
  that already had Docker. `systemctl`, `usermod`, the new login and
  `hello-world` were not run.
- Compose used the project `clawrium-1180walk` with `docker-compose.test.yml`
  and `docker-compose.host-operations.yml` added, which put the model-service
  stand-in in place of the model service and the package registry.
- The host was the `test-host` container: SSH on port 2222, its packages already
  in the image, `sshd` started by the container. No physical host or virtual
  machine was used.
- **The real Codex service was not called.** The API key and the ChatGPT sign-in
  file were made up. Acceptance of a real credential, by the key check and by
  the model request, is not verified here.
- The password was changed with `clawctl password change`, not in the browser.
  The browser steps were not repeated by hand; the browser tests in
  `make test-ui` cover those pages.
- The address move and HTTPS sections were not run; their text is unchanged.

## Acceptance criteria

| Criterion | Evidence |
| --- | --- |
| Last product change of the milestone | 2026-12-23: #1172–#1179 closed; #1180 and the learnings issue #1181 open. |
| Describes what exists and nothing more | README "Terms": one agent type, two provider types, Ubuntu x86_64, no start or stop, Integrations a placeholder. Commands checked against `clawctl --help`. |
| Explains provider, agent, sandbox, and reaching a host | README "Terms". |
| Both provider types, create an agent, give providers, what needs a sync | README "Add a Codex provider", "Create an agent in the sandbox", "Change providers and agents, then sync"; walkthrough above. |
| A new reader can follow it on a clean Ubuntu x86_64 machine | Walkthrough above, within its stated differences. |
| Shared terms used consistently | README "Terms" defines all ten; "target" is no longer used for the host. |
| No removed or superseded behaviour as current | Placeholder statements for Providers and Agents removed; sandbox deletion, sync and uninstall now name agents and credentials. |
| Maintainer verification | The owner's instruction to merge when the checks pass. |
