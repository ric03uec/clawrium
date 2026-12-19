## Summary

Adds Caddy 2.11.9 HTTPS overlays with managed public, internal/self-issued,
and operator-supplied certificate modes; strict managed-domain validation; and
Secure HTTPS session cookies. Candidate `26.12.2` does not modify immutable
`v26.12.1`.

## Acceptance and testing

- No-domain install remains loopback-only with no Caddy/certificate handling.
- Managed-mode configuration/domain validation, internal trust, supplied PEM,
  persistence, automatic test-only renewal, port isolation, HTTP redirect,
  cookie/logout/revocation, and clear fail-closed PEM diagnostics are retained
  in the final combined/TLS evidence.
- `make test`, `make lint`, `make build`, and `make https-verify-fixtures` — pass.
- `make release-artifacts` (`26.12.2`) and nondefault `26.12.3` artifact runs — pass.
- `make full-test` — pass; combined, TLS, and GUI component logs/exits are committed.

The local gates ran on `fbe972b1` plus the 48-line verifier-root/ownership
fixture patch committed in `3191db5c`; product configuration and application
source are unchanged across that span. The expected nonzero script diff is
intentional verification hardening, not a failed source-equivalence result.
The original nondefault artifact and full-test commands overlapped but were
preserved to independent exit `0` records; the tee wrapper limitation and the
separate component exits are recorded in the acceptance ledger.

## Security and manual attestation

- [x] Server/database have no host bindings; local verifier proxy publications are loopback-only.
- [x] HTTPS cookies are `Secure`, `HttpOnly`, and `SameSite=Strict`; logout revocation is exercised.
- [x] Missing and mismatched supplied PEMs fail closed with diagnostics and no plaintext sign-in fallback.
- [x] Committed evidence contains no private keys, passwords, or cookies; immutable release assets are untouched.
- [x] Manual review covered port exposure, key mounts, cookies, no-plaintext failure behavior, cleanup ownership, and release boundaries.
- [ ] Owner must complete the public-domain/authorized-host hand check: reachable 80/443, automatic public issuance/persistence/renewal, browser trust, default `clawctl` trust, and public HTTP redirect. No merge, tag, publish, deploy, DNS/firewall change, or issuance is performed by this PR.
