#!/usr/bin/env bash
# Isolated #1098 production HTTP/GUI-component/CLI acceptance.  Runtime
# credentials, cookies, and Compose output are intentionally never printed.
set -euo pipefail

root=$(cd "$(dirname "$0")/.." && pwd)
run_id=${CLAWRIUM_GUI_VERIFY_RUN_ID:-$(od -An -N12 -tx1 /dev/urandom | tr -d ' \n')}
case "$run_id" in *[!a-zA-Z0-9-]*|'') echo 'CLAWRIUM_GUI_VERIFY_RUN_ID must be alphanumeric or hyphenated' >&2; exit 2;; esac
project="clawrium1098gui-${run_id}"
port="${CLAWRIUM_GUI_VERIFY_PORT:-18098}"
ssh_port="${CLAWRIUM_GUI_VERIFY_SSH_PORT:-18222}"
version="${CLAWRIUM_GUI_VERIFY_VERSION:-26.12.4}"
tmp=$(mktemp -d "${TMPDIR:-/tmp}/clawrium1098-gui.XXXXXX")
source_short=$(git -C "$root" rev-parse --short HEAD)
log="${CLAWRIUM_GUI_VERIFY_LOG:-$root/docs/evidence/1098-gui-${source_short}-${run_id}.log}"
exit_file="${CLAWRIUM_GUI_VERIFY_EXIT:-$root/docs/evidence/1098-gui-${source_short}-${run_id}.exit}"
base="http://127.0.0.1:$port"
admin_password='isolated-admin-password-1098'
gui_password='isolated-gui-password-1098'
cli_password='isolated-cli-password-1098'
owned=0
lease_acquired=0
log_owned=0
exit_owned=0
lease_dir="${TMPDIR:-/tmp}/${project}.lease"
ownership_sentinel="${TMPDIR:-/tmp}/${project}.owner"
lease_token=

project_resources_exist() {
  local result
  result=$(docker ps -aq --filter "label=com.docker.compose.project=$project") || return 2
  test -z "$result" || return 0
  result=$(docker volume ls -q --filter "label=com.docker.compose.project=$project") || return 2
  test -z "$result" || return 0
  result=$(docker network ls -q --filter "label=com.docker.compose.project=$project") || return 2
  test -z "$result" || return 0
  return 1
}

assert_no_project_resources() {
  local inventory_status
  if project_resources_exist; then
    inventory_status=0
  else
    inventory_status=$?
  fi
  if test "$inventory_status" -eq 0; then
    echo "Compose resources remain for $project" >&2
    return 1
  fi
  if test "$inventory_status" -eq 2; then
    echo "failed to inventory Compose resources for $project" >&2
    return 1
  fi
  return 0
}

cleanup() {
  local status=$?
  if test "$owned" = 1; then
    if ! test -f "$ownership_sentinel" || ! grep -qx "lease=$lease_token" "$ownership_sentinel"; then
      echo "refusing teardown without ownership sentinel for $project" >&2
      status=1
    elif ! docker compose -p "$project" -f "$root/build/docker-compose.yml" --env-file /dev/null down -v --remove-orphans; then
      status=1
    elif ! assert_no_project_resources; then
      status=1
    else
      echo 'PASS: cleanup proof confirmed owned containers, volumes, and networks are absent'
    fi
  fi
  if test "$lease_acquired" = 1; then rm -f "$ownership_sentinel" && rmdir "$lease_dir" || status=1; fi
  rm -rf "$tmp" || status=1
  # A colliding evidence path is never ours to modify. If log creation
  # succeeded but exit-file creation did not, remove only our empty log.
  if test "$exit_owned" = 1; then
    printf '%s\n' "$status" >"$exit_file"
  elif test "$log_owned" = 1; then
    rm -f "$log" || status=1
  fi
  trap - EXIT; exit "$status"
}
trap cleanup EXIT

if ! (set -o noclobber; : >"$log"); then echo 'refusing existing log evidence artifact' >&2; exit 1; fi
log_owned=1
if ! (set -o noclobber; : >"$exit_file"); then echo 'refusing existing exit evidence artifact' >&2; exit 1; fi
exit_owned=1
test ! -e "$lease_dir" && test ! -e "$ownership_sentinel" || { echo "refusing existing ownership marker for $project" >&2; exit 1; }
if ! mkdir "$lease_dir"; then echo "refusing unable to acquire ownership lease for $project" >&2; exit 1; fi
lease_acquired=1
lease_token=$(od -An -N16 -tx1 /dev/urandom | tr -d ' \n')
if ! (set -o noclobber; printf 'project=%s\nlease=%s\n' "$project" "$lease_token" >"$ownership_sentinel"); then echo "refusing existing ownership marker for $project" >&2; exit 1; fi
chmod 600 "$ownership_sentinel"
if project_resources_exist; then echo "refusing pre-existing Compose project $project" >&2; exit 1; else inventory_status=$?; test "$inventory_status" -ne 2 || { echo "failed to inventory Compose project $project" >&2; exit 1; }; fi
# From this point every resource with this project name is covered by our
# exclusive lease, including a partial `compose up` failure.
owned=1
exec >>"$log" 2>&1
echo '1098 GUI integration acceptance (sanitized)'
echo "source=$(git -C "$root" rev-parse HEAD)"
echo "project=$project port=$port"

cd "$root"
CLAWRIUM_PORT="$port" CLAWRIUM_VERSION="$version" CLAWRIUM_ADMIN_PASSWORD="$admin_password" docker compose -p "$project" -f "$root/build/docker-compose.yml" --env-file /dev/null up -d --build --wait
# Execute on the owned database's loopback so both rootless and rootful
# daemons can exercise the same real serialization test without publishing DB.
CGO_ENABLED=0 go test -c -o "$tmp/access.test" ./backend/kernel/apps/access
docker cp "$tmp/access.test" "${project}-db-1:/tmp/access.test"
CLAWRIUM_TEST_DATABASE_URL='postgres://clawrium:clawrium@127.0.0.1:5432/clawrium?sslmode=disable' \
  docker exec -e CLAWRIUM_TEST_DATABASE_URL \
  "${project}-db-1" /tmp/access.test -test.run '^TestPostgresAccountSerialization$' -test.count=10 -test.timeout=90s
echo 'PASS: TestPostgresAccountSerialization against isolated Postgres, count=10'
# The serialization test deliberately truncates its fixture tables.  Recreate
# this same owned project without rebuilding so the subsequent GUI account has
# a pristine, known bootstrap state.
docker compose -p "$project" -f "$root/build/docker-compose.yml" --env-file /dev/null down -v --remove-orphans
assert_no_project_resources
ssh-keygen -q -t ed25519 -N '' -f "$tmp/ssh_key"
export CLAWRIUM_TEST_SSH_AUTHORIZED_KEY
CLAWRIUM_TEST_SSH_AUTHORIZED_KEY=$(cat "$tmp/ssh_key.pub")
CLAWRIUM_PORT="$port" CLAWRIUM_VERSION="$version" CLAWRIUM_TEST_SSH_PORT="$ssh_port" CLAWRIUM_ADMIN_PASSWORD="$admin_password" docker compose -p "$project" -f "$root/build/docker-compose.yml" -f "$root/build/docker-compose.test.yml" --env-file /dev/null up -d --wait
for _ in $(seq 1 30); do curl -fsS "$base/healthz" >/dev/null && break; sleep 1; done

# One Go process serves public export assets; protected documents are never leaked.
test "$(curl -s -o /dev/null -w '%{http_code}' "$base/sign-in")" = 200
test "$(curl -s -o /dev/null -w '%{http_code}' "$base/sign-in/")" = 200
html=$(curl -fsS "$base/sign-in")
asset=$(printf '%s' "$html" | grep -oE '/_next/[^" ]+\.js' | head -1)
test -n "$asset"
test "$(curl -sI "$base$asset" | tr -d '\r' | grep -i '^Content-Type:.*javascript' | wc -l)" = 1
font=$(printf '%s' "$html" | grep -oE '/_next/[^" ]+\.(woff2|woff)' | head -1 || true)
if test -n "$font"; then curl -sI "$base$font" | tr -d '\r' | grep -qi '^Content-Type:.*font'; fi
for path in / /hosts /agents /providers /integrations /settings /catalogue; do
  test "$(curl -s -o /dev/null -w '%{http_code}' "$base$path")" = 302
done
test "$(curl -s -o /dev/null -w '%{http_code}' "$base/api/auth/session")" = 401
test "$(curl -s "$base/api/no-such-route" | jq -r .error)" = 'authentication required'
test "$(curl -s -o /dev/null -w '%{http_code}' "$base/api/no-such-route")" = 401
test "$(docker inspect -f '{{.Path}} {{join .Args " "}}' "${project}-server-1")" = '/usr/local/bin/clawrium-server '
echo 'PASS: Go-served sign-in/export assets, auth boundary, JSON API boundary, no Node service'

# This is a painted browser check against the same isolated server, rather
# than a DOM-only approximation of the operator surface.
CLAWRIUM_LIVE_BASE_URL="$base" CLAWRIUM_LIVE_SHELL_PASSWORD="$admin_password" npm run test:browser
echo 'PASS: Playwright Chromium rendered sign-in, populated Hosts inventory, and protected-route redirect'

cookie="$tmp/cookie"
curl -fsS -c "$cookie" -H 'Content-Type: application/json' --data "{\"username\":\"admin\",\"password\":\"$admin_password\"}" "$base/api/auth/sign-in" >/dev/null
for path in /hosts /agents /providers /integrations /settings /catalogue; do curl -fsS -b "$cookie" "$base$path" | grep -q 'Clawrium'; done
curl -fsS -b "$cookie" "$base/settings" | grep -q "$version"
curl -fsS -b "$cookie" "$base/healthz" | jq -e '.version and .database == "connected"' >/dev/null
for path in /agents /providers /integrations; do curl -fsS -b "$cookie" "$base$path" | grep -qi 'not available yet'; done
echo 'PASS: authenticated shell, three fleet placeholders, and live settings health'

CLAWRIUM_LIVE_BASE_URL="$base" CLAWRIUM_LIVE_CURRENT_PASSWORD="$admin_password" CLAWRIUM_LIVE_NEXT_PASSWORD="$gui_password" npx vitest run tests/live-http.dom.test.tsx
test "$(curl -s -o /dev/null -w '%{http_code}' -H 'Content-Type: application/json' --data "{\"username\":\"admin\",\"password\":\"$admin_password\"}" "$base/api/auth/sign-in")" = 401
echo 'PASS: live JSDOM SignIn and Settings handlers used fetch/cookie bridge to isolated HTTP account state'

CGO_ENABLED=0 go build -ldflags="-X github.com/ric03uec/clawrium/backend/system/version.Release=$version" -o "$tmp/clawctl" ./backend/client/cmd/clawctl
export XDG_CONFIG_HOME="$tmp/config"
"$tmp/clawctl" server set "$base" >/dev/null
printf '%s' "$gui_password" | "$tmp/clawctl" sign-in --password-stdin >/dev/null
printf '%s\n%s' "$gui_password" "$cli_password" | "$tmp/clawctl" password change --password-stdin >/dev/null
"$tmp/clawctl" status >/dev/null
test "$(curl -s -o /dev/null -w '%{http_code}' -H 'Content-Type: application/json' --data "{\"username\":\"admin\",\"password\":\"$gui_password\"}" "$base/api/auth/sign-in")" = 401
CLAWRIUM_LIVE_BASE_URL="$base" CLAWRIUM_LIVE_CURRENT_PASSWORD="$gui_password" CLAWRIUM_LIVE_NEXT_PASSWORD="$cli_password" CLAWRIUM_LIVE_POST_CLI=1 npx vitest run tests/live-http.dom.test.tsx
echo 'PASS: GUI-to-clawctl and clawctl-to-GUI password interoperability; exported shell logout revokes its old session'

ssh-keyscan -p "$ssh_port" 127.0.0.1 >"$tmp/known_hosts" 2>/dev/null
test "$(ssh -i "$tmp/ssh_key" -o BatchMode=yes -o UserKnownHostsFile="$tmp/known_hosts" -o StrictHostKeyChecking=yes -p "$ssh_port" clawtest@127.0.0.1 'printf ssh-ready')" = ssh-ready
ssh-keygen -q -t ed25519 -N '' -f "$tmp/rejected_ssh_key"
if ssh -i "$tmp/rejected_ssh_key" -o BatchMode=yes -o UserKnownHostsFile="$tmp/known_hosts" -o StrictHostKeyChecking=yes -p "$ssh_port" clawtest@127.0.0.1 true >/dev/null 2>&1; then echo 'untrusted SSH key was accepted' >&2; exit 1; fi
if ssh -o BatchMode=yes -o PreferredAuthentications=password -o PubkeyAuthentication=no -o KbdInteractiveAuthentication=no -o UserKnownHostsFile="$tmp/known_hosts" -o StrictHostKeyChecking=yes -p "$ssh_port" clawtest@127.0.0.1 true >/dev/null 2>&1; then echo 'SSH password authentication was accepted' >&2; exit 1; fi
echo 'PASS: disposable loopback SSH target accepted the ephemeral key and rejected a second key and password authentication'

before_restart=$(curl -fsS "$base/healthz" | jq -r .version)
docker compose -p "$project" -f "$root/build/docker-compose.yml" --env-file /dev/null restart server >/dev/null
for _ in $(seq 1 20); do
  if curl -fsS "$base/healthz" | jq -e '.database == "connected"' >/dev/null 2>&1; then break; fi
  sleep 1
done
curl -fsS "$base/healthz" | jq -e '.database == "connected"' >/dev/null
test "$(curl -fsS "$base/healthz" | jq -r .version)" = "$before_restart"
echo 'PASS: ordinary server restart retained isolated service identity and database availability'
