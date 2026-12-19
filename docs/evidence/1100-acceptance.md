# #1100 HTTPS acceptance ledger

Candidate `26.12.2` leaves immutable `v26.12.1` untouched. Final local
evidence is the preserved combined gate `1100-final-final-cdcdf4c9eb53defe0c87`
(exit `0`), its TLS component `1100-https-09c11402ab11b81dabad` (exit `0`),
and GUI component `1100-gui-full-0dc6c4aef4b698a0` (exit `0`).

| #1100 acceptance criterion | Exact local proof | Remaining public/owner boundary |
| --- | --- | --- |
| With no domain configured, behavior is local-only with no certificate handling. | Base `compose.install.yaml` remains loopback-only and has no Caddy service; Compose verification is in the combined gate. | None beyond normal operator deployment review. |
| With a domain configured, default internet mode obtains trusted certificates automatically; browser and `clawctl` need no extra trust setup. | Managed overlay/domain validation is covered structurally; internal-root trust and `clawctl --ca-file` exercise the client TLS path. Local tests intentionally do not assert public issuer trust. | Owner must use an authorized public domain and Linux host, verify reachable 80/443, first automatic issuance, no browser warning, and default `clawctl` without a CA override. |
| Certificates survive restarts and renew without operator action. | Normal leaf bytes match across a proxy restart. An ephemeral test-only 30-second internal issuer with 2-second scan requires a changed leaf with later expiry. | Owner must observe public-issuer persistence and automatic renewal on the authorized host. |
| In internet mode only the HTTPS entry point is exposed; server and database are not directly reachable. | Runtime inspection requires no nonempty server/DB host maps and requires loopback-only proxy 80/443 publication in the isolated verifier. | Owner should confirm the intended public proxy/firewall topology. |
| Plain HTTP redirects to HTTPS and sign-in is never accepted over plain HTTP in internet mode. | Runtime HTTP sign-in with forged forwarding header must redirect. Supplied-PEM negative phases separately require refusal-or-redirect with no session cookie. | Owner should repeat the browser/public HTTP redirect check on the actual domain. |
| Two alternatives are documented and work: self-issued certificate without a domain, and operator-supplied certificate. | Validation deliberately accepts single-label internal input; real internal TLS runs on `localhost`, trusts its generated root, and rejects an unrelated root. Supplied mode uses a generated operator CA/certificate via `--resolve` and exercises sign-in. | Private CA is not represented as public browser/default-`clawctl` trust. |
| If a certificate cannot be obtained, the reason is clear and sign-in never falls back to plaintext. | Missing PEM requires nonzero Compose failure plus exact bind-source diagnostic and absent/nonrunning proxy; mismatched key requires nonzero exited/restarting proxy plus precise Caddy load diagnostic; both prohibit plaintext sign-in fallback. | Public ACME issuance failure behavior must be observed on the authorized domain/host. |

Supplemental ownership evidence: fixtures cover same-ID live lease contention,
collision/symlink preservation, partial-up cleanup, inventory/down failures,
and owned marker/exit-artifact write failures. Release artifact verification
passed for default `26.12.2` and nondefault `26.12.3`, including owned cleanup;
these substantiate release safety but do not replace the seven #1100 criteria.

Source scope: local tests ran on `fbe972b109332f47a3c9877d6abbf5ea8b6f83fc`
plus the 48-line `scripts/verify-https.sh`/`scripts/test-verify-https-ownership.sh`
patch committed in `3191db5c`. Product configuration and application source are
unchanged between those commits; the expected nonzero diff is verifier-root
sourceability plus bounded ownership fixtures and evidence/docs, not a failed
equivalence claim.

The original nondefault artifact and full-test commands overlapped
inadvertently but were preserved to independent exit `0` records. The full-test
tee wrapper captured the `make` result but did not independently prove a tee
write failure; retained component logs and nonempty exits are the detailed
completion evidence. Historical `1100-final-final-5ed98868927e` (exit `2`) and
`1100-https-adb91354cb21cbada94d` (exit `1`) remain failures, not release
evidence.

Manual security self-attestation reviewed port exposure, supplied-key mounts,
cookie flags, no-plaintext failure behavior, cleanup ownership, and immutable
release boundaries. No external rating or co-author attribution is claimed.
Issue #1100 remains open pending the owner public-domain/authorized-host hand
check; no merge, tag, publication, deployment, DNS, firewall, or issuance was
performed here.
