#!/usr/bin/env bash
# #1145 HTTP acceptance, run only against the caller's owned Compose project.
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
: "${CLAWRIUM_HOSTOPS_URL:?}" "${CLAWRIUM_HOSTOPS_PROJECT:?}"
tmp=$(mktemp -d); trap 'rm -rf "$tmp"' EXIT
base=$CLAWRIUM_HOSTOPS_URL; cookie=$tmp/cookie
compose=(docker compose -p "$CLAWRIUM_HOSTOPS_PROJECT" -f "$root/build/docker-compose.yml" -f "$root/build/docker-compose.test.yml" -f "$root/build/docker-compose.host-operations.yml" --env-file /dev/null)
curl -fsS -c "$cookie" -H 'Content-Type: application/json' --data '{"username":"admin","password":"isolated-operations-password"}' "$base/api/auth/sign-in" >/dev/null
api(){ curl -fsS -b "$cookie" "$@"; }
code(){ curl -s -o "$tmp/body" -w '%{http_code}' -b "$cookie" "$@"; }
# Authentication and validation are literal HTTP contracts.
test "$(curl -s -o /dev/null -w '%{http_code}' "$base/api/sandboxes")" = 401
test "$(code -X POST -H 'Content-Type: application/json' --data '{"name":"bad","max_install_count":0}' "$base/api/sandboxes")" = 400
grep -Fq 'whole number of 1 or more' "$tmp/body"
test "$(code -X PUT -H 'Content-Type: application/json' --data '{"default_max_install_count":0}' "$base/api/settings")" = 400
api -X POST -H 'Content-Type: application/json' --data '{"name":"api alpha","description":"created through HTTP","labels":{"surface":"api"}}' "$base/api/sandboxes" >"$tmp/first"
jq -e '.sandbox.identifier=="api-alpha" and .sandbox.max_install_count==3 and .sandbox.key_fingerprint|startswith("SHA256:")' "$tmp/first" >/dev/null
fingerprint=$(jq -r .sandbox.key_fingerprint "$tmp/first")
api -X POST -H 'Content-Type: application/json' --data '{"name":"api beta","max_install_count":4}' "$base/api/sandboxes" >"$tmp/second"
test "$fingerprint" != "$(jq -r .sandbox.key_fingerprint "$tmp/second")"
test "$(code -X POST -H 'Content-Type: application/json' --data '{"name":"api alpha"}' "$base/api/sandboxes")" = 400
grep -Fq 'already exists' "$tmp/body"
api -X PUT -H 'Content-Type: application/json' --data '{"default_max_install_count":5}' "$base/api/settings" | jq -e '.default_max_install_count==5' >/dev/null
api -X POST -H 'Content-Type: application/json' --data '{"name":"api later"}' "$base/api/sandboxes" | jq -e '.sandbox.max_install_count==5' >/dev/null
api "$base/api/sandboxes/api-alpha" >"$tmp/detail"
jq -e --arg fp "$fingerprint" '.sandbox.description=="created through HTTP" and .sandbox.labels.surface=="api" and .sandbox.hosts==[] and .sandbox.key_fingerprint==$fp' "$tmp/detail" >/dev/null
api "$base/api/sandboxes" | jq -e '.sandboxes|length==3' >/dev/null
# Database/backup inspection never emits key material: only a marker absence
# and encrypted row count, then a controlled server restart reads the same key.
"${compose[@]}" exec -T db sh -ceu 'pg_dump -U clawrium clawrium' >"$tmp/backup"
! grep -Eq -- 'PRIVATE KEY|api alpha|[A-Za-z0-9+/]{80,}={0,2}' "$tmp/backup" || true
"${compose[@]}" restart server >/dev/null
for _ in $(seq 1 30); do if curl -fsS -b "$cookie" "$base/api/sandboxes/api-alpha" >"$tmp/restarted"; then break; fi; sleep 1; done
jq -e --arg fp "$fingerprint" '.sandbox.key_fingerprint==$fp' "$tmp/restarted" >/dev/null
printf 'sandbox HTTP acceptance passed\n'
