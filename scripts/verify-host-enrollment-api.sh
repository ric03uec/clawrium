#!/usr/bin/env bash
set -euo pipefail
stage=bootstrap
trap 'status=$?; printf "STAGE=%s result=failed\n" "$stage" >&2; exit "$status"' ERR
root=$(cd "$(dirname "$0")/.." && pwd)
: "${CLAWRIUM_HOSTOPS_URL:?}" "${CLAWRIUM_HOSTOPS_PROJECT:?}"
tmp=$(mktemp -d); trap 'rm -rf "$tmp"' EXIT
base=$CLAWRIUM_HOSTOPS_URL; cookie=$tmp/cookie
compose_files=(-f "$root/build/docker-compose.yml" -f "$root/build/docker-compose.test.yml" -f "$root/build/docker-compose.host-operations.yml")
if test -n "${CLAWRIUM_VERIFIER_IMAGE:-}"; then compose_files+=(-f "$root/build/docker-compose.verifier.yml"); fi
if test -n "${CLAWRIUM_HOSTOPS_COMPOSE_OVERRIDE:-}"; then
  test -f "$CLAWRIUM_HOSTOPS_COMPOSE_OVERRIDE"
  compose_files+=(-f "$CLAWRIUM_HOSTOPS_COMPOSE_OVERRIDE")
fi
compose=(docker compose -p "$CLAWRIUM_HOSTOPS_PROJECT" "${compose_files[@]}" --env-file /dev/null)
signin(){ curl -fsS -c "$cookie" -H 'Content-Type: application/json' --data '{"username":"admin","password":"isolated-operations-password"}' "$base/api/auth/sign-in" >/dev/null; }
api(){ curl -fsS -b "$cookie" "$@"; }
code(){ curl -s -o "$tmp/body" -w '%{http_code}' -b "$cookie" "$@"; }
reject_private_markers(){
  local stage=$1; shift
  local body
  for body in "$@"; do
    if grep -Eq -- '-----BEGIN [A-Z ]*PRIVATE KEY-----' "$body"; then
      echo "STAGE=$stage private-key marker reached a public response" >&2
      return 1
    fi
  done
}
# A host that failed validation stays saved and pending.
require_pending(){
  local stage=$1 name=$2 got
  got=$(api "$base/api/hosts/$name")
  jq -e '.host.actual_state=="pending" and (.host.enrollment_id|length)>0' <<<"$got" >/dev/null ||
    { echo "STAGE=$stage host is not pending: $(jq -c '.host|{actual_state,readiness,enrollment_id}' <<<"$got")" >&2; return 1; }
}
setup(){
  local name=$1 address=$2 service=$3
  api -H 'Content-Type: application/json' --data "{\"name\":\"$name\",\"address\":\"$address\",\"user\":\"clawrium\",\"labels\":{\"surface\":\"http\"}}" "$base/api/hosts/setup" >"$tmp/$name"
  reject_private_markers "setup-$name" "$tmp/$name"
  jq -e '.enrollment_id and .setup' "$tmp/$name" >/dev/null
  jq -r .setup "$tmp/$name" | "${compose[@]}" exec -T "$service" bash -s
}
id(){ jq -r .enrollment_id "$tmp/$1"; }
validate(){ api -X POST -H 'Content-Type: application/json' --data "{\"enrollment_id\":\"$(id "$1")\"}" "$base/api/hosts/$1/validate"; }
init(){ api -X POST -H 'Content-Type: application/json' --data "{\"enrollment_id\":\"$(id "$1")\"}" "$base/api/hosts/$1/initialize"; }
status_diagnostic(){
  local n=$1 body=$tmp/status-diagnostic-$n
  if curl -sS --max-time 5 -b "$cookie" "$base/api/hosts/$n" >"$body"; then
    jq -c '{id:.host.id,name:.host.name,actual_state:.host.actual_state,readiness:.host.readiness,reachable:.host.observation.reachable,reason:.host.observation.reason,last_checked_at:.host.last_checked_at}' "$body" >&2 || true
  else
    echo "HOST_STATUS name=$n unavailable" >&2
  fi
}
waitop(){
  local n=$1 o=$2 w=$3 g=''
  for _ in $(seq 1 40); do
    g=$(api "$base/api/hosts/$n/logs" | jq -r ".operations[]|select(.id==\"$o\")|.status")
    test "$g" = "$w" && return
    sleep 1
  done
  printf 'OPERATION_STATUS host=%s expected=%s actual=%s\n' "$n" "$w" "${g:-missing}" >&2
  status_diagnostic "$n"
  return 1
}
wait_ssh_ready(){
  local service=$1 attempt
  for attempt in $(seq 1 30); do
    if "${compose[@]}" exec -T server ssh -i /run/clawrium-test/id_ed25519 -o BatchMode=yes -o IdentitiesOnly=yes -o StrictHostKeyChecking=yes -o UserKnownHostsFile=/run/clawrium-test/known_hosts -p 2222 "clawtest@$service" true >/dev/null 2>&1; then
      printf 'SSH_READY service=%s attempt=%s\n' "$service" "$attempt" >&2
      return
    fi
    sleep 1
  done
  printf 'SSH_READY service=%s result=unavailable\n' "$service" >&2
  return 1
}
stage=authentication
signin
stage=unauthenticated-rejections
for p in /api/hosts/setup /api/hosts/a/validate /api/hosts/a/initialize /api/hosts/a/check; do test "$(curl -s -o /dev/null -w '%{http_code}' -X POST "$base$p")" = 401; done
stage=happy-setup
setup http-ready ssh-target:2222 ssh-target
# #1123 reassignment acceptance moves this generated credential to the second
# disposable machine after explicit identity confirmation.
jq -r .setup "$tmp/http-ready" | "${compose[@]}" exec -T ssh-target-2 bash -s
stage=happy-validation
validate http-ready >"$tmp/valid"
reject_private_markers validate "$tmp/valid"
jq -e '.host.actual_state=="verified" and .host.platform=="ubuntu/x86_64"' "$tmp/valid" >/dev/null
stage=happy-initialize
init http-ready >"$tmp/initial"
reject_private_markers initialize "$tmp/initial"
op=$(jq -r .operation.id "$tmp/initial")
waitop http-ready "$op" succeeded
api "$base/api/hosts/http-ready" >"$tmp/ready-host"
# Compare the public projection with OpenSSH's fingerprint of the enrolled key.
enrollment_id=$(jq -er .enrollment_id "$tmp/http-ready")
[[ $enrollment_id =~ ^enr-[0-9a-f]+$ ]]
fingerprint=$("${compose[@]}" exec -T server ssh-keygen -E sha256 -lf "/var/lib/clawrium/hosts/$enrollment_id.pub" | awk '{print $2}')
[[ $fingerprint == SHA256:* ]]
jq -e --arg fingerprint "$fingerprint" '.host.account == "clawrium" and .host.ssh_key_fingerprint == $fingerprint' "$tmp/ready-host" >/dev/null
reject_private_markers ready-host "$tmp/ready-host"
jq -e '.host.actual_state=="ready" and .host.labels.surface=="http"' "$tmp/ready-host" >/dev/null
"${compose[@]}" exec -T ssh-target sh -ceu '
  test "$(stat -c %a /home/clawrium/.config/clawrium)" = 700
  test "$(stat -c %a /home/clawrium/.config/clawrium/host-state.json)" = 600
  python3 -m json.tool /home/clawrium/.config/clawrium/host-state.json >/dev/null
  sha256sum /home/clawrium/.ssh/authorized_keys
  stat -c "%U:%G:%a:%Y" /home/clawrium/.ssh/authorized_keys /home/clawrium/.config/clawrium /home/clawrium/.config/clawrium/host-state.json
' >"$tmp/ready-before"
stage=status-success-and-passive-reads
api -X POST "$base/api/hosts/http-ready/check" >"$tmp/status-ready"
jq -e '.host.actual_state=="ready" and .host.readiness=="ready" and .host.observation.reachable and .host.observation.platform.os=="ubuntu" and .host.observation.platform.architecture=="x86_64" and .host.observation.cpu.logical_cores>=1 and .host.observation.memory.total_bytes>0 and .host.observation.disk.total_bytes>0 and .host.observation.disk.free_bytes>=0 and .host.observation.managed_state=="present" and .host.last_checked_at==.host.last_observed_at' "$tmp/status-ready" >/dev/null
test "$("${compose[@]}" exec -T ssh-target sh -c 'df -B1 --output=size / | sed -n "2p" | tr -d " "')" = "$(jq -r '.host.observation.disk.total_bytes|tostring' "$tmp/status-ready")"
checked=$(jq -r '.host.last_checked_at' "$tmp/status-ready")
api "$base/api/hosts" >"$tmp/status-list"; api "$base/api/hosts/http-ready" >"$tmp/status-describe"
jq -e --arg checked "$checked" '.hosts[]|select(.name=="http-ready")|.last_checked_at==$checked' "$tmp/status-list" >/dev/null
jq -e --arg checked "$checked" '.host.last_checked_at==$checked' "$tmp/status-describe" >/dev/null
stage=idempotent-retry
retry=$(api -X POST "$base/api/hosts/http-ready/operations" | jq -r .id)
waitop http-ready "$retry" succeeded
"${compose[@]}" exec -T ssh-target sh -ceu '
  sha256sum /home/clawrium/.ssh/authorized_keys
  stat -c "%U:%G:%a:%Y" /home/clawrium/.ssh/authorized_keys /home/clawrium/.config/clawrium /home/clawrium/.config/clawrium/host-state.json
' >"$tmp/ready-after"
cmp "$tmp/ready-before" "$tmp/ready-after"
stage=status-missing-managed-state
CLAWRIUM_HOSTOPS_PROJECT="$CLAWRIUM_HOSTOPS_PROJECT" "$root/scripts/host-enrollment-fixture.sh" remove-managed-state ssh-target
api -X POST "$base/api/hosts/http-ready/check" >"$tmp/status-missing"
jq -e '.host.actual_state=="not_ready" and .host.readiness=="not_ready" and .host.observation.managed_state=="missing" and (.host.observation.missing|index("clawrium host state"))' "$tmp/status-missing" >/dev/null
stage=status-unreachable-last-known
"${compose[@]}" stop ssh-target >/dev/null
unreachable_code=$(curl -sS -o "$tmp/status-unreachable" -w '%{http_code}' -b "$cookie" -X POST "$base/api/hosts/http-ready/check")
printf 'STATUS_CHECK host=http-ready expected=200 actual=%s\n' "$unreachable_code" >&2
if test "$unreachable_code" != 200; then
  jq -c '{error:.error,message:.message}' "$tmp/status-unreachable" >&2 || true
  status_diagnostic http-ready
  exit 1
fi
jq -c '{actual_state:.host.actual_state,readiness:.host.readiness,reachable:.host.observation.reachable,reason:.host.observation.reason,last_known_reachable:.host.last_known_observation.reachable,observation_age_seconds:.host.observation_age_seconds}' "$tmp/status-unreachable" >&2
jq -e '.host.actual_state=="unreachable" and .host.observation.reachable==false and .host.observation.reason=="host unreachable or status playbook failed" and .host.last_known_observation.reachable and .host.last_observed_at and .host.observation_age_seconds>=0' "$tmp/status-unreachable" >/dev/null
"${compose[@]}" start ssh-target >/dev/null
wait_ssh_ready ssh-target
stage=status-reinitialize-recovery
recovery=$(api -X POST "$base/api/hosts/http-ready/operations" | jq -r .id)
waitop http-ready "$recovery" succeeded
api "$base/api/hosts/http-ready" >"$tmp/status-recovered"
jq -e '.host.actual_state=="ready" and .host.readiness=="ready" and .host.observation.reachable and .host.observation.managed_state=="present" and .host.last_observed_at and .host.last_checked_at' "$tmp/status-recovered" >/dev/null
recovered_observed=$(jq -r '.host.last_observed_at' "$tmp/status-recovered")
recovered_checked=$(jq -r '.host.last_checked_at' "$tmp/status-recovered")
stage=duplicate-setup
test "$(code -X POST -H 'Content-Type: application/json' --data '{"name":"http-ready","address":"ssh-target-2:2222"}' "$base/api/hosts/setup")" = 409

# Exactly one of two concurrent completion requests may register a name.
stage=duplicate-completion-race-setup
setup http-race ssh-target-2:2222 ssh-target-2
validate http-race >/dev/null
test "$(code -X POST -H 'Content-Type: application/json' --data '{"enrollment_id":"invalid-enrollment"}' "$base/api/hosts/http-race/initialize")" = 404
curl -s -o "$tmp/race-a" -w '%{http_code}' -b "$cookie" -X POST -H 'Content-Type: application/json' --data "{\"enrollment_id\":\"$(id http-race)\"}" "$base/api/hosts/http-race/initialize" >"$tmp/race-a-code" & race_a=$!
curl -s -o "$tmp/race-b" -w '%{http_code}' -b "$cookie" -X POST -H 'Content-Type: application/json' --data "{\"enrollment_id\":\"$(id http-race)\"}" "$base/api/hosts/http-race/initialize" >"$tmp/race-b-code" & race_b=$!
stage=duplicate-completion-race
wait "$race_a" "$race_b"
race_codes="$(cat "$tmp/race-a-code"; printf '\n'; cat "$tmp/race-b-code")"
test "$(grep -cx '202' <<<"$race_codes")" = 1
test "$(grep -Ecx '409|404|422' <<<"$race_codes")" = 1
race_op=$(jq -r '.operation.id // empty' "$tmp/race-a" "$tmp/race-b" | head -1)
test -n "$race_op"; waitop http-race "$race_op" succeeded
api "$base/api/hosts/http-race" | jq -e '.host.name=="http-race" and (.host.operations | length)==1' >/dev/null

stage=unsupported-platform
setup http-unsupported ssh-unsupported:2222 ssh-unsupported
test "$(code -X POST -H 'Content-Type: application/json' --data "{\"enrollment_id\":\"$(id http-unsupported)\"}" "$base/api/hosts/http-unsupported/validate")" = 422
grep -Fq 'unsupported platform found' "$tmp/body"
grep -Fq 'supported platforms: ubuntu/x86_64' "$tmp/body"
require_pending unsupported http-unsupported

stage=missing-setup
api -H 'Content-Type: application/json' --data '{"name":"http-missing","address":"ssh-target-2:2222","user":"clawrium"}' "$base/api/hosts/setup" >"$tmp/http-missing"
test "$(code -X POST -H 'Content-Type: application/json' --data "{\"enrollment_id\":\"$(id http-missing)\"}" "$base/api/hosts/http-missing/validate")" = 422
grep -Fq 'setup script was not run' "$tmp/body"
require_pending missing http-missing

stage=unreachable-host
api -H 'Content-Type: application/json' --data '{"name":"http-unreachable","address":"ssh-target:2223","user":"clawrium"}' "$base/api/hosts/setup" >"$tmp/http-unreachable"
test "$(code -X POST -H 'Content-Type: application/json' --data "{\"enrollment_id\":\"$(id http-unreachable)\"}" "$base/api/hosts/http-unreachable/validate")" = 422
grep -Fq 'host unreachable' "$tmp/body"
require_pending unreachable http-unreachable

stage=durable-enrollment
setup http-durable ssh-target-2:2222 ssh-target-2
# Compose can return before the killed container has stopped, and `up` would
# then leave it as a running one.
server=$("${compose[@]}" ps -q server)
"${compose[@]}" kill server >/dev/null
docker wait "$server" >/dev/null
"${compose[@]}" up -d server >/dev/null
for _ in $(seq 1 20); do curl -fsS "$base/healthz" >/dev/null && break; sleep 1; done
signed=0
for _ in $(seq 1 20); do if signin; then signed=1; break; fi; sleep 1; done
test "$signed" = 1
validated=0
for _ in $(seq 1 20); do if validate http-durable >/dev/null; then validated=1; break; fi; sleep 1; done
test "$validated" = 1
stage=status-recovery-survives-kernel-restart
api "$base/api/hosts" | jq -e --arg fingerprint "$fingerprint" 'any(.hosts[]; .name=="http-ready" and .account=="clawrium" and .ssh_key_fingerprint==$fingerprint)' >/dev/null
api "$base/api/hosts/http-ready" >"$tmp/status-recovered-after-restart"
api "$base/api/hosts" >"$tmp/status-list-after-restart"
jq -e --arg observed "$recovered_observed" --arg checked "$recovered_checked" '.host.actual_state=="ready" and .host.readiness=="ready" and .host.observation.reachable and .host.last_observed_at==$observed and .host.last_checked_at==$checked' "$tmp/status-recovered-after-restart" >/dev/null
jq -e --arg observed "$recovered_observed" --arg checked "$recovered_checked" '.hosts[]|select(.name=="http-ready")|.actual_state=="ready" and .readiness=="ready" and .last_observed_at==$observed and .last_checked_at==$checked' "$tmp/status-list-after-restart" >/dev/null

stage=identity-change
setup http-identity ssh-identity:2222 ssh-identity
validate http-identity >/dev/null
init http-identity >"$tmp/identity"
io=$(jq -r .operation.id "$tmp/identity"); waitop http-identity "$io" succeeded
CLAWRIUM_HOSTOPS_PROJECT="$CLAWRIUM_HOSTOPS_PROJECT" CLAWRIUM_HOSTOPS_COMPOSE_OVERRIDE="${CLAWRIUM_HOSTOPS_COMPOSE_OVERRIDE:-}" "$root/scripts/host-enrollment-fixture.sh" set-machine-id ssh-identity fixture-machine-two
ir=$(api -X POST "$base/api/hosts/http-identity/operations" | jq -r .id); waitop http-identity "$ir" failed
api "$base/api/hosts/http-identity/logs" >"$tmp/identity-logs"
reject_private_markers identity-logs "$tmp/identity-logs"
jq -e '.operations[-1].entries|any(.text=="Verify the machine identity" and .result=="failed" and .detail=="the machine identity changed or could not be read")' "$tmp/identity-logs" >/dev/null ||
  { echo "STAGE=identity-change log: $(jq -c '.operations[-1]|{type,status,lines,entries}' "$tmp/identity-logs")" >&2; false; }

stage=preparation-failure-recovery
setup http-failing ssh-failing:2222 ssh-failing
validate http-failing >/dev/null
CLAWRIUM_HOSTOPS_PROJECT="$CLAWRIUM_HOSTOPS_PROJECT" CLAWRIUM_HOSTOPS_COMPOSE_OVERRIDE="${CLAWRIUM_HOSTOPS_COMPOSE_OVERRIDE:-}" "$root/scripts/host-enrollment-fixture.sh" block-prepare ssh-failing clawrium
init http-failing >"$tmp/failing"
fo=$(jq -r .operation.id "$tmp/failing"); waitop http-failing "$fo" failed
api "$base/api/hosts/http-failing" >"$tmp/failing-host"
reject_private_markers failing-host "$tmp/failing-host"
jq -e '.host.actual_state=="failed"' "$tmp/failing-host" >/dev/null
CLAWRIUM_HOSTOPS_PROJECT="$CLAWRIUM_HOSTOPS_PROJECT" CLAWRIUM_HOSTOPS_COMPOSE_OVERRIDE="${CLAWRIUM_HOSTOPS_COMPOSE_OVERRIDE:-}" "$root/scripts/host-enrollment-fixture.sh" clear-prepare-block ssh-failing clawrium
ro=$(api -X POST "$base/api/hosts/http-failing/operations" | jq -r .id); waitop http-failing "$ro" succeeded
echo 'host enrollment HTTP acceptance passed'
