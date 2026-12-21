#!/usr/bin/env bash
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
: "${CLAWRIUM_HOSTOPS_URL:?}" "${CLAWRIUM_HOSTOPS_PROJECT:?}"
tmp=$(mktemp -d); trap 'rm -rf "$tmp"' EXIT
base=$CLAWRIUM_HOSTOPS_URL; cookie=$tmp/cookie
compose=(docker compose -p "$CLAWRIUM_HOSTOPS_PROJECT" -f "$root/build/docker-compose.yml" -f "$root/build/docker-compose.test.yml" -f "$root/build/docker-compose.host-operations.yml" --env-file /dev/null)
signin(){ curl -fsS -c "$cookie" -H 'Content-Type: application/json' --data '{"username":"admin","password":"isolated-operations-password"}' "$base/api/auth/sign-in" >/dev/null; }
api(){ curl -fsS -b "$cookie" "$@"; }
code(){ curl -s -o "$tmp/body" -w '%{http_code}' -b "$cookie" "$@"; }
setup(){ local n=$1 a=$2 s=$3; api -H 'Content-Type: application/json' --data "{\"name\":\"$n\",\"address\":\"$a\",\"user\":\"clawrium\",\"labels\":{\"surface\":\"http\"}}" "$base/api/hosts/setup" >"$tmp/$n"; ! grep -Eq 'PRIVATE KEY' "$tmp/$n"; jq -e '.enrollment_id and .setup' "$tmp/$n" >/dev/null; jq -r .setup "$tmp/$n" | "${compose[@]}" exec -T "$s" sh -s; }
id(){ jq -r .enrollment_id "$tmp/$1"; }
validate(){ api -X POST -H 'Content-Type: application/json' --data "{\"enrollment_id\":\"$(id "$1")\"}" "$base/api/hosts/$1/validate"; }
init(){ api -X POST -H 'Content-Type: application/json' --data "{\"enrollment_id\":\"$(id "$1")\"}" "$base/api/hosts/$1/initialize"; }
waitop(){ local n=$1 o=$2 w=$3 g; for _ in $(seq 1 40); do g=$(api "$base/api/hosts/$n/logs" | jq -r ".operations[]|select(.id==\"$o\")|.status"); test "$g" = "$w" && return; sleep 1; done; return 1; }
signin
for p in /api/hosts/setup /api/hosts/a/validate /api/hosts/a/initialize; do test "$(curl -s -o /dev/null -w '%{http_code}' -X POST "$base$p")" = 401; done
setup http-ready ssh-target:2222 ssh-target; validate http-ready >"$tmp/valid"; jq -e '.host.actual_state=="verified" and .host.platform=="ubuntu/x86_64"' "$tmp/valid" >/dev/null
init http-ready >"$tmp/initial"; op=$(jq -r .operation.id "$tmp/initial"); waitop http-ready "$op" succeeded
api "$base/api/hosts/http-ready" | jq -e '.host.actual_state=="ready" and .host.labels.surface=="http"' >/dev/null
"${compose[@]}" exec -T ssh-target sh -c 'test "$(stat -c %a /home/clawrium/.config/clawrium)" = 700; test "$(stat -c %a /home/clawrium/.config/clawrium/host-state.json)" = 600; python3 -m json.tool /home/clawrium/.config/clawrium/host-state.json >/dev/null'
retry=$(api -X POST "$base/api/hosts/http-ready/operations"|jq -r .id); waitop http-ready "$retry" succeeded
test "$(code -X POST -H 'Content-Type: application/json' --data '{"name":"http-ready","address":"ssh-target-2:2222"}' "$base/api/hosts/setup")" = 409
setup http-unsupported ssh-unsupported:2222 ssh-unsupported; test "$(code -X POST -H 'Content-Type: application/json' --data "{\"enrollment_id\":\"$(id http-unsupported)\"}" "$base/api/hosts/http-unsupported/validate")" = 422; grep -q unsupported "$tmp/body"; test "$(code "$base/api/hosts/http-unsupported")" = 404
api -H 'Content-Type: application/json' --data '{"name":"http-missing","address":"ssh-target-2:2222","user":"clawrium"}' "$base/api/hosts/setup" >"$tmp/http-missing"; test "$(code -X POST -H 'Content-Type: application/json' --data "{\"enrollment_id\":\"$(id http-missing)\"}" "$base/api/hosts/http-missing/validate")" = 422
api -H 'Content-Type: application/json' --data '{"name":"http-unreachable","address":"ssh-target:2223","user":"clawrium"}' "$base/api/hosts/setup" >"$tmp/http-unreachable"; test "$(code -X POST -H 'Content-Type: application/json' --data "{\"enrollment_id\":\"$(id http-unreachable)\"}" "$base/api/hosts/http-unreachable/validate")" = 422
setup http-durable ssh-target-2:2222 ssh-target-2; "${compose[@]}" kill server >/dev/null; "${compose[@]}" up -d server >/dev/null; for _ in $(seq 1 20); do curl -fsS "$base/healthz" >/dev/null && break; sleep 1; done; signin; validate http-durable >/dev/null
setup http-identity ssh-identity:2222 ssh-identity; validate http-identity >/dev/null; init http-identity >"$tmp/identity"; io=$(jq -r .operation.id "$tmp/identity"); waitop http-identity "$io" succeeded; CLAWRIUM_HOSTOPS_PROJECT="$CLAWRIUM_HOSTOPS_PROJECT" "$root/scripts/host-enrollment-fixture.sh" set-machine-id ssh-identity fixture-machine-two; ir=$(api -X POST "$base/api/hosts/http-identity/operations"|jq -r .id); waitop http-identity "$ir" failed; api "$base/api/hosts/http-identity/logs"|jq -e '.operations[-1].lines|index("host identity changed; refusing to operate")' >/dev/null
setup http-failing ssh-failing:2222 ssh-failing; validate http-failing >/dev/null; CLAWRIUM_HOSTOPS_PROJECT="$CLAWRIUM_HOSTOPS_PROJECT" "$root/scripts/host-enrollment-fixture.sh" block-prepare ssh-failing clawrium; init http-failing >"$tmp/failing"; fo=$(jq -r .operation.id "$tmp/failing"); waitop http-failing "$fo" failed; api "$base/api/hosts/http-failing"|jq -e '.host.actual_state=="failed"' >/dev/null; CLAWRIUM_HOSTOPS_PROJECT="$CLAWRIUM_HOSTOPS_PROJECT" "$root/scripts/host-enrollment-fixture.sh" clear-prepare-block ssh-failing clawrium; ro=$(api -X POST "$base/api/hosts/http-failing/operations"|jq -r .id); waitop http-failing "$ro" succeeded
echo 'host enrollment HTTP acceptance passed'
