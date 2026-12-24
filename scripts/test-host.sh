#!/usr/bin/env bash
# The one shared way for a test to act on the test host: take it (one test at a
# time), get a clean Ubuntu machine with the normal enrollment, hold an install
# or sync at a chosen step, interrupt it, and hand the machine back clean.
# Runs only against the caller's owned Compose project. See docs/testing.md.
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
: "${CLAWRIUM_HOSTOPS_URL:?}" "${CLAWRIUM_HOSTOPS_PROJECT:?}"
base=$CLAWRIUM_HOSTOPS_URL
password=${CLAWRIUM_HOSTOPS_PASSWORD:-isolated-operations-password}
host=test-host
state=${TMPDIR:-/tmp}/clawrium-test-host-$CLAWRIUM_HOSTOPS_PROJECT
lock=$state.lock

compose_files=(-f "$root/build/docker-compose.yml" -f "$root/build/docker-compose.test.yml" -f "$root/build/docker-compose.host-operations.yml")
if test -n "${CLAWRIUM_VERIFIER_IMAGE:-}"; then compose_files+=(-f "$root/build/docker-compose.verifier.yml"); fi
if test -n "${CLAWRIUM_HOSTOPS_COMPOSE_OVERRIDE:-}"; then compose_files+=(-f "$CLAWRIUM_HOSTOPS_COMPOSE_OVERRIDE"); fi
dc() { docker compose -p "$CLAWRIUM_HOSTOPS_PROJECT" "${compose_files[@]}" --env-file /dev/null --profile test-host "$@"; }
on_host() { dc exec -T "$host" "$@"; }

cookie=$state.cookie
sign_in() {
  (umask 077; jq -nc --arg p "$password" '{username:"admin",password:$p}' |
    curl -fsS -c "$cookie" -H 'Content-Type: application/json' --data @- "$base/api/auth/sign-in" >/dev/null)
}
api() { curl --max-time 90 -fsS -b "$cookie" "$@"; }
json() { api -H 'Content-Type: application/json' "$@"; }
model_url() { printf 'http://%s\n' "$(dc port model-service 9000)"; }
model_post() { curl -fsS -H 'Content-Type: application/json' --data "${2:-{\}}" "$(model_url)/$1" >/dev/null; }

# Accounts, privileges and helpers that Clawrium creates on a machine.
leftovers() {
  on_host sh -c 'getent passwd | cut -d: -f1 | grep "^claw" || true
    ls -d /home/claw* /etc/sudoers.d/clawrium* /usr/local/libexec/clawrium* 2>/dev/null || true'
}

enroll() {
  local setup enrollment operation body
  sign_in
  setup=$(json --data "$(jq -nc --arg h "$host" '{name:$h,address:($h+":2222"),user:"clawrium"}')" "$base/api/hosts/setup")
  jq -er .setup <<<"$setup" | on_host bash -s >/dev/null
  enrollment=$(jq -er .enrollment_id <<<"$setup")
  body=$(jq -nc --arg id "$enrollment" '{enrollment_id:$id}')
  json --data "$body" "$base/api/hosts/$host/validate" >/dev/null
  operation=$(json --data "$body" "$base/api/hosts/$host/initialize" | jq -er .operation.id)
  api "$base/api/hosts/$host/logs/$operation/follow" >/dev/null
  api "$base/api/hosts/$host" | jq -e '.host.readiness=="ready"' >/dev/null
}

# The agent packages the stand-in serves. These are the real published packages:
# each agent's default version and one other to change to. Each machine
# downloads them once; parallel fixtures wait for the first.
package() { # FILE URL
  local file=${CLAWRIUM_TEST_PACKAGES:?}/$1
  (
    # The stand-in reads these from its container, whatever the caller's umask.
    umask 022
    flock 9
    test -s "$file" || {
      curl -fsSL --retry 3 --continue-at - -o "$file.partial" "$2"
      mv "$file.partial" "$file"
    }
  ) 9>"$file.lock"
}
packages() {
  local version
  for version in 0.180.0 0.179.0; do
    package "codex-$version-linux-x64.tgz" "https://registry.npmjs.org/@openai/codex/-/codex-$version-linux-x64.tgz"
  done
  for version in 2.1.352 2.1.351; do
    package "claude-$version-linux-x64" "https://downloads.claude.ai/claude-code-releases/$version/linux-x64/claude"
  done
  for version in 1.11.0 1.10.0; do
    package "pi-$version-linux-x64.tar.gz" "https://github.com/earendil-works/pi/releases/download/v$version/pi-linux-x64.tar.gz"
  done
}

# A made-up ChatGPT sign-in file Codex accepts. Its access token, which is what
# reaches the model service, is printed by `token`.
signin() {
  python3 - "${1:?marker is required}" <<'PY'
import base64, json, sys, time
marker = sys.argv[1]
part = lambda value: base64.urlsafe_b64encode(json.dumps(value).encode()).rstrip(b"=").decode()
claims = {"chatgpt_plan_type": "plus", "chatgpt_account_id": "acct-fixture", "chatgpt_user_id": "user-fixture"}
expiry = int(time.time()) + 864000
token = lambda extra: ".".join([part({"alg": "none"}), part({"exp": expiry, "https://api.openai.com/auth": claims, **extra}), "c2ln"])
print(json.dumps({"auth_mode": "chatgpt", "OPENAI_API_KEY": None, "tokens": {
    "id_token": token({"email": "fixture@example.invalid"}), "access_token": token({"fixture": marker}),
    "refresh_token": "fixture-refresh-" + marker, "account_id": "acct-fixture"},
    "last_refresh": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())}))
PY
}

acquire() {
  local waited=0
  until mkdir "$lock" 2>/dev/null; do
    test "$waited" -lt 600 || { echo "test host is still in use ($lock)" >&2; return 1; }
    sleep 1; waited=$((waited + 1))
  done
  if ! { packages && fresh_host; }; then release || true; return 1; fi
}
fresh_host() {
  dc rm -sf "$host" >/dev/null 2>&1
  dc up -d --no-deps --wait "$host" >/dev/null
  # The entrypoint removes the image's account before it starts sshd, so both
  # are done once sshd answers, a moment after the container is running.
  for _ in $(seq 1 100); do
    dc exec -T server ssh-keyscan -p 2222 "$host" 2>/dev/null | grep -q . && break
    sleep 0.1
  done
  local found
  found=$(leftovers)
  test -z "$found" || { printf 'test host did not start clean: %s\n' "$found" >&2; return 1; }
  enroll
}

wait_operation() {
  local sandbox=$1 operation=$2 status=
  for _ in $(seq 1 300); do
    status=$(api "$base/api/sandboxes/$sandbox/logs?host=$host" | jq -r --arg id "$operation" '.operations[]|select(.id==$id)|.status')
    test "$status" = running || break
    sleep 0.2
  done
  test "$status" = succeeded
}

# Uninstall what the test left through the product, confirm the machine holds
# no sandbox, then forget the host and destroy the machine.
release() {
  local failed=0 record sandbox operation
  unhold >/dev/null 2>&1 || true
  model_post reset 2>/dev/null || true
  dc up -d --no-deps --wait server >/dev/null 2>&1 || true
  if sign_in && record=$(api "$base/api/hosts/$host" 2>/dev/null); then
    for sandbox in $(jq -r '.host.sandboxes[]?.identifier' <<<"$record"); do
      if operation=$(json --data "{\"host\":\"$host\"}" "$base/api/sandboxes/$sandbox/uninstall" | jq -er .operation.id) &&
        wait_operation "$sandbox" "$operation"; then :; else
        echo "test host: sandbox $sandbox could not be uninstalled" >&2; failed=1
      fi
    done
    if test "$failed" = 0 && on_host sh -c 'getent passwd | grep -q "^claw-"'; then
      echo 'test host: a sandbox account survived uninstall' >&2; failed=1
    fi
    # A sandbox that would not uninstall must not keep the next test from
    # enrolling: confirm whatever is left and retire the record with it.
    json -X DELETE --data "$(api "$base/api/hosts/$host" | jq -c '{sandboxes:[.host.sandboxes[]?.identifier]}')" \
      "$base/api/hosts/$host?force=true" >/dev/null 2>&1 ||
      { echo 'test host: the host record could not be removed' >&2; failed=1; }
  fi
  dc rm -sf "$host" >/dev/null 2>&1 || failed=1
  rm -f "$cookie"
  rmdir "$lock" 2>/dev/null || true
  return "$failed"
}

# Accounts, the files under /home and the sudoers entries, to compare two
# moments. The block totals `ls` prints are left out: they grow when the kernel
# writes a new large file back to disk, with nothing on the machine changed.
listing() {
  on_host sh -c 'getent passwd; ls -AlR /home; ls /etc/sudoers.d' | sed '/^total [0-9]*$/d'
}

# hold [--before] TARGET [PATTERN]: pause the next runs of a host command whose
# arguments match PATTERN, after it has done its work unless --before. TARGET is
# an absolute path, or a command name that SSH sessions find on PATH.
hold() {
  local when=after
  if test "${1:-}" = --before; then when=before; shift; fi
  on_host sh -s -- "$when" "${1:?target is required}" "${2:-*}" <<'HOLD'
set -eu
when=$1 target=$2 pattern=$3 dir=/tmp/clawrium-step
rm -rf "$dir"
install -d -m 1777 "$dir"
case "$target" in
  */*) wrapper=$target real=$target.clawrium-real; test ! -e "$real"; mv "$wrapper" "$real"; printf 'mv %s %s\n' "$real" "$wrapper" ;;
  *) wrapper=/usr/local/bin/$target real=$(command -v "$target"); test ! -e "$wrapper"; printf 'rm -f %s\n' "$wrapper" ;;
esac >"$dir/restore"
cat >"$dir/wrapper" <<WRAPPER
#!/bin/sh
pause() {
  : >$dir/reached
  n=0
  while test ! -e $dir/release; do
    n=\$((n + 1)); test \$n -lt 1200 || exit 75
    sleep 0.1
  done
}
held=
case "\$*" in $pattern) held=1 ;; esac
test -z "\$held" || test $when != before || pause
$real "\$@"
status=\$?
test -z "\$held" || test $when != after || pause
exit \$status
WRAPPER
chmod 755 "$dir/wrapper"
/bin/cp "$dir/wrapper" "$wrapper"
HOLD
}
reached() {
  for _ in $(seq 1 150); do
    on_host test -e /tmp/clawrium-step/reached && return
    sleep 0.1
  done
  echo 'the held step was not reached' >&2
  return 1
}
unhold() {
  on_host sh -c 'test ! -f /tmp/clawrium-step/restore || { : >/tmp/clawrium-step/release; sh /tmp/clawrium-step/restore; rm -f /tmp/clawrium-step/restore; }'
}

# The model request is a step too; the stand-in holds it instead of the host.
model_reached() {
  for _ in $(seq 1 150); do
    test "$(curl -fsS "$(model_url)/requests" | jq .waiting)" -gt 0 && return
    sleep 0.1
  done
  echo 'no model request is held' >&2
  return 1
}

# What a failed restart step left behind: compose's own output, the server
# container's state and its last log lines. The fixture's sign-in password and
# any password in an address are blanked.
restart_diagnosis() {
  local container report
  report=$(
    printf '%s\n' "$1"
    echo '-- server container'
    container=$(dc ps -aq server 2>&1) || true
    docker inspect -f 'status={{.State.Status}} exit={{.State.ExitCode}} oom={{.State.OOMKilled}} health={{if .State.Health}}{{.State.Health.Status}}{{end}} error={{.State.Error}}' "$container" 2>&1 || true
    echo '-- last server log lines'
    dc logs --no-color --tail 40 server 2>&1 || true
  )
  printf '%s\n' "${report//"$password"/[redacted]}" | sed -E 's#(://[^:/@ ]+:)[^@/ ]+@#\1[redacted]@#g'
}
# Run one compose step of a restart. When it fails, name it, show what was left
# behind and keep its exit status.
restart_step() {
  local step=$1 output status=0
  shift
  output=$(dc "$@" 2>&1) || status=$?
  test "$status" != 0 || return 0
  printf 'interrupt restart: %s failed (exit %s)\n' "$step" "$status" >&2
  restart_diagnosis "$output" >&2 || true
  return "$status"
}

# interrupt restart: the server dies mid-operation. interrupt disconnect: every
# SSH connection to the test host drops while the server stays up.
interrupt() {
  case "${1:-}" in
    restart)
      # Compose can return before the killed container has stopped, and `up`
      # would then wait on it as a running one.
      local server
      server=$(dc ps -q server)
      restart_step kill kill server
      docker wait "$server" >/dev/null
      restart_step up up -d --no-deps --wait server
      sign_in || { local status=$?; echo "interrupt restart: the harness sign-in failed (exit $status)" >&2; return "$status"; }
      ;;
    disconnect)
      on_host sh -c 'for p in /proc/[0-9]*; do
        case "$(tr "\0" " " <"$p/cmdline" 2>/dev/null)" in
          "sshd: "*@*|"sshd: "*"[priv]"*) kill "${p#/proc/}" 2>/dev/null || true ;;
        esac
      done'
      ;;
    *) echo 'interrupt restart | disconnect' >&2; return 2 ;;
  esac
}

command=${1:-}
shift || true
case "$command" in
  acquire) acquire ;;
  release) release ;;
  run)
    test "${1:-}" != -- || shift
    acquire
    trap 'status=$?; release || status=1; exit "$status"' EXIT
    "$@"
    ;;
  hold) hold "$@" ;;
  reached) reached ;;
  unhold) unhold ;;
  hold-model) model_post hold "$(jq -nc --arg p "${1:?path is required}" '{path:$p}')" ;;
  model-reached) model_reached ;;
  release-model) model_post release ;;
  interrupt) interrupt "$@" ;;
  exec) on_host "$@" ;;
  leftovers) leftovers ;;
  listing) listing ;;
  packages) packages ;;
  signin) signin "$@" ;;
  model-url) model_url ;;
  *) echo "unknown command: $command; see docs/testing.md" >&2; exit 2 ;;
esac
