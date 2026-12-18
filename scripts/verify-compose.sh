#!/usr/bin/env bash
set -euo pipefail

project="clawrium1095$RANDOM"
cleanup() { docker compose -p "$project" down -v --remove-orphans >/dev/null 2>&1 || true; }
trap cleanup EXIT
compose=(docker compose -p "$project")

KERNEL_SCHEMA_VERSION=1 "${compose[@]}" up --build -d
for _ in $(seq 1 40); do
  if curl -fsS http://127.0.0.1:8080/healthz > /tmp/clawrium-health.json; then break; fi
  sleep 1
done
test "$(jq -r .status /tmp/clawrium-health.json)" = healthy
test "$(jq -r .database /tmp/clawrium-health.json)" = connected
test "$(jq -r .pgvector_enabled /tmp/clawrium-health.json)" = true
jq -e '.ansible_version | startswith("ansible")' /tmp/clawrium-health.json >/dev/null
test "$(docker exec "${project}-db-1" psql -U clawrium -d clawrium -Atc 'SELECT max(version) FROM schema_migrations')" = 1
echo 'PASS: distinct schema-v1 image bootstrapped schema 1'
docker exec "${project}-db-1" psql -U clawrium -d clawrium -c "INSERT INTO kernel_metadata(key, value) VALUES ('upgrade_probe', 'preserve-me')"
before_upgrade=$(docker exec "${project}-db-1" psql -U clawrium -d clawrium -Atc "SELECT value FROM kernel_metadata WHERE key='installation_id'")
KERNEL_SCHEMA_VERSION=2 "${compose[@]}" up --build -d --force-recreate server
sleep 3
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
for _ in $(seq 1 20); do curl -fsS http://127.0.0.1:8080/healthz >/dev/null && break; sleep 1; done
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
"${compose[@]}" stop db
for _ in $(seq 1 10); do curl -s -o /tmp/down-health.json -w '%{http_code}' http://127.0.0.1:8080/healthz | grep -q 503 && break; sleep 1; done
test "$(jq -r .status /tmp/down-health.json)" = unhealthy
"${compose[@]}" start db
for _ in $(seq 1 20); do curl -fsS http://127.0.0.1:8080/healthz >/dev/null && break; sleep 1; done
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
"${compose[@]}" logs server | grep -q 'encryption key is unreadable'
echo 'PASS: unreadable initialized key refused'
docker run --rm -v "${project}_clawrium-key:/key" --entrypoint /bin/sh "${project}-server" -c 'rmdir /key/encryption.key; head -c 31 /dev/zero > /key/encryption.key'
"${compose[@]}" start server
sleep 2
test -z "$("${compose[@]}" ps --status running -q server)"
"${compose[@]}" logs server | grep -q 'encryption key is invalid (expected 32 bytes)'
test "$(docker run --rm -v "${project}_clawrium-key:/key" --entrypoint /bin/sh "${project}-server" -c 'wc -c < /key/encryption.key')" = 31
echo 'PASS: malformed initialized key refused without replacement'
"${compose[@]}" down
test -z "$(docker compose -p "$project" ps -q)"
echo "compose acceptance checks passed"
