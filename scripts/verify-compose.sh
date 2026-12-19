#!/usr/bin/env bash
set -euo pipefail

project="clawrium1095$RANDOM"
cleanup() { docker compose -p "$project" down -v --remove-orphans >/dev/null 2>&1 || true; }
trap cleanup EXIT
compose=(docker compose -p "$project")
health_file="/tmp/${project}-health.json"
down_health_file="/tmp/${project}-down-health.json"
expected_version="26.12.1"
expected_ansible="ansible [core 2.14.18]"
expected_ansible_playbook="ansible-playbook [core 2.14.18]"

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
    if curl -fsS http://127.0.0.1:8080/healthz > "$health_file" 2>/dev/null; then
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
    status=$(curl -s -o "$down_health_file" -w '%{http_code}' http://127.0.0.1:8080/healthz || true)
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

KERNEL_SCHEMA_VERSION=1 "${compose[@]}" up --build -d
wait_for_healthy
test "$(docker exec "${project}-db-1" psql -U clawrium -d clawrium -Atc 'SELECT max(version) FROM schema_migrations')" = 1
echo 'PASS: distinct schema-v1 image bootstrapped schema 1'
docker exec "${project}-db-1" psql -U clawrium -d clawrium -c "INSERT INTO kernel_metadata(key, value) VALUES ('upgrade_probe', 'preserve-me')"
before_upgrade=$(docker exec "${project}-db-1" psql -U clawrium -d clawrium -Atc "SELECT value FROM kernel_metadata WHERE key='installation_id'")
KERNEL_SCHEMA_VERSION=2 "${compose[@]}" up --build -d --force-recreate server
wait_for_healthy
test "$(docker exec "${project}-db-1" psql -U clawrium -d clawrium -Atc 'SELECT max(version) FROM schema_migrations')" = 2
test "$before_upgrade" = "$(docker exec "${project}-db-1" psql -U clawrium -d clawrium -Atc "SELECT value FROM kernel_metadata WHERE key='installation_id'")"
test "$(docker exec "${project}-db-1" psql -U clawrium -d clawrium -Atc "SELECT value || ':' || kind FROM kernel_metadata WHERE key='upgrade_probe'")" = 'preserve-me:system'
test "$(docker exec "${project}-db-1" psql -U clawrium -d clawrium -Atc "SELECT to_regclass('kernel_metadata_kind_idx')")" = kernel_metadata_kind_idx
echo 'PASS: distinct schema-v2 image upgraded existing data from schema 1 to 2'
KERNEL_SCHEMA_VERSION=1 "${compose[@]}" up --build -d --force-recreate server
sleep 2
test -z "$("${compose[@]}" ps --status running -q server)"
"${compose[@]}" logs server | grep -q 'database schema 2 is newer than server schema 1'
echo 'PASS: schema-v1 image refused newer schema-v2 database'
KERNEL_SCHEMA_VERSION=2 "${compose[@]}" up --build -d --force-recreate server
wait_for_healthy
docker port "${project}-db-1" 5432 && exit 1 || true
test "$(docker inspect -f '{{range .NetworkSettings.Ports}}{{range .}}{{.HostIp}}{{end}}{{end}}' "${project}-server-1")" = 127.0.0.1
test "$(docker network inspect "${project}_edge" -f '{{len .Containers}}')" = 1
test "$(docker network inspect "${project}_database" -f '{{len .Containers}}')" = 2
echo 'PASS: loopback exposure and private database network'
before=$(docker exec "${project}-db-1" psql -U clawrium -d clawrium -Atc "SELECT value FROM kernel_metadata WHERE key='installation_id'")
"${compose[@]}" restart server
sleep 3
after=$(docker exec "${project}-db-1" psql -U clawrium -d clawrium -Atc "SELECT value FROM kernel_metadata WHERE key='installation_id'")
test "$before" = "$after"
echo 'PASS: server restart retained database data'
key_before_down=$(docker run --rm -v "${project}_clawrium-key:/key" --entrypoint /bin/sh "${project}-server" -c 'sha256sum /key/encryption.key')
"${compose[@]}" down
test -z "$(docker compose -p "$project" ps -q)"
KERNEL_SCHEMA_VERSION=2 "${compose[@]}" up -d
wait_for_healthy
test "$(docker exec "${project}-db-1" psql -U clawrium -d clawrium -Atc "SELECT value || ':' || kind FROM kernel_metadata WHERE key='upgrade_probe'")" = 'preserve-me:system'
test "$key_before_down" = "$(docker run --rm -v "${project}_clawrium-key:/key" --entrypoint /bin/sh "${project}-server" -c 'sha256sum /key/encryption.key')"
echo 'PASS: ordinary compose down/up retained seeded database data and initialized key'
key_before_unreadable=$(docker run --rm -v "${project}_clawrium-key:/key" --entrypoint /bin/sh "${project}-server" -c 'sha256sum /key/encryption.key')
unreadable_log="/tmp/${project}-unreadable-key.log"
if docker run --rm --user 65534:65534 -e CLAWRIUM_KEY_PATH=/key/encryption.key -v "${project}_clawrium-key:/key" --entrypoint /usr/local/bin/clawrium-server "${project}-server" >"$unreadable_log" 2>&1; then
  echo 'unprivileged process unexpectedly read initialized key' >&2
  exit 1
fi
grep -q 'encryption key is unreadable' "$unreadable_log"
test "$key_before_unreadable" = "$(docker run --rm -v "${project}_clawrium-key:/key" --entrypoint /bin/sh "${project}-server" -c 'sha256sum /key/encryption.key')"
echo 'PASS: unreadable regular initialized key refused without modification'
"${compose[@]}" stop db
wait_for_unhealthy_db
"${compose[@]}" start db
wait_for_healthy
echo 'PASS: database outage reported unhealthy and recovered'
"${compose[@]}" stop server
docker run --rm -v "${project}_clawrium-key:/key" --entrypoint /bin/sh "${project}-server" -c 'rm /key/encryption.key'
if "${compose[@]}" start server; then
  sleep 2
  if "${compose[@]}" ps --status running -q server | grep -q .; then
    echo 'server unexpectedly started with missing initialized key' >&2
    exit 1
  fi
fi
"${compose[@]}" logs server | grep -q 'encryption key is missing after initialization'
echo 'PASS: missing initialized key refused'
docker run --rm -v "${project}_clawrium-key:/key" --entrypoint /bin/sh "${project}-server" -c 'mkdir /key/encryption.key'
"${compose[@]}" start server
sleep 2
test -z "$("${compose[@]}" ps --status running -q server)"
"${compose[@]}" logs server | grep -q 'encryption key must be a regular file'
echo 'PASS: non-regular initialized key refused'
docker run --rm -v "${project}_clawrium-key:/key" --entrypoint /bin/sh "${project}-server" -c 'rmdir /key/encryption.key; head -c 31 /dev/zero > /key/encryption.key; chmod 600 /key/encryption.key'
"${compose[@]}" start server
sleep 2
test -z "$("${compose[@]}" ps --status running -q server)"
"${compose[@]}" logs server | grep -q 'encryption key is invalid (expected 32 bytes)'
test "$(docker run --rm -v "${project}_clawrium-key:/key" --entrypoint /bin/sh "${project}-server" -c 'wc -c < /key/encryption.key')" = 31
echo 'PASS: malformed initialized key refused without replacement'
"${compose[@]}" down
test -z "$(docker compose -p "$project" ps -q)"
echo "compose acceptance checks passed"
