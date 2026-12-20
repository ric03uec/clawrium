# #1102 README acceptance evidence

Date: 2026-12-19. This is a local Linux environment, not a fresh external VM.
No remote deployment, DNS/firewall/trust-store change, or public ACME issuance
was performed.

## Acceptance criteria

| Criterion | Evidence |
| --- | --- |
| Historical notice remains before merge | README begins with the active-refactor/do-not-use notice and links `legacy-v26.11.0`. |
| Last product change | Task dispatch states every milestone product issue except #1102 and learnings #1103 is closed; #1103 was not started. |
| Only existing functionality described | README is limited to the Compose server/kernel, Postgres, GUI, sole admin access, `clawctl`, and HTTPS modes; it explicitly says hosts, providers, agents, integrations, users, and roles are unavailable. |
| Clean Linux install/sign-in is self-contained | An isolated published-artifact run downloaded tagged `compose.install.yaml` (SHA-256 `d88f8aead37f7a3040d03a6cd943f124a18c3c44d8a58c1a4805c4bc14d3c3f2`), used `ghcr.io/ric03uec/clawrium:26.12.2` already present with `--pull never`, passed health/GUI assertions, verified the released `clawctl-linux-amd64` checksum, and signed in, checked status, and signed out. |
| Shared terminology | README defines server, kernel, control plane, access, host, agent, and provider consistently with the implementation boundary. |
| Legacy status/location | README calls the previous Python product legacy and unsupported and links the verified immutable `legacy-v26.11.0` tag. |
| Active rebuild and unavailable capabilities | The opening notice and availability section retain rebuild status and explicitly list unavailable capabilities. |
| No legacy commands as current | README contains only the Docker Compose and released Go-client procedures; it gives no Python installation or legacy fleet commands. |

## Local install and cleanup record

The test acquired a unique mode-0700 directory and a unique Compose project,
checked its project resources, exact image presence, and a loopback port before
mutation. A first inventory interpretation was rejected because `ss` headers
were nonempty; the final header-free listener inventory was clean. The project
created only `clawrium-db` and `clawrium-key` volumes under its unique project
prefix, then `down --volumes --remove-orphans` succeeded. Post-cleanup project
and volume inventories were empty; work, cleanup, and both inventory commands
exited `0`.

The generated `.env` was mode `0600`; generated values were distinct, never
recorded in this evidence, output, argv, or rendered Compose configuration.
The released client used an isolated supported `CLAWRIUM_CONFIG_DIR`. The GUI
root returned its expected redirect to sign-in (`302`), health asserted
`healthy`, `26.12.2`, and `connected`, and client status reported matching
client/server `26.12.2` versions with a signed-in session.

## Documentation checks

`git diff --check` passed. Markdown links were inspected: the two repository
relative documents exist and the legacy tag was verified through the GitHub
remote. Command snippets were manually compared with `compose.install.yaml`,
the published release checksums, `clawctl` command parsing, and all three HTTPS
overlay files. `make lint` and `make test` both passed; owner README hand
verification is pending and is not self-attested here.
