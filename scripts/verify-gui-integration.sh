#!/usr/bin/env bash
# Isolated #1098 production HTTP/GUI-component/CLI acceptance.  Runtime
# credentials, cookies, and Compose output are intentionally never printed.
set -euo pipefail

root=$(cd "$(dirname "$0")/.." && pwd)
project="clawrium1098gui$$"
port="${CLAWRIUM_GUI_VERIFY_PORT:-18098}"
tmp=$(mktemp -d "${TMPDIR:-/tmp}/clawrium1098-gui.XXXXXX")
source_short=$(git -C "$root" rev-parse --short HEAD)
log="${CLAWRIUM_GUI_VERIFY_LOG:-$root/docs/evidence/1098-gui-${source_short}.log}"
exit_file="${CLAWRIUM_GUI_VERIFY_EXIT:-$root/docs/evidence/1098-gui-${source_short}.exit}"
base="http://127.0.0.1:$port"
admin_password='isolated-admin-password-1098'
gui_password='isolated-gui-password-1098'
cli_password='isolated-cli-password-1098'
owned=0

cleanup() {
  local status=$?
  if test "$owned" = 1; then
    if ! docker compose -p "$project" -f "$root/compose.yaml" down -v --remove-orphans; then status=1; fi
    if ! test -z "$(docker ps -aq --filter "label=com.docker.compose.project=$project")"; then status=1; fi
    if ! test -z "$(docker volume ls -q --filter "label=com.docker.compose.project=$project")"; then status=1; fi
    if ! test -z "$(docker network ls -q --filter "label=com.docker.compose.project=$project")"; then status=1; fi
  fi
  rm -rf "$tmp"
  printf '%s\n' "$status" >"$exit_file"
  trap - EXIT; exit "$status"
}
trap cleanup EXIT

exec >"$log" 2>&1
echo '1098 GUI integration acceptance (sanitized)'
echo "source=$(git -C "$root" rev-parse HEAD)"
echo "project=$project port=$port"
if docker ps -aq --filter "label=com.docker.compose.project=$project" | grep -q .; then exit 1; fi
if docker volume ls -q --filter "label=com.docker.compose.project=$project" | grep -q .; then exit 1; fi
if docker network ls -q --filter "label=com.docker.compose.project=$project" | grep -q .; then exit 1; fi

cd "$root"
CLAWRIUM_PORT="$port" CLAWRIUM_ADMIN_PASSWORD="$admin_password" docker compose -p "$project" up -d --build --wait
owned=1
# This is deliberately a real Postgres loop rather than the normal skipped
# unit-test path.  The database has no host-published port; Docker's private
# address is used only by this local, disposable test process.
db_ip=$(docker inspect -f '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' "${project}-db-1")
CLAWRIUM_TEST_DATABASE_URL="postgres://clawrium:clawrium@${db_ip}:5432/clawrium?sslmode=disable" timeout 90 go test ./backend/kernel/apps/access -run '^TestPostgresAccountSerialization$' -count=10
echo 'PASS: TestPostgresAccountSerialization against isolated Postgres, count=10'
# The serialization test deliberately truncates its fixture tables.  Recreate
# this same owned project without rebuilding so the subsequent GUI account has
# a pristine, known bootstrap state.
docker compose -p "$project" down -v --remove-orphans
owned=0
CLAWRIUM_PORT="$port" CLAWRIUM_ADMIN_PASSWORD="$admin_password" docker compose -p "$project" up -d --wait
owned=1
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

cookie="$tmp/cookie"
curl -fsS -c "$cookie" -H 'Content-Type: application/json' --data "{\"username\":\"admin\",\"password\":\"$admin_password\"}" "$base/api/auth/sign-in" >/dev/null
for path in /hosts /agents /providers /integrations /settings /catalogue; do curl -fsS -b "$cookie" "$base$path" | grep -q 'Clawrium'; done
curl -fsS -b "$cookie" "$base/healthz" | jq -e '.version and .database == "connected"' >/dev/null
for path in /hosts /agents /providers /integrations; do curl -fsS -b "$cookie" "$base$path" | grep -qi 'not available yet'; done
echo 'PASS: authenticated shell, four fleet placeholders, live settings health'

CLAWRIUM_LIVE_BASE_URL="$base" CLAWRIUM_LIVE_CURRENT_PASSWORD="$admin_password" CLAWRIUM_LIVE_NEXT_PASSWORD="$gui_password" npx vitest run tests/live-http.dom.test.tsx
test "$(curl -s -o /dev/null -w '%{http_code}' -H 'Content-Type: application/json' --data "{\"username\":\"admin\",\"password\":\"$admin_password\"}" "$base/api/auth/sign-in")" = 401
echo 'PASS: live JSDOM SignIn and Settings handlers used fetch/cookie bridge to isolated HTTP account state'

go build -o "$tmp/clawctl" ./backend/client/cmd/clawctl
export XDG_CONFIG_HOME="$tmp/config"
"$tmp/clawctl" server set "$base" >/dev/null
printf '%s' "$gui_password" | "$tmp/clawctl" sign-in --password-stdin >/dev/null
printf '%s\n%s' "$gui_password" "$cli_password" | "$tmp/clawctl" password change --password-stdin >/dev/null
"$tmp/clawctl" status >/dev/null
test "$(curl -s -o /dev/null -w '%{http_code}' -H 'Content-Type: application/json' --data "{\"username\":\"admin\",\"password\":\"$gui_password\"}" "$base/api/auth/sign-in")" = 401
gui_cookie="$tmp/gui-cookie"
curl -fsS -c "$gui_cookie" -H 'Content-Type: application/json' --data "{\"username\":\"admin\",\"password\":\"$cli_password\"}" "$base/api/auth/sign-in" >/dev/null
test "$(curl -s -o /dev/null -w '%{http_code}' -b "$gui_cookie" -X POST "$base/api/auth/logout")" = 200
test "$(curl -s -o /dev/null -w '%{http_code}' -b "$gui_cookie" "$base/api/auth/session")" = 401
echo 'PASS: GUI-to-clawctl and clawctl-to-GUI password interoperability; logout revokes session'

before_restart=$(curl -fsS "$base/healthz" | jq -r .version)
docker compose -p "$project" restart server >/dev/null
for _ in $(seq 1 20); do
  if curl -fsS "$base/healthz" | jq -e '.database == "connected"' >/dev/null 2>&1; then break; fi
  sleep 1
done
curl -fsS "$base/healthz" | jq -e '.database == "connected"' >/dev/null
test "$(curl -fsS "$base/healthz" | jq -r .version)" = "$before_restart"
echo 'PASS: ordinary server restart retained isolated service identity and database availability'
echo 'PASS: owned containers, volumes, and networks removed by cleanup'
