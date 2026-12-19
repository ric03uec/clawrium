# Release and installation

This document is the release runbook for v26.12.1. A release is made from a
reviewed commit on `main`; do not publish from a pull request or a local tree.

## Clean-machine installation (Linux server)

Install Docker Engine with the Compose plugin, then create an empty directory.
Download the versioned install input (not a branch URL) and make an owner-only
environment file:

```bash
mkdir clawrium && cd clawrium
curl -fLO https://raw.githubusercontent.com/ric03uec/clawrium/v26.12.1/compose.install.yaml
umask 077
cat > .env <<'EOF'
CLAWRIUM_IMAGE=ghcr.io/ric03uec/clawrium
CLAWRIUM_DB_PASSWORD=replace-with-a-long-random-password
# Optional on a brand-new installation; otherwise retrieve once with clawrium-admin.
CLAWRIUM_ADMIN_PASSWORD=replace-with-a-long-random-password
EOF
docker compose -f compose.install.yaml --env-file .env up -d --wait
curl -fsS http://127.0.0.1:8080/healthz
```

The server is loopback-only and Postgres has no host port. The Compose file has
no `build` entry: it pulls `ghcr.io/ric03uec/clawrium:26.12.1`. Upgrade only by
changing the image tag deliberately, then running
`docker compose -f compose.install.yaml --env-file .env up -d`.

## Client installation

Download exactly one matching `clawctl-<os>-<arch>` asset and `checksums.txt`
from the `v26.12.1` GitHub release, verify it before making it executable, then
point it to the loopback server or a separately secured endpoint:

```bash
curl -fLO https://github.com/ric03uec/clawrium/releases/download/v26.12.1/clawctl-linux-amd64
curl -fLO https://github.com/ric03uec/clawrium/releases/download/v26.12.1/checksums.txt
sha256sum -c checksums.txt --ignore-missing
install -m 0755 clawctl-linux-amd64 /usr/local/bin/clawctl
clawctl version
```

On macOS, substitute `clawctl-darwin-amd64` or `clawctl-darwin-arm64` and run
`shasum -a 256 -c checksums.txt --ignore-missing` before `install`.

Supported client targets are Linux `amd64`/`arm64` and macOS `amd64`/`arm64`.
The macOS builds are CGO-disabled cross-build artifacts; CI verifies compilation
and checksums but does not claim macOS runtime execution on Linux runners.

## Maintainer release procedure

1. Merge a reviewed PR after its required `full-suite` check is green.
2. On the exact reviewed `main` commit, create and push the new annotated tag
   `v26.12.1`. Never move or overwrite a tag or release.
3. The tag-only Release workflow first runs `make full-test`. It publishes only
   if that gate succeeds, to `ghcr.io/ric03uec/clawrium:26.12.1` and the GitHub
   release assets with `checksums.txt`.
4. Independently perform the clean-machine commands above and record the health
   version, client `version`, GUI footer version, image digest, asset checksum
   verification, workflow URL, and the maintainer's hand verification.

The tag-trigger workflow has write permissions. CI for pull requests has only
read permission and cannot publish packages or releases.
