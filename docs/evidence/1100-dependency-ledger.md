# #1100 deployment dependency ledger

| Dependency | Pinned version | Provenance | Scope |
| --- | --- | --- | --- |
| Official Caddy Docker image | `caddy:2.11.9-alpine` | [Caddy v2.11.9 release](https://github.com/caddyserver/caddy/releases/tag/v2.11.9), confirmed current on 2026-12-19 | HTTPS proxy for managed ACME, explicit internal CA, and supplied PEM modes |

The image pin is intentionally exact rather than floating. The Caddy release
notes include security fixes; this ledger does not infer vulnerabilities in
earlier versions. Image availability and digest resolution must be checked by
the coordinator during the reviewed deployment validation, before any external
host is changed.
