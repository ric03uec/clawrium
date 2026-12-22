#!/usr/bin/env bash
# Sandbox assertions that do not depend on an enrolled host.  This runs in the
# independent operations fixture so the enrollment chain remains host-focused.
set -euo pipefail
# Keep failure evidence useful without exposing fixture values or command text.
trap 'status=$?; printf "VERIFY_SANDBOX_API_ERROR script=%s stage=%s line=%s status=%s\n" "${BASH_SOURCE[0]##*/}" "${stage:-setup}" "$LINENO" "$status" >&2' ERR
root=$(cd "$(dirname "$0")/.." && pwd)
: "${CLAWRIUM_HOSTOPS_URL:?}" "${CLAWRIUM_HOSTOPS_PROJECT:?}"
tmp=$(mktemp -d); trap 'rm -rf "$tmp"' EXIT
base=$CLAWRIUM_HOSTOPS_URL; cookie=$tmp/cookie
compose=(docker compose -p "$CLAWRIUM_HOSTOPS_PROJECT" -f "$root/build/docker-compose.yml" -f "$root/build/docker-compose.test.yml" -f "$root/build/docker-compose.host-operations.yml" --env-file /dev/null)
"${compose[@]}" exec -T db createdb -U clawrium clawrium_sandbox_migration
# The binary may have been compiled while this fixture started; a standalone
# invocation still compiles the identical binary once.
sandbox_tests=${CLAWRIUM_SANDBOX_TEST_BINARY:-$tmp/sandbox-kernel-tests}
if test -z "${CLAWRIUM_SANDBOX_TEST_BINARY:-}"; then CGO_ENABLED=0 go test -c -o "$sandbox_tests" ./backend/kernel/apps/sandboxes; fi
test -x "$sandbox_tests"
"${compose[@]}" cp "$sandbox_tests" db:/tmp/sandbox-kernel-tests
"${compose[@]}" exec -T -e CLAWRIUM_SANDBOX_TEST_DATABASE_URL='postgres://clawrium:clawrium@127.0.0.1:5432/clawrium_sandbox_migration?sslmode=disable' db /tmp/sandbox-kernel-tests -test.run '^TestPostgres(EditMigrationAndRetirement|InstallReservations|SyncGenerationRecovery|UninstallReservationRecovery)$' -test.count=1
curl -fsS -c "$cookie" -H 'Content-Type: application/json' --data '{"username":"admin","password":"isolated-operations-password"}' "$base/api/auth/sign-in" >/dev/null
api(){ curl -fsS -b "$cookie" "$@"; }
code(){ curl -s -o "$tmp/body" -w '%{http_code}' -b "$cookie" "$@"; }
api "$base/api/hosts" | jq -S '[.hosts[]|{id,name,address,labels,platform,desired_state,actual_state,readiness}]|sort_by(.id)' >"$tmp/hosts-before"
test "$(curl -s -o /dev/null -w '%{http_code}' "$base/api/sandboxes")" = 401
test "$(code -X POST -H 'Content-Type: application/json' --data '{"name":"bad","max_install_count":0}' "$base/api/sandboxes")" = 400; grep -Fq 'whole number of 1 or more' "$tmp/body"
test "$(code -X PUT -H 'Content-Type: application/json' --data '{"default_max_install_count":0}' "$base/api/settings")" = 400
api -X POST -H 'Content-Type: application/json' --data '{"name":"api alpha","description":"created through HTTP","labels":{"surface":"api"}}' "$base/api/sandboxes" >"$tmp/first"
jq -e '(.sandbox.identifier=="api-alpha") and (.sandbox.max_install_count==3) and (.sandbox.key_fingerprint|startswith("SHA256:"))' "$tmp/first" >/dev/null
created_at=$(jq -er '.sandbox | select(.key_generated_at == .created_at) | .created_at | select(test("Z$"))' "$tmp/first")
fingerprint=$(jq -r .sandbox.key_fingerprint "$tmp/first")
api -X POST -H 'Content-Type: application/json' --data '{"name":"api beta","max_install_count":4}' "$base/api/sandboxes" >"$tmp/second"; test "$fingerprint" != "$(jq -r .sandbox.key_fingerprint "$tmp/second")"
test "$(code -X POST -H 'Content-Type: application/json' --data '{"name":"api alpha"}' "$base/api/sandboxes")" = 400; grep -Fq 'already exists' "$tmp/body"
api -X PUT -H 'Content-Type: application/json' --data '{"default_max_install_count":5}' "$base/api/settings" | jq -e '.default_max_install_count==5' >/dev/null
api "$base/api/sandboxes/api-alpha" | jq -e '.sandbox.max_install_count==3' >/dev/null
api -X POST -H 'Content-Type: application/json' --data '{"name":"api later"}' "$base/api/sandboxes" | jq -e '.sandbox.max_install_count==5' >/dev/null
api "$base/api/sandboxes/api-alpha" >"$tmp/detail"; jq -e --arg fp "$fingerprint" '.sandbox.description=="created through HTTP" and .sandbox.labels.surface=="api" and .sandbox.hosts==[] and .sandbox.key_fingerprint==$fp' "$tmp/detail" >/dev/null
"${compose[@]}" exec -T db sh -ceu "psql -U clawrium -d clawrium -c \"INSERT INTO sandbox_hosts(sandbox_name,host_name,state,key_fingerprint) SELECT name,host_name,'installed',key_fingerprint FROM sandboxes CROSS JOIN (VALUES ('ssh-target'),('ssh-target-2')) v(host_name) WHERE identifier='api-alpha'; INSERT INTO sandbox_logs(sandbox_name,host_name,line) VALUES('api alpha','ssh-target','rename fixture');\"" >/dev/null
api -X PUT -H 'Content-Type: application/json' --data '{"name":"api alpha renamed","description":"edited through HTTP","labels":{"surface":"edited"},"max_install_count":2}' "$base/api/sandboxes/api-alpha" >"$tmp/edited"
jq -e --arg fp "$fingerprint" '.sandbox.name=="api alpha renamed" and .sandbox.identifier=="api-alpha" and .sandbox.user=="claw-api-alpha" and .sandbox.description=="edited through HTTP" and .sandbox.labels.surface=="edited" and .sandbox.key_fingerprint==$fp' "$tmp/edited" >/dev/null
"${compose[@]}" exec -T db sh -ceu "test \"\$(psql -U clawrium -d clawrium -Atc \"select count(*) from sandbox_hosts where sandbox_name='api alpha renamed'\")\" = 2; test \"\$(psql -U clawrium -d clawrium -Atc \"select count(*) from sandbox_logs where sandbox_name='api alpha renamed'\")\" = 1"
test "$(code -X PUT -H 'Content-Type: application/json' --data '{"max_install_count":1}' "$base/api/sandboxes/api-alpha")" = 400; grep -Fq 'cannot be below the 2 hosts' "$tmp/body"
test "$(code -X PUT -H 'Content-Type: application/json' --data '{"name":"api beta"}' "$base/api/sandboxes/api-alpha")" = 400; grep -Fq 'already exists' "$tmp/body"
api -X PUT -H 'Content-Type: application/json' --data '{"replace_keys":true}' "$base/api/sandboxes/api-alpha" >"$tmp/rotated"; jq -e --arg fp "$fingerprint" '.sandbox.identifier=="api-alpha" and .sandbox.key_fingerprint!=$fp and (.sandbox.key_replaced_at|length>0)' "$tmp/rotated" >/dev/null
api -X PUT -H 'Content-Type: application/json' --data '{"replace_keys":true}' "$base/api/sandboxes/api-alpha" >"$tmp/rotated-twice"
jq -e --arg created "$created_at" '.sandbox | .created_at == $created and .key_generated_at == .key_replaced_at and .key_generated_at != $created' "$tmp/rotated-twice" >/dev/null
api "$base/api/sandboxes" | jq -e --slurpfile detail "$tmp/rotated-twice" 'any(.sandboxes[]; . == $detail[0].sandbox)' >/dev/null
second_rotated_fingerprint=$(jq -r .sandbox.key_fingerprint "$tmp/rotated-twice")
"${compose[@]}" exec -T db sh -ceu "test \"\$(psql -U clawrium -d clawrium -Atc \"select count(*) from sandbox_retired_keys where sandbox_identifier='api-alpha' and key_fingerprint='$fingerprint'\")\" = 1; test \"\$(psql -U clawrium -d clawrium -Atc \"select count(*) from sandbox_hosts where sandbox_name='api alpha renamed' and state='configured' and key_fingerprint='$fingerprint'\")\" = 2"
test "$(code -X PUT -H 'Content-Type: application/json' --data '{"max_install_count":0}' "$base/api/sandboxes/api-alpha")" = 400; grep -Fq 'whole number of 1 or more' "$tmp/body"
test "$(code -X PUT -H 'Content-Type: application/json' --data '{"max_install_count":null}' "$base/api/sandboxes/api-alpha")" = 400; grep -Fq 'cannot be removed' "$tmp/body"
api -X POST -H 'Content-Type: application/json' --data '{"name":"other sandbox"}' "$base/api/sandboxes" >/dev/null
api -X PUT -H 'Content-Type: application/json' --data '{"name":"z"}' "$base/api/sandboxes/other-sandbox" >/dev/null
api -X PUT -H 'Content-Type: application/json' --data '{"name":"Z"}' "$base/api/sandboxes/api-alpha" >/dev/null
test "$(code -X POST -H 'Content-Type: application/json' --data '{"name":"z!"}' "$base/api/sandboxes")" = 400; grep -Fq 'already exists' "$tmp/body"
api "$base/api/sandboxes" | jq -e '.sandboxes|length==4' >/dev/null
api "$base/api/hosts" | jq -S '[.hosts[]|{id,name,address,labels,platform,desired_state,actual_state,readiness}]|sort_by(.id)' >"$tmp/hosts-after"; cmp "$tmp/hosts-before" "$tmp/hosts-after"
"${compose[@]}" exec -T db sh -ceu 'pg_dump -U clawrium clawrium' >"$tmp/backup"
"${compose[@]}" restart server >/dev/null
for _ in $(seq 1 150); do if curl -fsS -b "$cookie" "$base/api/sandboxes/api-alpha" >"$tmp/restarted"; then break; fi; sleep .2; done
jq -e --arg fp "$second_rotated_fingerprint" '.sandbox.key_fingerprint==$fp' "$tmp/restarted" >/dev/null
umask 077
"${compose[@]}" exec -T server sh -ceu 'cat /var/lib/clawrium/key/encryption.key' >"$tmp/installation.key"
"${compose[@]}" exec -T db sh -ceu "psql -U clawrium -d clawrium -Atc \"select encode(private_key_ciphertext,'base64') from sandboxes where identifier='api-alpha'\"" | base64 -d >"$tmp/ciphertext"
test -s "$tmp/installation.key" && test -s "$tmp/ciphertext"
CLAWRIUM_SANDBOX_TEST_KEY_FILE="$tmp/installation.key" CLAWRIUM_SANDBOX_TEST_CIPHER_FILE="$tmp/ciphertext" CLAWRIUM_SANDBOX_TEST_DUMP_FILE="$tmp/backup" CLAWRIUM_SANDBOX_TEST_FINGERPRINT="$second_rotated_fingerprint" "$sandbox_tests" -test.run '^TestRuntimeStoredSandboxKey$' -test.count=1
printf 'sandbox API core acceptance passed\n'
