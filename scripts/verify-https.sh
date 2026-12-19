#!/usr/bin/env bash
# Requires exclusive ownership before it can create, start, or remove anything.
set -euo pipefail
run_id=${CLAWRIUM_HTTPS_VERIFY_RUN_ID:-$(od -An -N10 -tx1 /dev/urandom | tr -d ' \n')}
case "$run_id" in ''|*[!A-Za-z0-9-]*) exit 2;; esac
project="clawrium1100-$run_id"; base="${TMPDIR:-/tmp}/$project"; lease="$base.lease"; marker="$base.owner"
log="docs/evidence/1100-https-$run_id.log"; exit_file="docs/evidence/1100-https-$run_id.exit"
lease_owned=0; marker_owned=0; log_owned=0; exit_owned=0; tmp=; compose_started=0

reserve() { test ! -e "$1" && (set -C; : >"$1"); }
inventory() { local out; out=$(docker ps -aq --filter "label=com.docker.compose.project=$project") || return 2; test -z "$out" || return 0; out=$(docker volume ls -q --filter "label=com.docker.compose.project=$project") || return 2; test -z "$out" || return 0; out=$(docker network ls -q --filter "label=com.docker.compose.project=$project") || return 2; test -z "$out" || return 0; return 1; }
assert_absent() { inventory; case $? in 1) return 0;; 0) echo 'owned resources remain' >&2;; *) echo 'docker inventory failed' >&2;; esac; return 1; }
cleanup() {
  local task_exit_code=$? cleanup_code=0
  if ((compose_started)); then docker compose -p "$project" -f compose.yaml -f compose.https.internal.yaml down -v --remove-orphans >>"$log" 2>&1 || cleanup_code=1; fi
  ((compose_started)) && assert_absent || { test "$compose_started" = 0 || cleanup_code=1; }
  test -z "$tmp" || rm -rf "$tmp" || cleanup_code=1
  ((marker_owned)) && rm -f "$marker" || true
  ((lease_owned)) && rmdir "$lease" || cleanup_code=1
  if ((exit_owned)); then printf '%s\n' "$([ "$task_exit_code" -ne 0 ] && echo "$task_exit_code" || echo "$cleanup_code")" >"$exit_file"; fi
  ((task_exit_code)) && exit "$task_exit_code"; exit "$cleanup_code"
}

test ! -e "$lease" && test ! -e "$marker" && reserve "$log" && log_owned=1 && reserve "$exit_file" && exit_owned=1 || exit 1
if ! mkdir "$lease"; then exit 1; fi; lease_owned=1
printf 'project=%s\n' "$project" >"$marker"; chmod 600 "$marker"; marker_owned=1
trap cleanup EXIT
if inventory; then exit 1; elif test $? -eq 2; then exit 1; fi
tmp=$(mktemp -d "${TMPDIR:-/tmp}/$project.XXXXXX"); chmod 700 "$tmp"
http_port=${CLAWRIUM_HTTPS_VERIFY_HTTP_PORT:-18480}; https_port=${CLAWRIUM_HTTPS_VERIFY_HTTPS_PORT:-18443}
for port in "$http_port" "$https_port"; do case "$port" in ''|*[!0-9]*) exit 2;; esac; test "$port" -ge 1 && test "$port" -le 65535 || exit 2; ss -ltn "sport = :$port" >/dev/null || exit 1; if ss -ltn "sport = :$port" | grep -q LISTEN; then exit 1; fi; done
test "$http_port" != "$https_port" || exit 2
password=$(od -An -N24 -tx1 /dev/urandom | tr -d ' \n'); printf '%s' "$password" >"$tmp/password"; chmod 600 "$tmp/password"
jq -nc --rawfile password "$tmp/password" '{username:"admin",password:$password}' >"$tmp/signin.json"; chmod 600 "$tmp/signin.json"
export CLAWRIUM_ADDRESS=localhost CLAWRIUM_HTTP_PORT="127.0.0.1:$http_port" CLAWRIUM_HTTPS_PORT="127.0.0.1:$https_port" CLAWRIUM_ADMIN_PASSWORD="$password"
docker compose -p "$project" -f compose.yaml -f compose.https.internal.yaml up --build -d >>"$log" 2>&1; compose_started=1
echo 'owned verifier started; runtime assertions follow' >>"$log"
