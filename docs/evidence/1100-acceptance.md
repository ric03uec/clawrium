# #1100 HTTPS acceptance ledger

This candidate is `26.12.2`; it does not alter the immutable `v26.12.1`
release. Public-domain deployment is intentionally pending an owner-controlled
domain and authorized host.

| Acceptance criterion | Local evidence | Public/owner verification |
| --- | --- | --- |
| No configured domain stays local | `compose.install.yaml` remains loopback-only and has no Caddy service | Not required |
| Domain obtains trusted certificate | Managed Caddy overlay selects automatic HTTPS and persists `/data` | Pending owner domain, reachable 80/443, browser and clawctl hand check |
| Certificates persist and renew | `1100-https-cycle5-eef2465338.log` records identical normal internal certificate serial/fingerprint/expiry across proxy restart, then a fresh test-only Caddy storage with a changed serial/fingerprint and later expiry after automatic renewal. The test-only `30s` issuer lifetime and `2s` scan interval are generated only in the verifier. | Public managed-ACME renewal remains pending owner domain/host |
| Only proxy is public | The same owned run inspected actual server/DB port maps (no nonempty host binding) and rendered only `127.0.0.1` proxy publications. Cleanup inventory recorded no owned containers, volumes, or networks. | Not required beyond owner deployment topology review |
| HTTP redirects and no plaintext sign-in | Owned internal HTTPS exercised real sign-in/logout cookie attributes and captured-session revocation; HTTP sign-in with forged forwarding header redirected before authentication. | Public proxy/browser hand check pending |
| Internal and supplied alternatives | The verifier trusted the internal root explicitly, rejected an unrelated valid root with curl exit 60, and exercised a valid private supplied certificate for `clawrium.test` using `--resolve`. | Public browser trust is not claimed for private CAs |
| Issuance/load failures fail closed | Supplied missing-file and mismatched-key phases assert failed proxy diagnostics and no HTTP sign-in fallback; their ephemeral credentials and diagnostic files are removed during owned cleanup. | Managed public issuance failure remains owner-host dependent |

Manual self-attestation: the code and configuration changes were reviewed for
host-port exposure, private key mounting, cookie flags, and immutable-release
boundaries. No automated review-rating configuration was available; no review
rating or third-party attribution is claimed.

The successful isolated lifecycle run is `cycle5-eef2465338` (exit `0`), with
its sanitized transcript and exit artifact retained beside this ledger. Earlier
`cycle*` verifier failures are retained as failed evidence; their project
containers, networks, and volumes were independently confirmed absent before
the successful run.

Post-cycle source hardening additionally requires exact rendered renewal mount
sources, nonzero exited proxy state plus precise PEM load diagnostics, and a
connection-refusal-or-redirect/no-cookie HTTP negative. Those assertions were
added after cycle5 and are deliberately not represented as cycle5 runtime
evidence; they await the coordinator's later combined integration gate.

`1100-final-final-5ed98868927e` is retained as a failed combined-gate run
(exit `2`). Its ordinary lint/build/test and fixture stages completed before
the isolated verifier reached the supplied negative phase; the verifier exit
is `1` and its owned project inventory is empty. This failure is not claimed
as acceptance evidence; the cleanup/state hardening that followed it is in
source and still needs one non-overlapping final runtime gate.
