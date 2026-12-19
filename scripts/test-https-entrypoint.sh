#!/usr/bin/env bash
# Boundary tests for values substituted into Caddyfile syntax.  A fake caddy
# proves rejected input never reaches the parser/runtime.
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
tmp=$(mktemp -d); trap 'rm -rf -- "$tmp"' EXIT
mkdir "$tmp/bin"
cat >"$tmp/bin/caddy" <<'EOF'
#!/bin/sh
printf invoked >"$FAKE_CADDY_CALL"
exit 42
EOF
chmod 700 "$tmp/bin/caddy"

run() {
  local mode=$1 address=$2 email=${3:-admin@example.test} call="$tmp/call"
  rm -f "$call"
  set +e
  PATH="$tmp/bin:$PATH" FAKE_CADDY_CALL="$call" CLAWRIUM_TLS_MODE="$mode" \
    CLAWRIUM_DOMAIN="$address" CLAWRIUM_ADDRESS="$address" CLAWRIUM_ACME_EMAIL="$email" \
    "$root/deploy/https/validate-and-run.sh" >/dev/null 2>"$tmp/stderr"
  result=$?
  set -e
}
valid() { run "$@"; [[ $result -eq 42 && -f "$tmp/call" ]]; }
invalid() { run "$@"; [[ $result -eq 64 && ! -e "$tmp/call" ]]; }

valid managed public.example 'ops+acme@example.test'
valid supplied private.example
valid internal localhost
valid internal 127.0.0.1
# Internal names are deliberately accepted only by explicit internal mode.
valid internal node1
for bad in 'https://example.test' 'example.test:443' 'example.test/path' 'bad name.test' $'bad\nname.test' '*.example.test' '999.1.1.1'; do
  invalid managed "$bad"
done
for local_name in app.localhost app.local app.internal app.home.arpa APP.LOCAL; do
  invalid managed "$local_name"
done
for bad_email in 'ops example.test' $'ops@example.test\nfoo' 'ops@example.test}' 'ops@example.test"' 'ops@example'; do
  invalid managed public.example "$bad_email"
done
echo 'HTTPS entrypoint fixtures passed'
