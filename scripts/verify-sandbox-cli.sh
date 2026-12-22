#!/usr/bin/env bash
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd); : "${CLAWRIUM_HOSTOPS_URL:?}" "${CLAWRIUM_HOSTOPS_PASSWORD:?}"
tmp=$(mktemp -d); trap 'rm -rf "$tmp"' EXIT
bin=$tmp/clawctl; export CLAWRIUM_CONFIG_DIR=$tmp/config
go build -o "$bin" "$root/backend/client/cmd/clawctl"; cli(){ "$bin" "$@"; }
cli server set "$CLAWRIUM_HOSTOPS_URL" >/dev/null; printf '%s\n' "$CLAWRIUM_HOSTOPS_PASSWORD" | cli sign-in --password-stdin >/dev/null
cli settings get >"$tmp/settings-initial"; grep -Fq 'Default max install count: 3' "$tmp/settings-initial"
cli sandbox create cli-explicit --description 'CLI fixture' --label origin=cli --max-install-count 2 >$tmp/create
id=$(sed -n 's/^Identifier: //p' "$tmp/create"); grep -Fq 'Description: CLI fixture' "$tmp/create"; cli sandbox describe "$id" >"$tmp/describe-id"; grep -Fq 'Max install count: 2' "$tmp/describe-id"; cli sandbox get >"$tmp/list"; grep -Fq "cli-explicit $id" "$tmp/list"
cli settings set default-max-install-count 5 >"$tmp/settings-updated"; grep -Fq 'Default max install count: 5' "$tmp/settings-updated"; cli sandbox create cli-default >"$tmp/default"; grep -Fq 'Max install count: 5' "$tmp/default"; cli sandbox describe cli-explicit >"$tmp/describe-explicit"; grep -Fq 'Max install count: 2' "$tmp/describe-explicit"
if cli sandbox create cli-explicit >$tmp/duplicate 2>&1; then exit 1; fi
grep -Fq 'already exists' $tmp/duplicate
if cli sandbox create bad --max-install-count 0 >$tmp/invalid 2>&1; then exit 1; fi
grep -Fq 'whole number of 1 or more' $tmp/invalid
