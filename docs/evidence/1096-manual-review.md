# Issue 1096 manual review

Review mode was determined from `.claude/itx-config.json`: it is absent in
this worktree, so `review_enabled` resolves to `false` under the repository's
documented fallback. The task prohibits ITX; it does not prohibit ATX. Because
automated review is disabled, the documented manual-review path applies; no
ATX transport or rating is claimed. This review covers the issue-1096 scope.

Reviewed concerns:

- The database constraint permits only the one `admin` identity; there are no
  account-management routes or commands.
- Passwords use bcrypt and session tokens are random values represented only
  by SHA-256 hashes in PostgreSQL. Neither the server nor the Compose test
  writes a generated password to logs or checked-in evidence.
- Authentication wraps every route other than health and sign-in. Cookie
  sessions are HttpOnly, SameSite=Strict, expire after 12 hours, and are
  revoked on logout, password recovery, or password changes (except the
  current password-change session).
- The pending bootstrap secret is AES-GCM encrypted using the existing
  installation key before it reaches its mode-0600 delivery file. It is
  decrypted only by the local maintenance command and deleted on consumption,
  reset, or password change; recovery accepts a password only on standard
  input from a machine-local Compose exec path.
- The isolated Compose acceptance script exercises migrations, restart
  persistence, auth failure/success, throttling, session revocation, expiry,
  logout, immutable account constraints, recovery, networking, and key
  refusal behavior.

No blocking issues found in this manual review.
