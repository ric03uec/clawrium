# #1100 HTTPS acceptance ledger

Candidate `26.12.2` leaves the immutable `v26.12.1` release untouched. The
final combined gate was `1100-final-final-cdcdf4c9eb53defe0c87` (exit `0`). It
tested `fbe972b109332f47a3c9877d6abbf5ea8b6f83fc` plus the then-uncommitted
sourceable-root and ownership-fixture diff preserved by this commit.

| Acceptance criterion | Final local evidence | Public/owner boundary |
| --- | --- | --- |
| Managed mode is public-only | Domain validation rejects local suffixes and malformed names; internal names are only supported by the explicit internal overlay. | Owner must provide an authorized public domain and Linux host. |
| TLS configuration is constrained | Caddy 2.11.9 renewal config and persistent `/data`/`/config` mounts are rendered; proxy `80/443` are loopback-only and server/DB have no host bindings. | Actual ACME issuance/reachability is not locally claimed. |
| Trust and session lifecycle work | Internal-root trust succeeds; wrong root fails; HTTPS sign-in has `Secure`, `HttpOnly`, `SameSite=Strict`; logout revokes the captured session; trusted `clawctl` succeeds and untrusted trust fails. | Browser/default-`clawctl` trust against public issuance is an owner hand check. |
| Certificate persistence and renewal work | Normal leaf bytes match across proxy restart; ephemeral 30-second issuer/2-second scan requires a changed leaf with later expiry. | This is not proof of public ACME renewal. |
| Supplied certificate failures fail closed | Missing PEM requires nonzero Compose bind failure, exact diagnostic, nonrunning proxy, and refused-or-redirect/no-cookie HTTP. Mismatched key requires nonzero exited/restarting proxy, precise Caddy load diagnostic, and no plaintext fallback. | Ephemeral private credentials are removed and never committed. |
| Ownership errors propagate | Fixtures prove same-ID live lease contention, collision/symlink preservation, partial-up cleanup, down/inventory errors, owned marker-removal failure, and owned exit-artifact write failure. | Only acquired owned resources are touched. |
| Release artifact modes work | `26.12.2` and nondefault `26.12.3` runs validate four immutable client binaries/checksums, image/Compose health, authenticated GUI footer, and owned cleanup. | No image, tag, package, deployment, DNS, firewall, or certificate was published. |

Final evidence: combined `1100-final-final-cdcdf4c9eb53defe0c87` exit `0`;
TLS component `1100-https-09c11402ab11b81dabad` exit `0`; GUI component
`1100-gui-full-0dc6c4aef4b698a0` exit `0`; default artifact
`1099-artifacts-fbe972b1-b43ea119fbedb621769f81bf` exit `0`; nondefault
artifact `1099-artifacts-fbe972b1-nondefault-d7a138fc452b1ef1` exit `0`.
The original nondefault and full commands overlapped inadvertently but were
preserved to independent terminal exits. The full-test tee wrapper recorded
the `make` status but did not independently prove a tee write failure; retained
component logs/exits provide the detailed completion record.

Earlier `1100-final-final-5ed98868927e` (exit `2`) and
`1100-https-adb91354cb21cbada94d` (exit `1`) remain historical failures and
are not release evidence. Manual self-attestation reviewed port exposure,
supplied-key mounting, cookie flags, cleanup ownership, and immutable-release
boundaries. No external review rating or co-author attribution is claimed.
Issue #1100 remains open for the owner public-domain/authorized-host hand
check; that is a separate public boundary, not a failed local gate.
