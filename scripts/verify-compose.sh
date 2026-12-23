#!/usr/bin/env bash
set -euo pipefail

root=$(cd "$(dirname "$0")/.." && pwd)
compose_file="$root/build/docker-compose.yml"
verify_compose_file="$root/build/docker-compose.verify.yml"
run_id=${CLAWRIUM_VERIFY_RUN_ID:-$(od -An -N16 -tx1 /dev/urandom | tr -d ' \n')}
case "$run_id" in
  *[!a-zA-Z0-9-]*|'') echo 'CLAWRIUM_VERIFY_RUN_ID must be alphanumeric or hyphenated' >&2; exit 2 ;;
esac
project="clawrium1096-${run_id}"
verify_tmp=${CLAWRIUM_VERIFY_TMPDIR:-/tmp}
mkdir -p "$verify_tmp"
ownership_sentinel="$verify_tmp/${project}.owner"
ownership_lease="$verify_tmp/${project}.lease"
cookie_one=
cookie_two=
cookie_three=
integration_dsn_file=
integration_container="${project}-access-integration"
health_file=
down_health_file=
unauthorized_file=
wrong_file=
login_file=
change_file=
reset_file=
throttle_file=
unreadable_log=
project_owned=0
lease_acquired=0
integration_started=0
lease_token=
schema1_image=
schema3_image=
schema1_owned=0
schema3_owned=0

project_resources_exist() {
  local result
  result=$(docker ps -aq --filter "label=com.docker.compose.project=${project}") || return 2
  test -z "$result" || return 0
  result=$(docker volume ls -q --filter "label=com.docker.compose.project=${project}") || return 2
  test -z "$result" || return 0
  result=$(docker network ls -q --filter "label=com.docker.compose.project=${project}") || return 2
  test -z "$result" || return 0
  return 1
}

integration_container_exists() {
  local result
  result=$(docker ps -aq --filter "name=^/${integration_container}$") || return 2
  test -n "$result"
}

owned_integration_container_exists() {
  local result
  result=$(docker ps -aq --filter "name=^/${integration_container}$" --filter "label=com.clawrium.verify.lease=${lease_token}") || return 2
  test -n "$result"
}

remove_our_integration_container() {
  local token
  token=$(docker inspect -f '{{index .Config.Labels "com.clawrium.verify.lease"}}' "$integration_container" 2>/dev/null) || return 0
  if test "$token" != "$lease_token"; then
    echo "refusing to remove unowned integration container ${integration_container}" >&2
    return 1
  fi
  docker rm -f "$integration_container"
}

cleanup() {
  local primary_status=$1 cleanup_status=0 inventory_status
  local files=()
  if (( project_owned )) && test -f "$ownership_sentinel" && grep -qx "lease=${lease_token}" "$ownership_sentinel"; then
    if (( integration_started )) && ! remove_our_integration_container; then
      echo "failed to remove integration container ${integration_container}" >&2
      cleanup_status=1
    fi
    if ! docker compose -p "$project" "${compose_files[@]}" --env-file /dev/null down -v --remove-orphans; then
      cleanup_status=1
    fi
  elif (( lease_acquired )); then
    echo "refusing teardown without ownership sentinel for ${project}" >&2
    cleanup_status=1
  fi
  for path in "$cookie_one" "$cookie_two" "$cookie_three" "$integration_dsn_file" \
    "$health_file" "$down_health_file" "$unauthorized_file" "$wrong_file" "$login_file" \
    "$change_file" "$reset_file" "$throttle_file" "$unreadable_log"; do
    test -z "$path" || files+=("$path")
  done
  ((${#files[@]} == 0)) || rm -f "${files[@]}" || cleanup_status=1
  if (( project_owned )); then
    if project_resources_exist; then
      echo "test Compose resources remain for ${project}" >&2
      cleanup_status=1
    else
      inventory_status=$?
      if test "$inventory_status" -eq 2; then
        echo "failed to inventory cleanup resources for ${project}" >&2
        cleanup_status=1
      fi
    fi
    if owned_integration_container_exists; then
      echo "owned integration container remains for ${project}" >&2
      cleanup_status=1
    else
      inventory_status=$?
      if test "$inventory_status" -eq 2; then
        echo "failed to inventory owned integration container for ${project}" >&2
        cleanup_status=1
      fi
    fi
  fi
  if (( lease_acquired )); then
    rm -f "$ownership_sentinel" && rmdir "$ownership_lease" || cleanup_status=1
  fi
  if (( schema1_owned )); then
    if image_has_lease "$schema1_image"; then docker image rm "$schema1_image" >/dev/null || cleanup_status=1; else cleanup_status=1; fi
  fi
  if (( schema3_owned )); then
    if image_has_lease "$schema3_image"; then docker image rm "$schema3_image" >/dev/null || cleanup_status=1; else cleanup_status=1; fi
  fi
  if (( primary_status != 0 )); then return "$primary_status"; fi
  return "$cleanup_status"
}
trap 'status=$?; trap - EXIT; cleanup "$status"; exit $?' EXIT
if test -e "$ownership_sentinel" || test -e "$ownership_lease"; then
  echo "refusing existing ownership marker for ${project}" >&2
  exit 1
fi
if ! mkdir "$ownership_lease"; then
  echo "refusing unable to acquire ownership lease for ${project}" >&2
  exit 1
fi
lease_acquired=1
lease_token=$(od -An -N16 -tx1 /dev/urandom | tr -d ' \n')
if ! (set -o noclobber; printf 'project=%s\nlease=%s\n' "$project" "$lease_token" > "$ownership_sentinel"); then
  echo "refusing existing ownership marker for ${project}" >&2
  exit 1
fi
chmod 600 "$ownership_sentinel"
if project_resources_exist; then
  echo "refusing pre-existing Compose project ${project}" >&2
  exit 1
else
  inventory_status=$?
  if test "$inventory_status" -eq 2; then
    echo "failed to inventory Compose project ${project}" >&2
    exit 1
  fi
fi
if integration_container_exists; then
  echo "refusing pre-existing integration helper ${integration_container}" >&2
  exit 1
else
  inventory_status=$?
  if test "$inventory_status" -eq 2; then
    echo "failed to inventory integration helper ${integration_container}" >&2
    exit 1
  fi
fi
project_owned=1
cookie_one=$(mktemp "$verify_tmp/${project}-cookie-one.XXXXXX")
cookie_two=$(mktemp "$verify_tmp/${project}-cookie-two.XXXXXX")
cookie_three=$(mktemp "$verify_tmp/${project}-cookie-three.XXXXXX")
integration_dsn_file=$(mktemp "$verify_tmp/${project}-integration-dsn.XXXXXX")
health_file="$verify_tmp/${project}-health.json"
down_health_file="$verify_tmp/${project}-down-health.json"
unauthorized_file="$verify_tmp/${project}-unauthorized.json"
wrong_file="$verify_tmp/${project}-wrong.json"
login_file="$verify_tmp/${project}-login.json"
change_file="$verify_tmp/${project}-change.json"
reset_file="$verify_tmp/${project}-reset.txt"
throttle_file="$verify_tmp/${project}-throttle.json"
unreadable_log="$verify_tmp/${project}-unreadable-key.log"
verify_port=${CLAWRIUM_VERIFY_PORT:-18098}
case "$verify_port" in *[!0-9]*|'') echo 'CLAWRIUM_VERIFY_PORT must be numeric' >&2; exit 2;; esac
export CLAWRIUM_PORT="$verify_port"
base_url="http://127.0.0.1:${verify_port}"
compose_files=(-f "$compose_file" -f "$verify_compose_file")
compose=(docker compose -p "$project" "${compose_files[@]}" --env-file /dev/null)
expected_version="26.12.4"
expected_ansible="ansible [core 2.14.18]"
expected_ansible_playbook="ansible-playbook [core 2.14.18]"

image_has_lease() { test "$(docker image inspect -f '{{index .Config.Labels "com.clawrium.verify.lease"}}' "$1" 2>/dev/null)" = "$lease_token"; }
build_schema_image() {
  local image=$1 schema=$2
  if docker image inspect "$image" >/dev/null 2>&1; then
    echo "refusing pre-existing verifier image $image" >&2
    return 1
  fi
  if ! docker build --label "com.clawrium.verify.lease=$lease_token" --build-arg KERNEL_SCHEMA_VERSION="$schema" --build-arg CLAWRIUM_VERSION="$expected_version" -t "$image" "$root"; then
    image_has_lease "$image" && { test "$schema" = 1 && schema1_owned=1 || schema3_owned=1; }
    return 1
  fi
  image_has_lease "$image" || { echo "verifier image lease label missing for $image" >&2; return 1; }
  if test "$schema" = 1; then schema1_owned=1; else schema3_owned=1; fi
}

# Build each immutable schema image exactly once. The acceptance then switches
# only the tagged image, preserving upgrade/downgrade coverage without making
# Compose rebuild the identical schema-v1 image a second time.
schema1_image="clawrium1118-${lease_token}-schema1"
schema3_image="clawrium1118-${lease_token}-schema3"
build_schema_image "$schema1_image" 1
build_schema_image "$schema3_image" 3

assert_healthy_response() {
  test "$(jq -r .status "$health_file")" = healthy
  test "$(jq -r .version "$health_file")" = "$expected_version"
  test "$(jq -r .database "$health_file")" = connected
  test "$(jq -r .pgvector_enabled "$health_file")" = true
  test "$(jq -r .ansible_version "$health_file")" = "$expected_ansible"
  test "$(jq -r .ansible_playbook_version "$health_file")" = "$expected_ansible_playbook"
}

wait_for_healthy() {
  local attempt
  for attempt in $(seq 1 40); do
    if curl -fsS "$base_url/healthz" > "$health_file" 2>/dev/null; then
      assert_healthy_response
      return 0
    fi
    sleep 1
  done
  echo "health did not become healthy after 40 attempts" >&2
  return 1
}

wait_for_unhealthy_db() {
  local attempt status
  for attempt in $(seq 1 10); do
    status=$(curl -s -o "$down_health_file" -w '%{http_code}' "$base_url/healthz" || true)
    if test "$status" = 503; then
      test "$(jq -r .status "$down_health_file")" = unhealthy
      test "$(jq -r .version "$down_health_file")" = "$expected_version"
      test "$(jq -r .database "$down_health_file")" != connected
      test "$(jq -r .pgvector_enabled "$down_health_file")" = false
      return 0
    fi
    sleep 1
  done
  echo "health did not report database outage after 10 attempts" >&2
  return 1
}

export CLAWRIUM_SERVER_IMAGE="$schema1_image"
"${compose[@]}" up -d
wait_for_healthy
test "$(docker exec "${project}-db-1" psql -U clawrium -d clawrium -Atc 'SELECT max(version) FROM schema_migrations')" = 1
echo 'PASS: distinct schema-v1 image bootstrapped schema 1'
docker exec "${project}-db-1" psql -U clawrium -d clawrium -c "INSERT INTO kernel_metadata(key, value) VALUES ('upgrade_probe', 'preserve-me')"
before_upgrade=$(docker exec "${project}-db-1" psql -U clawrium -d clawrium -Atc "SELECT value FROM kernel_metadata WHERE key='installation_id'")
export CLAWRIUM_SERVER_IMAGE="$schema3_image"
"${compose[@]}" up -d --force-recreate server
wait_for_healthy
test "$(docker exec "${project}-db-1" psql -U clawrium -d clawrium -Atc 'SELECT max(version) FROM schema_migrations')" = 3
test "$before_upgrade" = "$(docker exec "${project}-db-1" psql -U clawrium -d clawrium -Atc "SELECT value FROM kernel_metadata WHERE key='installation_id'")"
test "$(docker exec "${project}-db-1" psql -U clawrium -d clawrium -Atc "SELECT value || ':' || kind FROM kernel_metadata WHERE key='upgrade_probe'")" = 'preserve-me:system'
test "$(docker exec "${project}-db-1" psql -U clawrium -d clawrium -Atc "SELECT to_regclass('kernel_metadata_kind_idx')")" = kernel_metadata_kind_idx
test "$(docker exec "${project}-db-1" psql -U clawrium -d clawrium -Atc "SELECT username FROM admin_account")" = admin
echo 'PASS: distinct schema-v3 image upgraded existing data from schema 1 and bootstrapped immutable admin'
export CLAWRIUM_SERVER_IMAGE="$schema1_image"
"${compose[@]}" up -d --force-recreate server
for attempt in $(seq 1 10); do
  test -z "$("${compose[@]}" ps --status running -q server)" && break
  sleep 1
done
test -z "$("${compose[@]}" ps --status running -q server)"
"${compose[@]}" logs server | grep -q 'database schema 2 is newer than server schema 1'
echo 'PASS: schema-v1 image refused newer schema-v3 database'
export CLAWRIUM_SERVER_IMAGE="$schema3_image"
"${compose[@]}" up -d --force-recreate server
wait_for_healthy
if docker port "${project}-db-1" 5432 >/dev/null 2>&1; then
  echo 'database port was unexpectedly published' >&2
  exit 1
fi
test "$(docker inspect -f '{{range .NetworkSettings.Ports}}{{range .}}{{.HostIp}}{{end}}{{end}}' "${project}-server-1")" = 127.0.0.1
test "$(docker network inspect "${project}_edge" -f '{{len .Containers}}')" = 1
test "$(docker network inspect "${project}_database" -f '{{len .Containers}}')" = 2
echo 'PASS: loopback exposure and private database network'
initial_password=$("${compose[@]}" exec -T server clawrium-admin initial-password)
test -n "$initial_password"
if "${compose[@]}" exec -T server clawrium-admin initial-password >/dev/null 2>&1; then
  echo 'initial password was readable more than once' >&2
  exit 1
fi
test "$(curl -s -o "$unauthorized_file" -w '%{http_code}' "$base_url/api/protected")" = 401
test "$(jq -r .error "$unauthorized_file")" = 'authentication required'
wrong_body='{"username":"admin","password":"wrong-password-value"}'
test "$(curl -s -o "$wrong_file" -w '%{http_code}' -H 'Content-Type: application/json' --data "$wrong_body" "$base_url/api/auth/sign-in")" = 401
test "$(jq -r .error "$wrong_file")" = 'invalid username or password'
login_body=$(jq -nc --arg password "$initial_password" '{username:"admin",password:$password}')
test "$(curl -s -c "$cookie_one" -o "$login_file" -w '%{http_code}' -H 'Content-Type: application/json' --data "$login_body" "$base_url/api/auth/sign-in")" = 200
test "$(curl -s -c "$cookie_two" -o /dev/null -w '%{http_code}' -H 'Content-Type: application/json' --data "$login_body" "$base_url/api/auth/sign-in")" = 200
next_password='another-long-local-test-password'
change_body=$(jq -nc --arg current "$initial_password" --arg next "$next_password" '{current_password:$current,new_password:$next}')
test "$(curl -s -b "$cookie_one" -o "$change_file" -w '%{http_code}' -H 'Content-Type: application/json' --data "$change_body" "$base_url/api/auth/password")" = 200
test "$(curl -s -b "$cookie_two" -o /dev/null -w '%{http_code}' "$base_url/api/protected")" = 401
test "$(curl -s -o /dev/null -w '%{http_code}' -H 'Content-Type: application/json' --data "$login_body" "$base_url/api/auth/sign-in")" = 401
new_login_body=$(jq -nc --arg password "$next_password" '{username:"admin",password:$password}')
test "$(curl -s -c "$cookie_three" -o /dev/null -w '%{http_code}' -H 'Content-Type: application/json' --data "$new_login_body" "$base_url/api/auth/sign-in")" = 200
test "$(curl -s -b "$cookie_one" -o /dev/null -w '%{http_code}' -X POST "$base_url/api/auth/logout")" = 200
test "$(curl -s -b "$cookie_one" -o /dev/null -w '%{http_code}' "$base_url/api/protected")" = 401
recovery_password='recovered-admin-password-value'
printf '%s' "$recovery_password" | "${compose[@]}" exec -T server clawrium-admin reset-password --password-stdin >"$reset_file"
test "$(curl -s -b "$cookie_three" -o /dev/null -w '%{http_code}' "$base_url/api/protected")" = 401
test "$(curl -s -o /dev/null -w '%{http_code}' -H 'Content-Type: application/json' --data "$new_login_body" "$base_url/api/auth/sign-in")" = 401
recovery_login_body=$(jq -nc --arg password "$recovery_password" '{username:"admin",password:$password}')
test "$(curl -s -c "$cookie_three" -o /dev/null -w '%{http_code}' -H 'Content-Type: application/json' --data "$recovery_login_body" "$base_url/api/auth/sign-in")" = 200
"${compose[@]}" stop server db
"${compose[@]}" up -d --no-deps server
for attempt in $(seq 1 10); do
  test "$(curl -s -o /dev/null -w '%{http_code}' "$base_url/api/protected" || true)" = 503 && break
  sleep 1
done
test "$(curl -s -o /dev/null -w '%{http_code}' "$base_url/api/protected" || true)" = 503
"${compose[@]}" start db
wait_for_healthy
for attempt in $(seq 1 12); do
  test "$(curl -s -c "$cookie_three" -o /dev/null -w '%{http_code}' -H 'Content-Type: application/json' --data "$recovery_login_body" "$base_url/api/auth/sign-in")" = 200 && break
  sleep 1
done
test "$(curl -s -c "$cookie_three" -o /dev/null -w '%{http_code}' -H 'Content-Type: application/json' --data "$recovery_login_body" "$base_url/api/auth/sign-in")" = 200
echo 'PASS: server started without database failed closed and initialized access after recovery'
docker exec "${project}-db-1" psql -U clawrium -d clawrium -c "UPDATE admin_sessions SET expires_at = now() - interval '1 second'" >/dev/null
test "$(curl -s -b "$cookie_three" -o /dev/null -w '%{http_code}' "$base_url/api/protected")" = 401
for attempt in 1 2 3 4 5; do curl -s -o /dev/null -H 'Content-Type: application/json' --data "$wrong_body" "$base_url/api/auth/sign-in"; done
test "$(curl -s -o "$throttle_file" -w '%{http_code}' -H 'Content-Type: application/json' --data "$wrong_body" "$base_url/api/auth/sign-in")" = 429
test "$(jq -r .error "$throttle_file")" = 'too many failed sign-in attempts; try again later'
test "$(docker exec "${project}-db-1" psql -U clawrium -d clawrium -Atc "SELECT count(*) FROM admin_account WHERE username='admin'")" = 1
if docker exec "${project}-db-1" psql -U clawrium -d clawrium -c "INSERT INTO admin_account(id, username, password_hash) VALUES(false, 'other', 'x')" >/dev/null 2>&1; then
  echo 'database allowed a second account' >&2
  exit 1
fi
echo 'PASS: auth bootstrap, one-time delivery, sign-in, revocation, expiry, throttling, immutable account, and local recovery'
printf '%s' 'postgres://clawrium:clawrium@db:5432/clawrium?sslmode=disable' > "$integration_dsn_file"
chmod 600 "$integration_dsn_file"
"${compose[@]}" stop server
integration_started=1
docker run --rm --name "$integration_container" --label "com.clawrium.verify.lease=${lease_token}" --network "${project}_database" \
  -e CLAWRIUM_TEST_DATABASE_URL_FILE=/run/secrets/integration-dsn \
  -e GOMODCACHE=/gomodcache -e GOCACHE=/tmp/go-build -e GOPROXY=off \
  -v "$PWD:/src:ro" -v "$(go env GOMODCACHE):/gomodcache:ro" -v "$integration_dsn_file:/run/secrets/integration-dsn:ro" -w /src golang:1.26-bookworm \
  go test -count=1 -run '^TestPostgresAccountSerialization$' -v ./backend/kernel/apps/access
docker exec "${project}-db-1" createdb -U clawrium clawrium_sandbox_migration
printf '%s' 'postgres://clawrium:clawrium@db:5432/clawrium_sandbox_migration?sslmode=disable' > "$integration_dsn_file"
docker run --rm --name "${integration_container}-sandbox" --label "com.clawrium.verify.lease=${lease_token}" --network "${project}_database" \
  -e CLAWRIUM_SANDBOX_TEST_DATABASE_URL_FILE=/run/secrets/integration-dsn \
  -e GOMODCACHE=/gomodcache -e GOCACHE=/tmp/go-build -e GOPROXY=off \
  -v "$PWD:/src:ro" -v "$(go env GOMODCACHE):/gomodcache:ro" -v "$integration_dsn_file:/run/secrets/integration-dsn:ro" -w /src golang:1.26-bookworm \
  sh -ceu 'CLAWRIUM_SANDBOX_TEST_DATABASE_URL="$(cat /run/secrets/integration-dsn)" go test -count=1 -run "^TestPostgresEditMigrationAndRetirement$" -v ./backend/kernel/apps/sandboxes'
"${compose[@]}" start server
wait_for_healthy
echo 'PASS: mandatory real-Postgres access serialization integration suite'
before=$(docker exec "${project}-db-1" psql -U clawrium -d clawrium -Atc "SELECT value FROM kernel_metadata WHERE key='installation_id'")
"${compose[@]}" restart server
sleep 3
after=$(docker exec "${project}-db-1" psql -U clawrium -d clawrium -Atc "SELECT value FROM kernel_metadata WHERE key='installation_id'")
test "$before" = "$after"
echo 'PASS: server restart retained database data'
key_before_down=$(docker run --rm -v "${project}_clawrium-key:/var/lib/clawrium" --entrypoint /bin/sh "$schema3_image" -c 'sha256sum /var/lib/clawrium/key/encryption.key')
"${compose[@]}" down
test -z "$(docker compose -p "$project" "${compose_files[@]}" --env-file /dev/null ps -q)"
export CLAWRIUM_SERVER_IMAGE="$schema3_image"
"${compose[@]}" up -d
wait_for_healthy
test "$(docker exec "${project}-db-1" psql -U clawrium -d clawrium -Atc "SELECT value || ':' || kind FROM kernel_metadata WHERE key='upgrade_probe'")" = 'preserve-me:system'
test "$key_before_down" = "$(docker run --rm -v "${project}_clawrium-key:/var/lib/clawrium" --entrypoint /bin/sh "$schema3_image" -c 'sha256sum /var/lib/clawrium/key/encryption.key')"
echo 'PASS: ordinary compose down/up retained seeded database data and initialized key'
key_before_unreadable=$(docker run --rm -v "${project}_clawrium-key:/var/lib/clawrium" --entrypoint /bin/sh "$schema3_image" -c 'sha256sum /var/lib/clawrium/key/encryption.key')
if docker run --rm --user 65534:65534 -e CLAWRIUM_KEY_PATH=/var/lib/clawrium/key/encryption.key -v "${project}_clawrium-key:/var/lib/clawrium" --entrypoint /usr/local/bin/clawrium-server "$schema3_image" >"$unreadable_log" 2>&1; then
  echo 'unprivileged process unexpectedly read initialized key' >&2
  exit 1
fi
grep -q 'encryption key is unreadable' "$unreadable_log"
test "$key_before_unreadable" = "$(docker run --rm -v "${project}_clawrium-key:/var/lib/clawrium" --entrypoint /bin/sh "$schema3_image" -c 'sha256sum /var/lib/clawrium/key/encryption.key')"
echo 'PASS: unreadable regular initialized key refused without modification'
"${compose[@]}" stop db
wait_for_unhealthy_db
"${compose[@]}" start db
wait_for_healthy
echo 'PASS: database outage reported unhealthy and recovered'
"${compose[@]}" stop server
docker run --rm -v "${project}_clawrium-key:/var/lib/clawrium" --entrypoint /bin/sh "$schema3_image" -c 'rm /var/lib/clawrium/key/encryption.key'
if "${compose[@]}" start server; then
  sleep 2
  if "${compose[@]}" ps --status running -q server | grep -q .; then
    echo 'server unexpectedly started with missing initialized key' >&2
    exit 1
  fi
fi
"${compose[@]}" logs server | grep -q 'encryption key is missing after initialization'
echo 'PASS: missing initialized key refused'
docker run --rm -v "${project}_clawrium-key:/var/lib/clawrium" --entrypoint /bin/sh "$schema3_image" -c 'mkdir /var/lib/clawrium/key/encryption.key'
"${compose[@]}" start server
sleep 2
test -z "$("${compose[@]}" ps --status running -q server)"
"${compose[@]}" logs server | grep -q 'encryption key must be a regular file'
echo 'PASS: non-regular initialized key refused'
docker run --rm -v "${project}_clawrium-key:/var/lib/clawrium" --entrypoint /bin/sh "$schema3_image" -c 'rmdir /var/lib/clawrium/key/encryption.key; head -c 31 /dev/zero > /var/lib/clawrium/key/encryption.key; chmod 600 /var/lib/clawrium/key/encryption.key'
"${compose[@]}" start server
sleep 2
test -z "$("${compose[@]}" ps --status running -q server)"
"${compose[@]}" logs server | grep -q 'encryption key is invalid (expected 32 bytes)'
test "$(docker run --rm -v "${project}_clawrium-key:/var/lib/clawrium" --entrypoint /bin/sh "$schema3_image" -c 'wc -c < /var/lib/clawrium/key/encryption.key')" = 31
echo 'PASS: malformed initialized key refused without replacement'
"${compose[@]}" down
test -z "$(docker compose -p "$project" "${compose_files[@]}" --env-file /dev/null ps -q)"
echo "compose acceptance checks passed"
