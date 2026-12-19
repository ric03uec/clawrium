# Issue 1096 manual review

Automated review was not requested: the task explicitly prohibits ITX use, so
no ITX/ATX transport was invoked. This review covers the committed issue-1096
scope only.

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
- The bootstrap secret is mode 0600, printed only by a local maintenance
  command, and deleted before the command returns. Recovery accepts a password
  only on standard input from a machine-local Compose exec path.
- The isolated Compose acceptance script exercises migrations, restart
  persistence, auth failure/success, throttling, session revocation, expiry,
  logout, immutable account constraints, recovery, networking, and key
  refusal behavior.

No blocking issues found in this manual review.
