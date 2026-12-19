## Summary

Adds Caddy 2.11.9 HTTPS overlays with managed, internal, and supplied
certificate modes, strict managed-domain validation, Secure cookies, and
guarded lifecycle/release verification. Candidate `26.12.2` does not alter
immutable `v26.12.1`.

## Testing

- `make test`, `make lint`, `make build`, and `make https-verify-fixtures` — pass
- `make release-artifacts` (`26.12.2`) — pass
- `CLAWRIUM_RELEASE_VERSION=26.12.3 make release-artifacts` — pass
- `make full-test` — pass; combined, TLS, and GUI component exits are retained as final evidence

The combined run tested `fbe972b1` plus the sourceable-root/fixture diff
committed with this evidence. The tee wrapper captured `make` status but did
not independently prove a tee-write failure; detailed component logs/exits are
retained instead. Its overlap with the nondefault artifact command is recorded
honestly; both original commands independently reached exit `0`.

## Security/manual checklist

- [x] Server/database have no host bindings; local proxy publications are loopback-only.
- [x] HTTPS sessions are `Secure`, `HttpOnly`, `SameSite=Strict`; logout revocation is exercised.
- [x] Missing and mismatched supplied PEMs fail closed without plaintext authentication fallback.
- [x] Keys, passwords, and cookies are not committed in logs/evidence.
- [x] Existing `v26.12.1` assets/tags are untouched; no publication occurred.
- [ ] Owner must complete public-domain/authorized-host, browser/default-`clawctl` trust, and managed public issuance/renewal checks before closing #1100.
