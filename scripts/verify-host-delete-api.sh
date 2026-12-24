# Sourced in a subshell by verify-host-operations.sh. All operator actions use
# the signed-in HTTP API. Compose controls only the disposable SSH target and
# tests whether the original credentials still work after deletion.
set -Eeuo pipefail
stage=setup
trap 'echo "HTTP delete fixture failed at $stage, line $LINENO" >&2' ERR
umask 077
[[ $project == clawrium-ops1120-* ]]
host=delete-api-host
account=clawrium
work=$(mktemp -d "$tmp/delete-api.XXXXXX")
server_tmp=$(dc exec -T server mktemp -d /tmp/clawrium-delete-api.XXXXXX)
[[ $server_tmp == /tmp/clawrium-delete-api.* ]]
trap 'dc exec -T server rm -rf -- "$server_tmp" >/dev/null 2>&1 || true' EXIT

api() { curl --max-time 90 -fsS -b "$cookie" "$@"; }
status() { curl --max-time 90 -sS -o "$work/response.json" -w '%{http_code}' "$@"; }

# A pre-existing fixture account and its unrelated key must survive both paths.
dc exec -T ssh-target sh -ceu 'id "$1" >/dev/null 2>&1 || useradd --create-home --shell /bin/sh "$1"' sh "$account"
dc exec -T server ssh-keygen -q -t ed25519 -N '' -f "$server_tmp/unrelated"
dc exec -T server cat "$server_tmp/unrelated.pub" | dc exec -T ssh-target sh -ceu '
  user=$1
  home=$(getent passwd "$user" | cut -d: -f6)
  install -d -m 700 -o "$user" -g "$(id -gn "$user")" "$home/.ssh"
  cat >>"$home/.ssh/authorized_keys"
  chown "$user:$(id -gn "$user")" "$home/.ssh/authorized_keys"
  chmod 600 "$home/.ssh/authorized_keys"
  touch "$home/keep-this-file"
' sh "$account"

key_login() {
  dc exec -T server ssh -T -i "$server_tmp/$1" -o BatchMode=yes \
    -o IdentitiesOnly=yes -o IdentityAgent=none -o PreferredAuthentications=publickey \
    -o ControlMaster=no -o ControlPath=none -o StrictHostKeyChecking=yes \
    -o UserKnownHostsFile=/run/clawrium-test/known_hosts -o ConnectTimeout=2 \
    -p 2222 "$account@ssh-target" true
}
assert_revoked() {
  key_login unrelated
  if key_login "$1" 2>"$work/rejection"; then
    echo 'Deleted host credential still authenticated' >&2
    return 1
  fi
  grep -q 'Permission denied' "$work/rejection"
  dc exec -T ssh-target test -f "/home/$account/keep-this-file"
  dc exec -T ssh-target test ! -e "/home/$account/.config/clawrium/host-state.json"
}
enroll() {
  local key_copy=$1 payload
  payload=$(jq -nc --arg host "$host" --arg user "$account" '{name:$host,address:"ssh-target:2222",user:$user}')
  api -H 'Content-Type: application/json' -d "$payload" "$base/api/hosts/setup" >"$work/setup"
  jq -er '.setup' "$work/setup" | dc exec -T ssh-target bash -s
  enrollment=$(jq -er '.enrollment_id' "$work/setup")
  [[ $enrollment =~ ^enr-[0-9a-f]+$ ]]
  payload=$(jq -nc --arg id "$enrollment" '{enrollment_id:$id}')
  api -H 'Content-Type: application/json' -d "$payload" "$base/api/hosts/$host/validate" >/dev/null
  initial=$(api -H 'Content-Type: application/json' -d "$payload" "$base/api/hosts/$host/initialize" | jq -er .operation.id)
  api "$base/api/hosts/$host/logs/$initial/follow" >/dev/null
  api "$base/api/hosts/$host/logs" >"$work/initialize-history"
  if ! jq -e --arg id "$initial" 'any(.operations[]; .id==$id and .status=="succeeded")' "$work/initialize-history" >/dev/null; then
    jq -r --arg id "$initial" '.operations[] | select(.id==$id) | .status, .lines[]' "$work/initialize-history" >&2
    return 1
  fi
  dc exec -T server sh -ceu 'install -m 600 "${CLAWRIUM_HOST_KEY_DIR:-/var/lib/clawrium/hosts}/$1" "$2"' sh "$enrollment" "$server_tmp/$key_copy"
  key_login "$key_copy"
  dc exec -T ssh-target test -f "/home/$account/.config/clawrium/host-state.json"
}
assert_forgotten() {
  api "$base/api/hosts" | jq -e --arg host "$host" 'all(.hosts[]; .id!=$host and .name!=$host)' >/dev/null
  local path
  for path in "$host" "$host/logs"; do
    test "$(status -b "$cookie" "$base/api/hosts/$path")" = 404
  done
  local follow_status
  follow_status=$(status -b "$cookie" "$base/api/hosts/$host/logs/$initial/follow")
  if test "$follow_status" = 200; then
    # The established follow endpoint can signal a missing record over SSE.
    grep -q '^event: error' "$work/response.json"
    if grep -Eq '^event: (line|complete)' "$work/response.json"; then return 1; fi
  else
    test "$follow_status" = 404
  fi
  dc exec -T server sh -ceu '
    file=${CLAWRIUM_HOST_KEY_DIR:-/var/lib/clawrium/hosts}/$1
    test ! -e "$file" && test ! -e "$file.pub" && test ! -e "$file.known_hosts"
  ' sh "$enrollment"
}

stage=normal
enroll normal
first_op=$initial
test "$(status -X DELETE "$base/api/hosts/$host")" = 401
test "$(status -X DELETE "$base/api/hosts/$host?force=true")" = 401
key_login normal
# The synchronous request remains in flight while another authenticated reader
# watches its operation. Only this one request may trigger the deletion.
curl --max-time 90 -sS -b "$cookie" -X DELETE "$base/api/hosts/$host" -o "$work/deleted" -w '%{http_code}' >"$work/delete-status" & deleting=$!
logged=false
for _ in $(seq 1 120); do
  if api "$base/api/hosts/$host/logs" 2>/dev/null | jq -e 'any(.operations[]; .type=="delete" and .status=="running" and (.lines|length)>0)' >/dev/null; then
    logged=true
    break
  fi
  if ! kill -0 "$deleting" 2>/dev/null; then break; fi
  sleep 0.1
done
wait "$deleting"
if test "$(cat "$work/delete-status")" != 200; then
  jq -r '.error // "No public reason for deletion failure"' "$work/deleted" >&2
  exit 1
fi
test "$logged" = true
jq -e --arg host "$host" '.deleted == true and .name == $host' "$work/deleted" >/dev/null
assert_forgotten
assert_revoked normal

stage=unreachable
enroll forced
api "$base/api/hosts/$host/logs" | jq -e --arg old "$first_op" 'all(.operations[]; .id!=$old)' >/dev/null
dc stop ssh-target >/dev/null
response=$(status -b "$cookie" -X DELETE "$base/api/hosts/$host")
[[ $response == 4?? || $response == 5?? ]]
jq -e '.error | type=="string" and test("unreachable|reach|connect";"i")' "$work/response.json" >/dev/null
jq -e '.forceEligible == true' "$work/response.json" >/dev/null
api "$base/api/hosts/$host" | jq -e --arg host "$host" '.host.name==$host' >/dev/null
api "$base/api/hosts/$host/logs" | jq -e --arg id "$initial" 'any(.operations[]; .id==$id and .status=="succeeded")' >/dev/null

stage=forced
api -X DELETE "$base/api/hosts/$host?force=true" >"$work/forced"
jq -e --arg host "$host" '.deleted==true and .name==$host and (.cleanupCommand|type=="string" and length>0)' "$work/forced" >/dev/null
assert_forgotten
dc start ssh-target >/dev/null
for _ in $(seq 1 30); do
  if key_login unrelated 2>/dev/null; then break; fi
  sleep 0.3
done
key_login forced
dc exec -T ssh-target test -f "/home/$account/.config/clawrium/host-state.json"
jq -er .cleanupCommand "$work/forced" | dc exec -T ssh-target sh -s
assert_revoked forced

# Reuse the same controller database and key volume. A successful response
# must survive a process restart before the operator reuses the host name.
stage=restart
dc restart server >/dev/null
for _ in $(seq 1 40); do
  if curl -fsS --max-time 2 "$base/healthz" >/dev/null 2>&1; then break; fi
  sleep 0.25
done
curl -fsS -c "$cookie" -H 'Content-Type: application/json' \
  --data '{"username":"admin","password":"isolated-operations-password"}' "$base/api/auth/sign-in" >/dev/null
assert_forgotten

stage=reenroll
enroll reused
api -X DELETE "$base/api/hosts/$host" >/dev/null
assert_forgotten
assert_revoked reused
echo 'Authenticated HTTP host delete acceptance passed'
