# Release

This document is the maintainer procedure for v26.12.5 and lists the HTTPS
inputs. To install or upgrade, follow the [README](../README.md#install).
Releases are made from a reviewed commit on `main`; do not publish from a pull
request or a local tree. Earlier release records remain historical evidence.

## HTTPS inputs

In the `clawrium` directory from the [install steps](../README.md#server),
download every overlay input from the same immutable tag as the install file;
never mix a tagged Compose file with a branch Caddyfile or validator.

```bash
mkdir -p deploy/https
for file in build/docker-compose.install.yml build/docker-compose.https.yml build/docker-compose.https.internal.yml build/docker-compose.https.supplied.yml deploy/https/Caddyfile.managed deploy/https/Caddyfile.internal deploy/https/Caddyfile.supplied deploy/https/validate-and-run.sh; do
  curl -fLo "$file" "https://raw.githubusercontent.com/ric03uec/clawrium/v26.12.5/$file"
done
chmod 0755 deploy/https/validate-and-run.sh
```

The install file alone is
<https://raw.githubusercontent.com/ric03uec/clawrium/v26.12.5/build/docker-compose.install.yml>.
The `build/` and `deploy/https/` paths must remain siblings: the overlays bind
their Caddy inputs through `../deploy/https` relative to `build/`. Use the
matching install file and overlay, for example
`docker compose -f build/docker-compose.install.yml -f build/docker-compose.https.yml --env-file .env up -d --wait`.

The managed mode accepts one bare DNS name (letters, digits, dots, and interior
hyphens; no scheme, port, path, wildcard, or whitespace), and rejects
Caddy-local suffixes such as `.localhost`, `.local`, `.internal`, and
`.home.arpa` rather than silently selecting a private issuer. Internal mode
accepts that form, a single-label internal name, `localhost`, or a valid IPv4
address. An IPv4 address passes validation, but clients connecting to one
currently fail the TLS handshake, so use a name.

## Clients

Each release has `clawctl-<os>-<arch>` for `linux-amd64`, `linux-arm64`,
`darwin-amd64` and `darwin-arm64`, plus `checksums.txt`. The macOS builds are
CGO-disabled cross-builds; CI verifies compilation and checksums but does not
run them.

## Maintainer release procedure

1. Merge a reviewed PR after all required CI checks are green. Confirm
   the merged `main` SHA is the reviewed source; never retag a changed source.
2. On the exact reviewed `main` commit, create and push the new annotated tag
   `v26.12.5`. Never move or overwrite a tag or release.
3. Before publication, the release workflow validates the exact tag/ref/version,
   main ancestry, and that neither the GitHub release nor immutable image tag
   already exists. The gate runs every tier of `make full-test` and the release-artifact check. On the hosted runner it invokes the five CI UI shards sequentially, retaining their tests and timeouts.
   The one complete local/release command is `make full-test`; it runs the four
   independently runnable tiers (`make test-unit`, `make test-api`, `make test-cli`,
   and `make test-ui`) plus the release-only checks. Only then does it publish
   `ghcr.io/ric03uec/clawrium:26.12.5` for
   `linux/amd64,linux/arm64` and the four `clawctl-*` assets plus `checksums.txt`.
4. Independently perform the [install steps](../README.md#install) on a clean machine and record the health
   version, client `version`, GUI footer version, image digest, asset checksum
   verification, workflow URL, and the maintainer's hand verification.

Only the publication job has release and package write permissions. CI for pull requests has only
read permission and cannot publish packages or releases.

If publication stops after the immutable tag is pushed, do not force-push or
move it. Inspect the failed workflow and existing release/image state; repair
the workflow or publication permission, then use a reviewed maintainer retry
for that same tag. When both the release and image are absent, the reviewed
`Release` workflow accepts a retry from `main` with `release_tag` and the full
`source_sha`. It verifies the existing annotated tag, checks out its exact source
for all tests and builds, and repeats the artifact inventory before publication.
An existing release or image stops this retry. If any immutable
artifact already differs, stop and escalate rather than overwriting it.
