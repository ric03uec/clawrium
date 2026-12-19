# #1099 install-document credential validation

The clean-install credential-generation block in `docs/release.md` was executed
in an isolated temporary directory. It generated separate database and admin
values, each 40 URI/dotenv-safe hexadecimal characters, wrote `.env` with mode
`0600` under `umask 077`, and validated distinctness and lengths without logging
either generated value. The temporary credential file and directory were removed
after validation.

This is a documentation-only correction: it changes no account, image, Compose
runtime, release guard, or artifact behavior. Existing full-suite, artifact, and
guard evidence therefore remains applicable; matching CI for the pushed docs-only
head is still required before merge.
