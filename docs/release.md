# Release and installation

This document records the v26.12.3 release and its installation inputs.
Earlier release records remain immutable historical evidence. Future releases are
made from a reviewed commit on `main`; do not publish from a pull request or a
local tree.

## Clean-machine installation (Linux server)

Install Docker Engine with the Compose plugin, then create an empty directory.
Download the versioned install input (not a branch URL) and make an owner-only
environment file:

```bash
mkdir -p clawrium/build clawrium/deploy/https && cd clawrium
curl -fLo build/docker-compose.install.yml https://raw.githubusercontent.com/ric03uec/clawrium/v26.12.3/build/docker-compose.install.yml
umask 077
# DATABASE_URL is assembled by Compose, so use this generated URI-safe value.
# Do not paste an arbitrary password here: characters such as @, :, /, ?, and
# % need URI encoding and are deliberately not accepted by this simple path.
db_password=$(od -An -N20 -tx1 /dev/urandom | tr -d ' \n')
admin_password=$(od -An -N20 -tx1 /dev/urandom | tr -d ' \n')
test "${#db_password}" -eq 40
test "${#admin_password}" -eq 40
test "$db_password" != "$admin_password"
cat > .env <<EOF
CLAWRIUM_IMAGE=ghcr.io/ric03uec/clawrium
CLAWRIUM_DB_PASSWORD=$db_password
CLAWRIUM_ADMIN_PASSWORD=$admin_password
EOF
docker compose -f build/docker-compose.install.yml --env-file .env up -d --wait
curl -fsS http://127.0.0.1:8080/healthz
```

The generated values are never printed; `.env` is owner-readable only because
of `umask 077`. Keep that local file private and do not commit or send it. The
owner can read `CLAWRIUM_ADMIN_PASSWORD` from that local `.env` when first
signing in (or later use the documented administrative recovery path); it is a
credential, not an example value to share.

The server is loopback-only and Postgres has no host port. The Compose file has
no `build` entry: it pulls `ghcr.io/ric03uec/clawrium:26.12.3`. Upgrade only by
changing the image tag deliberately, then running
`docker compose -f build/docker-compose.install.yml --env-file .env up -d`.

## Client installation

Download exactly one matching `clawctl-<os>-<arch>` asset and `checksums.txt`
from the published `v26.12.3` GitHub release. Select `linux-amd64`, `linux-arm64`,
`darwin-amd64`, or `darwin-arm64` to match `uname -s` and `uname -m`; no source
checkout or local build is required. Install to a directory you can write (use
`$HOME/.local/bin` below, and add it to `PATH` if necessary):

```bash
curl -fLO https://github.com/ric03uec/clawrium/releases/download/v26.12.3/clawctl-linux-amd64
curl -fLO https://github.com/ric03uec/clawrium/releases/download/v26.12.3/checksums.txt
sha256sum -c checksums.txt --ignore-missing
mkdir -p "$HOME/.local/bin"
install -m 0755 clawctl-linux-amd64 "$HOME/.local/bin/clawctl"
export PATH="$HOME/.local/bin:$PATH"
clawctl version
```

On macOS, substitute `clawctl-darwin-amd64` or `clawctl-darwin-arm64` and run
`shasum -a 256 -c checksums.txt --ignore-missing` before `install`.

Supported client targets are Linux `amd64`/`arm64` and macOS `amd64`/`arm64`.
The macOS builds are CGO-disabled cross-build artifacts; CI verifies compilation
and checksums but does not claim macOS runtime execution on Linux runners.

## Maintainer release procedure

1. Merge a reviewed PR after the four required `test-*` checks are green. Confirm
   the merged `main` SHA is the reviewed source; never retag a changed source.
2. On the exact reviewed `main` commit, create and push the new annotated tag
   `v26.12.3`. Never move or overwrite a tag or release.
3. Before publication, the tag-only workflow validates the exact tag/ref/version,
   main ancestry, and that neither the GitHub release nor immutable image tag
   already exists. It then runs `make full-test` and the release-artifact gate.
   The one complete local/release command is `make full-test`; it runs the four
   independently runnable tiers (`make test-unit`, `make test-api`, `make test-cli`,
   and `make test-ui`) plus the release-only checks. Only then does it publish
   `ghcr.io/ric03uec/clawrium:26.12.3` for
   `linux/amd64,linux/arm64` and the four `clawctl-*` assets plus `checksums.txt`.
4. Independently perform the clean-machine commands above and record the health
   version, client `version`, GUI footer version, image digest, asset checksum
   verification, workflow URL, and the maintainer's hand verification.

The tag-trigger workflow has write permissions. CI for pull requests has only
read permission and cannot publish packages or releases.

## HTTPS source-free inputs

For managed HTTPS, download every overlay input from the same
immutable tag before Compose starts; never mix a tagged Compose file with a
branch Caddyfile or validator. The managed mode accepts one bare DNS name
(letters, digits, dots, and interior hyphens; no scheme, port, path, wildcard,
or whitespace), and rejects Caddy-local suffixes such as `.localhost`,
`.local`, `.internal`, and `.home.arpa` rather than silently selecting a
private issuer. Internal mode accepts that form, a single-label internal name,
`localhost`, or a valid IPv4 address.

```bash
curl -fLo build/docker-compose.https.yml https://raw.githubusercontent.com/ric03uec/clawrium/v26.12.3/build/docker-compose.https.yml
curl -fLo build/docker-compose.https.internal.yml https://raw.githubusercontent.com/ric03uec/clawrium/v26.12.3/build/docker-compose.https.internal.yml
curl -fLo build/docker-compose.https.supplied.yml https://raw.githubusercontent.com/ric03uec/clawrium/v26.12.3/build/docker-compose.https.supplied.yml
for file in Caddyfile.managed Caddyfile.internal Caddyfile.supplied validate-and-run.sh; do
  curl -fLo "deploy/https/$file" "https://raw.githubusercontent.com/ric03uec/clawrium/v26.12.3/deploy/https/$file"
done
chmod 0755 deploy/https/validate-and-run.sh
```

The `build/` and `deploy/https/` paths must remain siblings: the overlays bind
their Caddy inputs through `../deploy/https` relative to `build/`. Use the
matching install file and overlay, for example
`docker compose -f build/docker-compose.install.yml -f build/docker-compose.https.yml --env-file .env up -d --wait`.

If publication stops after the immutable tag is pushed, do not force-push or
move it. Inspect the failed workflow and existing release/image state; repair
the workflow or publication permission, then use a reviewed maintainer retry
that only fills genuinely absent assets for that same tag. If any immutable
artifact already differs, stop and escalate rather than overwriting it.
