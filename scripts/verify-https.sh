#!/usr/bin/env bash
# Disposable, loopback-only acceptance test for the HTTPS Compose overlays.
set -euo pipefail
root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd); cd "$root"
phase=bootstrap
run_id=${CLAWRIUM_HTTPS_VERIFY_RUN_ID:-$(od -An -N10 -tx1 /dev/urandom | tr -d ' \n')}
case "$run_id" in ''|*[!A-Za-z0-9-]*) echo 'invalid run id' >&2; exit 2;; esac
project="clawrium1100-$run_id"; base="${TMPDIR:-/tmp}/$project"
lease="$base.lease"; marker="$base.owner"; log="docs/evidence/1100-https-$run_id.log"; exit_file="docs/evidence/1100-https-$run_id.exit"
lease_owned=0; marker_owned=0; log_owned=0; exit_owned=0; tmp=''; compose_attempted=0
compose_base=( -f build/docker-compose.yml )
if [[ -n ${CLAWRIUM_VERIFIER_IMAGE:-} ]]; then
  compose_base+=( -f build/docker-compose.verifier.yml )
fi
compose_internal() { compose_files=( "${compose_base[@]}" -f build/docker-compose.https.internal.yml "$@" ); }
compose_supplied() { compose_files=( "${compose_base[@]}" -f build/docker-compose.https.supplied.yml "$@" ); }
compose_internal
exists() { [[ -e "$1" || -L "$1" ]]; }
reserve_file() { ! exists "$1" && (set -C; : >"$1"); }
note() { printf '%s\n' "$*" >>"$log"; }
fail() { note "FAIL: $*"; return 1; }
on_error() {
  local status=$? line=$1
  printf 'HTTPS_VERIFY_ERROR phase=%s line=%s status=%s\n' "$phase" "$line" "$status" >&2
  (( log_owned )) && note "ERROR phase=$phase line=$line status=$status"
}
trap 'on_error "$LINENO"' ERR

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
  if (( compose_attempted )); then
    # Show what led to a failure before the teardown output follows it.
    (( task_exit_code == 0 )) || tail -n 40 -- "$log" >&2 || true
    docker compose --env-file /dev/null -p "$project" "${compose_files[@]}" down -v --remove-orphans >>"$log" 2>&1 || cleanup_code=1
    local volumes; volumes=$(docker volume ls -q --filter "label=com.docker.compose.project=$project") || cleanup_code=1
    [[ -z ${volumes:-} ]] || docker volume rm $volumes >>"$log" 2>&1 || cleanup_code=1
    assert_absent || cleanup_code=1
  fi
  [[ -z "$tmp" || ! -e "$tmp" ]] || rm -rf -- "$tmp" || cleanup_code=1
  if (( marker_owned )) && ! rm -f -- "$marker"; then cleanup_code=1; fi
  if (( lease_owned )) && ! rmdir -- "$lease"; then cleanup_code=1; fi
  final_code=$task_exit_code; (( final_code == 0 && cleanup_code != 0 )) && final_code=$cleanup_code
  if (( exit_owned )) && ! printf '%s\n' "$final_code" >"$exit_file"; then final_code=1; fi
  printf 'HTTPS_VERIFY_CLEANUP phase=%s task_status=%s cleanup_status=%s final_status=%s\n' "$phase" "$task_exit_code" "$cleanup_code" "$final_code" >&2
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
curl_tls() { curl --noproxy '*' --silent --show-error --fail --connect-timeout 3 --max-time 10 --cacert "$ca_root" "$@"; }
curl_tls_status() { curl --noproxy '*' --silent --show-error --connect-timeout 3 --max-time 10 --cacert "$ca_root" "$@"; }
wait_for_tls() { local i; for i in $(seq 1 45); do curl_tls -o "$tmp/health.json" "https://$tls_host:$https_port/healthz" "${tls_resolve[@]}" && return 0; sleep 1; done; fail 'HTTPS health readiness deadline elapsed'; }
assert_cookie() { local header=$1; grep -qi '^Set-Cookie: clawrium_session=' "$header" && grep -qi '^Set-Cookie: clawrium_session=.*;.*[[:space:]]Secure[;[:space:]]' "$header" && grep -qi '^Set-Cookie: clawrium_session=.*;.*[[:space:]]HttpOnly[;[:space:]]' "$header" && grep -qi '^Set-Cookie: clawrium_session=.*;.*SameSite=Strict' "$header"; }
assert_no_host_bindings() {
  local service cid ports
  for service in server db; do cid=$(docker compose --env-file /dev/null -p "$project" "${compose_files[@]}" ps -q "$service") || return 1; [[ -n "$cid" ]] || return 1; ports=$(docker inspect "$cid" --format '{{json .NetworkSettings.Ports}}') || return 1; jq -e '[to_entries[] | select(.value != null and (.value | length) > 0)] | length == 0' <<<"$ports" >/dev/null || return 1; done
  cid=$(docker compose --env-file /dev/null -p "$project" "${compose_files[@]}" ps -q proxy) || return 1; ports=$(docker inspect "$cid" --format '{{json .NetworkSettings.Ports}}') || return 1; jq -e '(."80/tcp" | type == "array" and length > 0) and (."443/tcp" | type == "array" and length > 0) and all(to_entries[] | select(.value != null) | .value[]; .HostIp == "127.0.0.1")' <<<"$ports" >/dev/null
}
assert_verifier_server_image() {
  [[ -z ${CLAWRIUM_VERIFIER_IMAGE:-} ]] && return 0
  local expected actual cid
  expected=$(docker image inspect -f '{{.Id}}' "$CLAWRIUM_VERIFIER_IMAGE")
  cid=$(docker compose --env-file /dev/null -p "$project" "${compose_files[@]}" ps -q server)
  [[ -n $cid ]] || return 1
  actual=$(docker inspect -f '{{.Image}}' "$cid")
  [[ $actual == "$expected" ]] || { note "verifier server image mismatch expected=$expected actual=$actual"; return 1; }
  note 'immutable verifier server image confirmed'
}
# The log stays on the runner, so a failure also goes to the job output.
proxy_diagnostics() { note "proxy diagnostics: $1"; printf 'HTTPS_VERIFY_PROXY %s\n' "$1" >&2; docker compose --env-file /dev/null -p "$project" "${compose_files[@]}" logs --no-color --tail 40 proxy 2>&1 | tee -a "$log" >&2 || true; }
rendered_proxy_mounts() {
  local rendered="$tmp/rendered-compose.json"
  docker compose --env-file /dev/null -p "$project" "${compose_files[@]}" config --format json >"$rendered" || return 1
  jq -e --arg config "$1" --arg data "$2" --arg state "$3" '
    (.services.proxy.volumes | length == 3) and
    (any(.services.proxy.volumes[]; .type == "bind" and .source == $config and .target == "/etc/caddy/renewal.json" and .read_only == true)) and
    (any(.services.proxy.volumes[]; .type == "volume" and .source == $data and .target == "/data")) and
    (any(.services.proxy.volumes[]; .type == "volume" and .source == $state and .target == "/config")) and
    ([.services.proxy.ports[] | select(.target == 80 and .published != null and .host_ip == "127.0.0.1")] | length == 1) and
    ([.services.proxy.ports[] | select(.target == 443 and .published != null and .host_ip == "127.0.0.1")] | length == 1) and
    ([.services.proxy.ports[] | select(.published != null)] | length >= 2) and
    all(.services.proxy.ports[] | select(.published != null); .host_ip == "127.0.0.1")
  ' "$rendered" >/dev/null || return 1
  jq -c '.services.proxy | {entrypoint,ports,volumes}' "$rendered" >>"$log"
}
proxy_failed() {
  local state cid i
  for i in $(seq 1 15); do
    cid=$(docker compose --env-file /dev/null -p "$project" "${compose_files[@]}" ps -aq proxy 2>/dev/null) || return 1
    [[ -n $cid ]] || { sleep 1; continue; }
    state=$(docker inspect "$cid" --format '{{json .State}}' 2>/dev/null) || return 1
    if jq -e '(.Status == "exited" or .Status == "restarting") and (.ExitCode | tonumber != 0)' <<<"$state" >/dev/null; then
      printf '%s\n' "$state" >>"$log"; return 0
    fi
    sleep 1
  done
  return 1
}
proxy_not_running() {
  local cid state
  cid=$(docker compose --env-file /dev/null -p "$project" "${compose_files[@]}" ps -aq proxy 2>/dev/null) || return 1
  [[ -z $cid ]] && return 0
  state=$(docker inspect "$cid" --format '{{.State.Status}}' 2>/dev/null) || return 1
  [[ $state != running ]]
}
http_has_no_auth_fallback() {
  local out code
  set +e
  code=$(curl --noproxy '*' --silent --show-error --connect-timeout 2 --max-time 3 --resolve "$tls_host:$http_port:127.0.0.1" -D "$tmp/http-negative.headers" -o "$tmp/http-negative.body" -w '%{http_code}' -H 'Content-Type: application/json' --data-binary "@$tmp/signin.json" "http://$tls_host:$http_port/api/auth/sign-in")
  out=$?
  set -e
  # Without a proxy the connection is refused (7). While a proxy with a bad key
  # is being restarted, Docker can accept on its published port before anything
  # listens behind it, then close (52) or reset (56) with no response. Other
  # curl failures are environmental and must not prove fail-closed.
  case "$out:$code" in
    7:000|52:000|56:000) return 0;;
    0:30[178]) ! grep -qi '^Set-Cookie: clawrium_session=' "$tmp/http-negative.headers" && return 0;;
  esac
  printf 'HTTPS_VERIFY_HTTP_FALLBACK curl_status=%s http_code=%s\n' "$out" "$code" >&2
  return 1
}
exercise_runtime() {
  tls_host=localhost; tls_resolve=(); ca_root="$tmp/caddy-root.pem"; local i
  for i in $(seq 1 45); do docker compose --env-file /dev/null -p "$project" "${compose_files[@]}" exec -T proxy sh -c 'cat /data/caddy/pki/authorities/local/root.crt' >"$ca_root" 2>/dev/null && break; sleep 1; done
  test -s "$ca_root" || return 1; chmod 600 "$ca_root"; wait_for_tls
  openssl req -x509 -newkey rsa:2048 -nodes -keyout "$tmp/wrong.key" -out "$tmp/wrong-root.pem" -subj /CN=wrong-root -days 1 >/dev/null 2>&1
  set +e
  curl --noproxy '*' --silent --show-error --fail --connect-timeout 3 --max-time 10 --cacert "$tmp/wrong-root.pem" "https://localhost:$https_port/healthz" >"$tmp/wrong-root.out" 2>&1
  local wrong_root_code=$?
  set -e
  [[ $wrong_root_code == 60 ]] || return 1
  read_leaf "$tmp/persist-before.pem"; certificate_identity "$tmp/persist-before.pem" >"$tmp/persist-before.txt"
  docker compose --env-file /dev/null -p "$project" "${compose_files[@]}" restart proxy >>"$log" 2>&1; wait_for_tls; read_leaf "$tmp/persist-after.pem"; cmp -s "$tmp/persist-before.pem" "$tmp/persist-after.pem"; certificate_identity "$tmp/persist-after.pem" >"$tmp/persist-after.txt"
  note 'normal certificate persistence before restart'; cat "$tmp/persist-before.txt" >>"$log"; note 'normal certificate persistence after restart'; cat "$tmp/persist-after.txt" >>"$log"
  assert_no_host_bindings
  curl_tls -D "$tmp/signin.headers" -c "$tmp/cookies" -o "$tmp/signin.out" -H 'Content-Type: application/json' --data-binary "@$tmp/signin.json" "https://localhost:$https_port/api/auth/sign-in"; assert_cookie "$tmp/signin.headers"
  curl_tls -D "$tmp/logout.headers" -b "$tmp/cookies" -o "$tmp/logout.out" -X POST "https://localhost:$https_port/api/auth/logout"; assert_cookie "$tmp/logout.headers"
  local revoked_status
  revoked_status=$(curl_tls_status -o "$tmp/revoked.out" -w '%{http_code}' -b "$tmp/cookies" "https://localhost:$https_port/api/auth/session")
  [[ $revoked_status == 401 ]]
  [[ $(curl --noproxy '*' --silent --show-error --connect-timeout 3 --max-time 10 -o "$tmp/http.out" -w '%{http_code}' -H 'X-Forwarded-Proto: https' -H 'Content-Type: application/json' --data-binary "@$tmp/signin.json" "http://localhost:$http_port/api/auth/sign-in") =~ ^30[178]$ ]]
  go build -o "$tmp/clawctl" ./backend/client/cmd/clawctl
  if CLAWRIUM_CONFIG_DIR="$tmp/client-untrusted" "$tmp/clawctl" server set "https://localhost:$https_port" >/dev/null && printf '%s\n' "$(<"$tmp/password")" | CLAWRIUM_CONFIG_DIR="$tmp/client-untrusted" "$tmp/clawctl" sign-in --password-stdin >"$tmp/untrusted.out" 2>&1; then return 1; fi
  CLAWRIUM_CONFIG_DIR="$tmp/client" "$tmp/clawctl" server set "https://localhost:$https_port" --ca-file "$ca_root" >/dev/null; printf '%s\n' "$(<"$tmp/password")" | CLAWRIUM_CONFIG_DIR="$tmp/client" "$tmp/clawctl" sign-in --password-stdin >/dev/null; CLAWRIUM_CONFIG_DIR="$tmp/client" "$tmp/clawctl" status >"$tmp/client-status"; CLAWRIUM_CONFIG_DIR="$tmp/client" "$tmp/clawctl" sign-out >/dev/null
  if CLAWRIUM_CONFIG_DIR="$tmp/client" "$tmp/clawctl" status >"$tmp/client-revoked" 2>&1; then return 1; fi
}
certificate_identity() { openssl x509 -in "$1" -noout -serial -fingerprint -sha256 -enddate; }
certificate_expiry_epoch() { openssl x509 -in "$1" -noout -enddate | cut -d= -f2 | xargs -I{} date -u -d '{}' +%s; }
read_leaf() { timeout 10 openssl s_client -connect "127.0.0.1:$https_port" -servername "$tls_host" -verify_hostname "$tls_host" -CAfile "$ca_root" -verify_return_error </dev/null 2>"$tmp/openssl.err" | openssl x509 >"$1"; }
wait_for_leaf_change() {
  local before=$1 leaf="$tmp/renewed.pem" i
  for i in $(seq 1 50); do
    curl_tls -o "$tmp/renewal-health.json" "https://$tls_host:$https_port/healthz" "${tls_resolve[@]}" && read_leaf "$leaf" && ! cmp -s "$before" "$leaf" && { certificate_identity "$leaf" >"$tmp/renewal-after.txt"; return 0; }
    sleep 1
  done
  return 1
}
exercise_renewal() {
  local renewal="$tmp/renewal.json" override="$tmp/renewal.yaml" before="$tmp/before-restart.pem" after_restart="$tmp/after-restart.pem"
  cat >"$renewal" <<'EOF'
{"admin":{"disabled":true},"apps":{"tls":{"automation":{"policies":[{"subjects":["localhost"],"issuers":[{"module":"internal","lifetime":"30s"}],"renewal_window_ratio":0.5}],"renew_interval":"2s"}},"http":{"servers":{"https":{"listen":[":443"],"routes":[{"match":[{"host":["localhost"]}],"handle":[{"handler":"reverse_proxy","upstreams":[{"dial":"server:8080"}]}]}]}}}}}
EOF
  cat >"$override" <<EOF
services:
  proxy:
    entrypoint: ["caddy", "run", "--config", "/etc/caddy/renewal.json"]
    volumes: !override
      - $renewal:/etc/caddy/renewal.json:ro
      - clawrium-caddy-renewal-data:/data
      - clawrium-caddy-renewal-config:/config
volumes:
  clawrium-caddy-renewal-data:
  clawrium-caddy-renewal-config:
EOF
  docker compose --env-file /dev/null -p "$project" "${compose_files[@]}" down --remove-orphans >>"$log" 2>&1
  compose_internal -f "$override"
  rendered_proxy_mounts "$renewal" clawrium-caddy-renewal-data clawrium-caddy-renewal-config || { proxy_diagnostics 'renewal rendered mount assertion failed'; return 1; }
  docker compose --env-file /dev/null -p "$project" "${compose_files[@]}" up -d >>"$log" 2>&1
  assert_verifier_server_image
  tls_host=localhost; tls_resolve=(); ca_root="$tmp/caddy-root.pem"; local i
  for i in $(seq 1 45); do docker compose --env-file /dev/null -p "$project" "${compose_files[@]}" exec -T proxy sh -c 'cat /data/caddy/pki/authorities/local/root.crt' >"$ca_root" 2>/dev/null && break; sleep 1; done
  test -s "$ca_root" || { proxy_diagnostics 'renewal root was not written'; return 1; }
  wait_for_tls || { proxy_diagnostics 'renewal HTTPS readiness failed'; return 1; }
  read_leaf "$before" || { proxy_diagnostics 'renewal leaf read failed'; return 1; }
  certificate_identity "$before" >"$tmp/renewal-before.txt"; note 'short-lived certificate before automatic renewal'; cat "$tmp/renewal-before.txt" >>"$log"
  wait_for_leaf_change "$before" || { proxy_diagnostics 'automatic renewal deadline elapsed'; return 1; }
  local before_expiry after_expiry; before_expiry=$(certificate_expiry_epoch "$before"); after_expiry=$(certificate_expiry_epoch "$tmp/renewed.pem")
  (( after_expiry > before_expiry )) || return 1
  note 'short-lived certificate after automatic renewal'; cat "$tmp/renewal-after.txt" >>"$log"
}
exercise_supplied() {
  local supplied_ca="$tmp/supplied-ca.pem" supplied_key="$tmp/supplied-ca.key" cert="$tmp/supplied-cert.pem" key="$tmp/supplied-key.pem" bad_key="$tmp/supplied-bad.key"
  openssl req -x509 -newkey rsa:2048 -nodes -keyout "$supplied_key" -out "$supplied_ca" -subj /CN=clawrium-supplied-ca -days 2 >/dev/null 2>&1
  openssl req -newkey rsa:2048 -nodes -keyout "$key" -out "$tmp/supplied.csr" -subj /CN=localhost >/dev/null 2>&1
  printf 'subjectAltName=DNS:localhost\n' >"$tmp/ext.cnf"; openssl x509 -req -in "$tmp/supplied.csr" -CA "$supplied_ca" -CAkey "$supplied_key" -CAcreateserial -out "$cert" -days 1 -extfile "$tmp/ext.cnf" >/dev/null 2>&1
  openssl genrsa -out "$bad_key" 2048 >/dev/null 2>&1; chmod 600 "$supplied_key" "$key" "$bad_key"
  docker compose --env-file /dev/null -p "$project" "${compose_files[@]}" down --remove-orphans >>"$log" 2>&1
  compose_supplied
  tls_host=clawrium.test; tls_resolve=( --resolve "$tls_host:$https_port:127.0.0.1" )
  printf 'subjectAltName=DNS:%s\n' "$tls_host" >"$tmp/ext.cnf"; openssl x509 -req -in "$tmp/supplied.csr" -CA "$supplied_ca" -CAkey "$supplied_key" -CAcreateserial -out "$cert" -days 1 -extfile "$tmp/ext.cnf" >/dev/null 2>&1
  export CLAWRIUM_DOMAIN="$tls_host" CLAWRIUM_TLS_CERT_FILE="$cert" CLAWRIUM_TLS_KEY_FILE="$key"
  docker compose --env-file /dev/null -p "$project" "${compose_files[@]}" up -d >>"$log" 2>&1
  assert_verifier_server_image
  ca_root="$supplied_ca"; wait_for_tls
  curl_tls "${tls_resolve[@]}" -D "$tmp/supplied.headers" -o "$tmp/supplied.out" -H 'Content-Type: application/json' --data-binary "@$tmp/signin.json" "https://$tls_host:$https_port/api/auth/sign-in"; assert_cookie "$tmp/supplied.headers"
  docker compose --env-file /dev/null -p "$project" "${compose_files[@]}" down --remove-orphans >>"$log" 2>&1
  export CLAWRIUM_TLS_CERT_FILE="$tmp/missing.pem"
  local missing_up_code=0
  docker compose --env-file /dev/null -p "$project" "${compose_files[@]}" up -d >>"$tmp/missing-up.log" 2>&1 || missing_up_code=$?
  cat "$tmp/missing-up.log" >>"$log"
  (( missing_up_code != 0 )) && grep -Eqi 'bind source path does not exist|invalid mount config' "$tmp/missing-up.log" && proxy_not_running && http_has_no_auth_fallback || { proxy_diagnostics 'missing PEM did not fail closed'; return 1; }
  docker compose --env-file /dev/null -p "$project" "${compose_files[@]}" down --remove-orphans >>"$log" 2>&1
  phase=supplied-mismatched
  export CLAWRIUM_TLS_CERT_FILE="$cert" CLAWRIUM_TLS_KEY_FILE="$bad_key"
  docker compose --env-file /dev/null -p "$project" "${compose_files[@]}" up -d >>"$log" 2>&1 || true
  proxy_failed || { proxy_diagnostics 'mismatched PEM proxy did not exit'; return 1; }
  docker compose --env-file /dev/null -p "$project" "${compose_files[@]}" logs --no-color proxy >"$tmp/mismatch-proxy.log" 2>&1 || true
  grep -Eqi 'private key.*does not match|certificate.*private key|key.*does not match' "$tmp/mismatch-proxy.log" && http_has_no_auth_fallback || { proxy_diagnostics 'mismatched PEM did not fail closed'; return 1; }
  # The negative proxy deliberately restarts on a bad key. Quiesce that owned
  # container only after asserting fail-closed behavior, before exit cleanup.
  phase=supplied-quiesce
  docker compose --env-file /dev/null -p "$project" "${compose_files[@]}" stop proxy >>"$log" 2>&1 || { proxy_diagnostics 'mismatched proxy could not be quiesced'; return 1; }
  proxy_not_running || { proxy_diagnostics 'mismatched proxy remained running after quiesce'; return 1; }
}
main() {
  phase=acquire
  acquire || { echo 'HTTPS verifier ownership collision' >&2; return 1; }
  phase=preflight
  if inventory; then fail 'owned Docker resources already exist'; elif [[ $? -eq 2 ]]; then fail 'Docker inventory failed before mutation'; fi
  http_port=${CLAWRIUM_HTTPS_VERIFY_HTTP_PORT:-18480}; https_port=${CLAWRIUM_HTTPS_VERIFY_HTTPS_PORT:-18443}; validate_port "$http_port" && validate_port "$https_port" && [[ "$http_port" != "$https_port" ]] || { fail 'test ports must be distinct, free, and inventory-visible'; return 1; }
  tmp=$(mktemp -d "${TMPDIR:-/tmp}/$project.XXXXXX"); chmod 700 "$tmp"; password=$(od -An -N24 -tx1 /dev/urandom | tr -d ' \n'); printf '%s' "$password" >"$tmp/password"; chmod 600 "$tmp/password"; jq -nc --rawfile password "$tmp/password" '{username:"admin",password:$password}' >"$tmp/signin.json"; chmod 600 "$tmp/signin.json"
  export CLAWRIUM_ADDRESS=localhost CLAWRIUM_HTTP_PORT="127.0.0.1:$http_port" CLAWRIUM_HTTPS_PORT="127.0.0.1:$https_port" CLAWRIUM_ADMIN_PASSWORD="$password"
  phase=internal-startup; compose_attempted=1; docker compose --env-file /dev/null -p "$project" "${compose_files[@]}" up --build -d >>"$log" 2>&1
  assert_verifier_server_image
  phase=internal-runtime; exercise_runtime
  phase=renewal; exercise_renewal
  phase=supplied; exercise_supplied
  phase=complete; note 'HTTPS acceptance passed'
}
if [[ ${BASH_SOURCE[0]} == "$0" ]]; then
  main "$@"
fi
