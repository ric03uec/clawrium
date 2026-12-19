#!/usr/bin/env bash
# Disposable, loopback-only acceptance test for the HTTPS Compose overlays.
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd); cd "$root"
run_id=${CLAWRIUM_HTTPS_VERIFY_RUN_ID:-$(od -An -N10 -tx1 /dev/urandom | tr -d ' \n')}
case "$run_id" in ''|*[!A-Za-z0-9-]*) echo 'invalid run id' >&2; exit 2;; esac
project="clawrium1100-$run_id"; base="${TMPDIR:-/tmp}/$project"
lease="$base.lease"; marker="$base.owner"; log="docs/evidence/1100-https-$run_id.log"; exit_file="docs/evidence/1100-https-$run_id.exit"
lease_owned=0; marker_owned=0; log_owned=0; exit_owned=0; tmp=''; compose_attempted=0
exists() { [[ -e "$1" || -L "$1" ]]; }
reserve_file() { ! exists "$1" && (set -C; : >"$1"); }
note() { printf '%s\n' "$*" >>"$log"; }
fail() { note "FAIL: $*"; return 1; }

# 1=absent, 0=present, 2=inventory failure. Never conflate these states.
inventory() {
  local items
  items=$(docker ps -aq --filter "label=com.docker.compose.project=$project") || return 2; [[ -z "$items" ]] || return 0
  items=$(docker volume ls -q --filter "label=com.docker.compose.project=$project") || return 2; [[ -z "$items" ]] || return 0
  items=$(docker network ls -q --filter "label=com.docker.compose.project=$project") || return 2; [[ -z "$items" ]] || return 0
  return 1
}
assert_absent() { local rc; inventory || rc=$?; case ${rc:-0} in 0) note 'owned compose resources remain'; return 1;; 1) return 0;; *) note 'owned resource inventory failed'; return 1;; esac; }
cleanup() {
  local task_exit_code=$? cleanup_code=0 final_code
  trap - EXIT
  if (( compose_attempted )); then docker compose -p "$project" -f compose.yaml -f compose.https.internal.yaml down -v --remove-orphans >>"$log" 2>&1 || cleanup_code=1; assert_absent || cleanup_code=1; fi
  [[ -z "$tmp" || ! -e "$tmp" ]] || rm -rf -- "$tmp" || cleanup_code=1
  (( marker_owned )) && rm -f -- "$marker" || true
  (( lease_owned )) && rmdir -- "$lease" || cleanup_code=1
  final_code=$task_exit_code; (( final_code == 0 && cleanup_code != 0 )) && final_code=$cleanup_code
  (( exit_owned )) && printf '%s\n' "$final_code" >"$exit_file" || true
  exit "$final_code"
}
acquire() {
  # Do not install cleanup before this atomic operation: a loser cannot remove
  # another invocation's resources.
  mkdir "$lease" 2>/dev/null || return 1; lease_owned=1; trap cleanup EXIT
  reserve_file "$marker" || return 1; marker_owned=1; chmod 600 "$marker"; printf 'project=%s\n' "$project" >"$marker"
  reserve_file "$log" || return 1; log_owned=1
  reserve_file "$exit_file" || return 1; exit_owned=1
  note "project=$project"
}
validate_port() { local listeners; case "$1" in ''|*[!0-9]*) return 1;; esac; (( $1 >= 1 && $1 <= 65535 )) || return 1; listeners=$(ss -ltn "sport = :$1") || return 1; ! grep -q LISTEN <<<"$listeners"; }
curl_tls() { curl --silent --show-error --fail --connect-timeout 3 --max-time 10 --cacert "$ca_root" "$@"; }
wait_for_tls() { local i; for i in $(seq 1 45); do curl_tls -o "$tmp/health.json" "https://localhost:$https_port/healthz" && return 0; sleep 1; done; fail 'HTTPS health readiness deadline elapsed'; }
assert_cookie() { local header=$1; grep -qi '^Set-Cookie: clawrium_session=' "$header" && grep -qi '^Set-Cookie: clawrium_session=.*;.*[[:space:]]Secure[;[:space:]]' "$header" && grep -qi '^Set-Cookie: clawrium_session=.*;.*[[:space:]]HttpOnly[;[:space:]]' "$header" && grep -qi '^Set-Cookie: clawrium_session=.*;.*SameSite=Strict' "$header"; }
assert_no_host_bindings() {
  local service cid ports
  for service in server db; do cid=$(docker compose -p "$project" -f compose.yaml -f compose.https.internal.yaml ps -q "$service") || return 1; [[ -n "$cid" ]] || return 1; ports=$(docker inspect "$cid" --format '{{json .NetworkSettings.Ports}}') || return 1; jq -e '[to_entries[] | select(.value != null and (.value | length) > 0)] | length == 0' <<<"$ports" >/dev/null || return 1; done
  cid=$(docker compose -p "$project" -f compose.yaml -f compose.https.internal.yaml ps -q proxy) || return 1; ports=$(docker inspect "$cid" --format '{{json .NetworkSettings.Ports}}') || return 1; jq -e '[to_entries[] | select(.value != null) | .value[] | .HostIp == "127.0.0.1"] | all' <<<"$ports" >/dev/null
}
exercise_runtime() {
  ca_root="$tmp/caddy-root.pem"; local i
  for i in $(seq 1 45); do docker compose -p "$project" -f compose.yaml -f compose.https.internal.yaml exec -T proxy sh -c 'cat /data/caddy/pki/authorities/local/root.crt' >"$ca_root" 2>/dev/null && break; sleep 1; done
  test -s "$ca_root" || return 1; chmod 600 "$ca_root"; wait_for_tls
  openssl req -x509 -newkey rsa:2048 -nodes -keyout "$tmp/wrong.key" -out "$tmp/wrong-root.pem" -subj /CN=wrong-root -days 1 >/dev/null 2>&1
  curl --silent --show-error --fail --connect-timeout 3 --max-time 10 --cacert "$tmp/wrong-root.pem" "https://localhost:$https_port/healthz" >"$tmp/wrong-root.out" 2>&1 && return 1 || true; grep -Eqi 'certificate|SSL|TLS|CA' "$tmp/wrong-root.out"
  assert_no_host_bindings
  curl_tls -D "$tmp/signin.headers" -c "$tmp/cookies" -o "$tmp/signin.out" -H 'Content-Type: application/json' --data-binary "@$tmp/signin.json" "https://localhost:$https_port/api/auth/sign-in"; assert_cookie "$tmp/signin.headers"
  curl_tls -D "$tmp/logout.headers" -b "$tmp/cookies" -o "$tmp/logout.out" -X POST "https://localhost:$https_port/api/auth/logout"; assert_cookie "$tmp/logout.headers"
  [[ $(curl_tls -o "$tmp/revoked.out" -w '%{http_code}' -b "$tmp/cookies" "https://localhost:$https_port/api/auth/session") == 401 ]]
  [[ $(curl --silent --show-error --connect-timeout 3 --max-time 10 -o "$tmp/http.out" -w '%{http_code}' -H 'X-Forwarded-Proto: https' -H 'Content-Type: application/json' --data-binary "@$tmp/signin.json" "http://localhost:$http_port/api/auth/sign-in") =~ ^30[178]$ ]]
  go build -o "$tmp/clawctl" ./backend/client/cmd/clawctl
  if CLAWRIUM_CONFIG_DIR="$tmp/client-untrusted" "$tmp/clawctl" server set "https://localhost:$https_port" >/dev/null && printf '%s\n' "$(<"$tmp/password")" | CLAWRIUM_CONFIG_DIR="$tmp/client-untrusted" "$tmp/clawctl" sign-in --password-stdin >"$tmp/untrusted.out" 2>&1; then return 1; fi
  CLAWRIUM_CONFIG_DIR="$tmp/client" "$tmp/clawctl" server set "https://localhost:$https_port" --ca-file "$ca_root" >/dev/null; printf '%s\n' "$(<"$tmp/password")" | CLAWRIUM_CONFIG_DIR="$tmp/client" "$tmp/clawctl" sign-in --password-stdin >/dev/null; CLAWRIUM_CONFIG_DIR="$tmp/client" "$tmp/clawctl" status >"$tmp/client-status"; CLAWRIUM_CONFIG_DIR="$tmp/client" "$tmp/clawctl" sign-out >/dev/null
  if CLAWRIUM_CONFIG_DIR="$tmp/client" "$tmp/clawctl" status >"$tmp/client-revoked" 2>&1; then return 1; fi
}
main() {
  acquire || { echo 'HTTPS verifier ownership collision' >&2; return 1; }
  if inventory; then fail 'owned Docker resources already exist'; elif [[ $? -eq 2 ]]; then fail 'Docker inventory failed before mutation'; fi
  http_port=${CLAWRIUM_HTTPS_VERIFY_HTTP_PORT:-18480}; https_port=${CLAWRIUM_HTTPS_VERIFY_HTTPS_PORT:-18443}; validate_port "$http_port" && validate_port "$https_port" && [[ "$http_port" != "$https_port" ]] || { fail 'test ports must be distinct, free, and inventory-visible'; return 1; }
  tmp=$(mktemp -d "${TMPDIR:-/tmp}/$project.XXXXXX"); chmod 700 "$tmp"; password=$(od -An -N24 -tx1 /dev/urandom | tr -d ' \n'); printf '%s' "$password" >"$tmp/password"; chmod 600 "$tmp/password"; jq -nc --rawfile password "$tmp/password" '{username:"admin",password:$password}' >"$tmp/signin.json"; chmod 600 "$tmp/signin.json"
  export CLAWRIUM_ADDRESS=localhost CLAWRIUM_HTTP_PORT="127.0.0.1:$http_port" CLAWRIUM_HTTPS_PORT="127.0.0.1:$https_port" CLAWRIUM_ADMIN_PASSWORD="$password"
  compose_attempted=1; docker compose -p "$project" -f compose.yaml -f compose.https.internal.yaml up --build -d >>"$log" 2>&1
  # The control-flow fixture stops here after proving cleanup behavior. It is
  # intentionally opt-in and never used by the live acceptance command.
  [[ ${CLAWRIUM_HTTPS_VERIFY_TEST_STOP_AFTER_UP:-0} == 1 ]] && return 0
  exercise_runtime; note 'HTTPS acceptance passed'
}
main "$@"
