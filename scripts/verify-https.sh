#!/usr/bin/env bash
# Isolated HTTPS functional test. It intentionally uses Caddy's private CA:
# this proves lifecycle mechanics only, never public browser trust.
set -euo pipefail

run_id=${CLAWRIUM_HTTPS_VERIFY_RUN_ID:-$(od -An -N12 -tx1 /dev/urandom | tr -d ' \n')}
case "$run_id" in *[!a-zA-Z0-9-]*|'') echo 'CLAWRIUM_HTTPS_VERIFY_RUN_ID must be alphanumeric or hyphenated' >&2; exit 2;; esac
project="clawrium1100-${run_id}"
http_port=${CLAWRIUM_HTTPS_VERIFY_HTTP_PORT:-18480}
https_port=${CLAWRIUM_HTTPS_VERIFY_HTTPS_PORT:-18443}
case "$http_port:$https_port" in *[!0-9:]*|:) echo 'HTTPS verification ports must be numeric' >&2; exit 2;; esac
tmp=$(mktemp -d "${TMPDIR:-/tmp}/${project}.XXXXXX")
owned=0
proxy_container="${project}-proxy-1"

resources_exist() {
  local out
  out=$(docker ps -aq --filter "label=com.docker.compose.project=${project}") || return 2
  test -z "$out" || return 0
  out=$(docker volume ls -q --filter "label=com.docker.compose.project=${project}") || return 2
  test -z "$out" || return 0
  out=$(docker network ls -q --filter "label=com.docker.compose.project=${project}") || return 2
  test -z "$out" || return 0
  return 1
}
cleanup() {
  local prior=$1 clean=0
  if (( owned )); then docker compose -p "$project" -f compose.yaml -f compose.https.internal.yaml down -v --remove-orphans || clean=1; fi
  rm -rf "$tmp" || clean=1
  if (( owned )) && resources_exist; then echo "owned HTTPS resources remain" >&2; clean=1; else test $? -ne 2 || { echo 'could not inventory HTTPS cleanup' >&2; clean=1; }; fi
  (( prior != 0 )) && return "$prior"; return "$clean"
}
trap 'code=$?; trap - EXIT; cleanup "$code"; exit $?' EXIT

if resources_exist; then echo "refusing existing Compose project ${project}" >&2; exit 1; else test $? -ne 2 || { echo 'could not inventory HTTPS project' >&2; exit 1; }; fi
for port in "$http_port" "$https_port"; do
  if docker ps --format '{{.Ports}}' | grep -Eq "[:.]${port}->"; then echo "refusing occupied HTTPS test port ${port}" >&2; exit 1; fi
done
owned=1
export CLAWRIUM_ADDRESS=localhost CLAWRIUM_HTTP_PORT="$http_port" CLAWRIUM_HTTPS_PORT="$https_port" CLAWRIUM_ADMIN_PASSWORD='local-https-test-password'
compose=(docker compose -p "$project" -f compose.yaml -f compose.https.internal.yaml)
"${compose[@]}" up --build -d

for _ in $(seq 1 45); do
  docker cp "$proxy_container:/data/caddy/pki/authorities/local/root.crt" "$tmp/root.crt" 2>/dev/null && break
  sleep 1
done
test -s "$tmp/root.crt"
for _ in $(seq 1 45); do
  curl --fail --silent --show-error --cacert "$tmp/root.crt" "https://localhost:${https_port}/healthz" >"$tmp/health.json" && break
  sleep 1
done
jq -e '.status == "healthy" and .database == "connected"' "$tmp/health.json" >/dev/null

# HTTP must redirect before the kernel can parse body/credentials.
http_code=$(curl --silent --output "$tmp/http.body" --write-out '%{http_code}' --max-redirs 0 -H 'Content-Type: application/json' --data '{"username":"admin","password":"not-sent"}' "http://localhost:${http_port}/api/auth/sign-in")
test "$http_code" = 308
test ! -s "$tmp/http.body"

headers="$tmp/login.headers"
curl --fail --silent --show-error --cacert "$tmp/root.crt" -D "$headers" -o /dev/null -H 'Content-Type: application/json' --data '{"username":"admin","password":"local-https-test-password"}' "https://localhost:${https_port}/api/auth/sign-in"
grep -qi '^Set-Cookie: clawrium_session=.*; Secure;.*HttpOnly' "$headers"
if docker port "${project}-server-1" 8080 >/dev/null 2>&1 || docker port "${project}-db-1" 5432 >/dev/null 2>&1; then
  echo 'backend or database port unexpectedly published in HTTPS mode' >&2; exit 1
fi

fingerprint_before=$(openssl s_client -connect "localhost:${https_port}" -servername localhost -CAfile "$tmp/root.crt" </dev/null 2>/dev/null | openssl x509 -noout -fingerprint -sha256)
"${compose[@]}" restart proxy
for _ in $(seq 1 20); do curl --fail --silent --cacert "$tmp/root.crt" "https://localhost:${https_port}/healthz" >/dev/null && break; sleep 1; done
fingerprint_after=$(openssl s_client -connect "localhost:${https_port}" -servername localhost -CAfile "$tmp/root.crt" </dev/null 2>/dev/null | openssl x509 -noout -fingerprint -sha256)
test "$fingerprint_before" = "$fingerprint_after"

# A supplied-certificate configuration fails closed if either PEM is absent.
if CLAWRIUM_DOMAIN=example.invalid docker run --rm -e CLAWRIUM_DOMAIN -v "$PWD/deploy/https/Caddyfile.supplied:/etc/caddy/Caddyfile:ro" caddy:2.11.9-alpine caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile >/dev/null 2>&1; then
  echo 'supplied-certificate Caddyfile unexpectedly validated without PEM files' >&2; exit 1
fi
echo 'PASS: isolated private-CA HTTPS lifecycle (not public-trust evidence)'
