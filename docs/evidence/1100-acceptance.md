# #1100 HTTPS acceptance ledger

This candidate is `26.12.2`; it does not alter the immutable `v26.12.1`
release. Public-domain deployment is intentionally pending an owner-controlled
domain and authorized host.

| Acceptance criterion | Local evidence | Public/owner verification |
| --- | --- | --- |
| No configured domain stays local | `compose.install.yaml` remains loopback-only and has no Caddy service | Not required |
| Domain obtains trusted certificate | Managed Caddy overlay selects automatic HTTPS and persists `/data` | Pending owner domain, reachable 80/443, browser and clawctl hand check |
| Certificates persist and renew | Persistent Caddy data/config volumes are defined | Controlled renewal runtime observation pending |
| Only proxy is public | HTTPS overlays reset the server host ports; database has none | Runtime Compose inspection pending verifier completion |
| HTTP redirects and no plaintext sign-in | Caddy automatic HTTPS configuration; HTTPS mode enables Secure cookies without forwarding-header inference | Runtime verifier pending |
| Internal and supplied alternatives | Explicit `tls internal` and PEM Caddyfiles plus operator boundaries are documented | Runtime supplied-PEM and internal explicit-trust tests pending |
| Issuance/load failures fail closed | Caddy startup/configuration errors leave no kernel host port; missing supplied PEM does not create a TLS listener | Runtime failure evidence pending |

Manual self-attestation: the code and configuration changes were reviewed for
host-port exposure, private key mounting, cookie flags, and immutable-release
boundaries. No automated review-rating configuration was available; no review
rating or third-party attribution is claimed.
