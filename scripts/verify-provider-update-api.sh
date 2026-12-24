#!/usr/bin/env bash
# #1176 HTTP acceptance, run inside an owned host-operations Compose project:
# replacing a provider's credential and changing its details, the rejections,
# and which sandboxes become Configured on the test host. Credentials are made
# up; the model service is the shared stand-in.
set -Eeuo pipefail
trap 'printf "VERIFY_PROVIDER_UPDATE_API_ERROR line=%s\n" "$LINENO" >&2' ERR
root=$(cd "$(dirname "$0")/.." && pwd)
: "${CLAWRIUM_HOSTOPS_URL:?}" "${CLAWRIUM_HOSTOPS_PROJECT:?}" "${CLAWRIUM_PROVIDER_TEST_BINARY:?}"
tmp=$(mktemp -d); held=
finish() {
  local status=$?
  test -z "$held" || "$harness" release || status=1
  rm -rf "$tmp"
  exit "$status"
}
trap finish EXIT
umask 077
harness=$root/scripts/test-host.sh
base=$CLAWRIUM_HOSTOPS_URL; cookie=$tmp/cookie; seen=$tmp/responses
compose=(docker compose -p "$CLAWRIUM_HOSTOPS_PROJECT" -f "$root/build/docker-compose.yml" -f "$root/build/docker-compose.test.yml" -f "$root/build/docker-compose.host-operations.yml")
test -z "${CLAWRIUM_VERIFIER_IMAGE:-}" || compose+=(-f "$root/build/docker-compose.verifier.yml")
test -z "${CLAWRIUM_HOSTOPS_COMPOSE_OVERRIDE:-}" || compose+=(-f "$CLAWRIUM_HOSTOPS_COMPOSE_OVERRIDE")
compose+=(--env-file /dev/null)
dc() { "${compose[@]}" "$@"; }
sql() { dc exec -T db psql -v ON_ERROR_STOP=1 -U clawrium -d clawrium -Atqc "$1"; }
model=$("$harness" model-url)

curl -fsS -c "$cookie" -H 'Content-Type: application/json' --data '{"username":"admin","password":"isolated-operations-password"}' "$base/api/auth/sign-in" >/dev/null
call() { # METHOD PATH [JSON]; prints the status, leaves the body in $tmp/body
  : >"$tmp/body"
  local data=()
  if test -n "${3:-}"; then
    printf '%s' "$3" >"$tmp/request"
    data=(-H 'Content-Type: application/json' --data-binary "@$tmp/request")
  fi
  curl -sS -o "$tmp/body" -w '%{http_code}' -b "$cookie" -X "$1" "${data[@]}" "$base$2"
  cat "$tmp/body" >>"$seen"
}
ok() { local status; status=$(call "$2" "$3" "${4:-}"); test "$status" = "$1" || { echo "$2 $3: $status $(cat "$tmp/body")" >&2; return 1; }; }
refused() { # STATUS REASON METHOD PATH [JSON]
  local status reason=$2
  status=$(call "$3" "$4" "${5:-}")
  test "$status" = "$1" && jq -e --arg reason "$reason" '.error|contains($reason)' "$tmp/body" >/dev/null ||
    { echo "$3 $4: expected $1 $reason, got $status $(cat "$tmp/body")" >&2; return 1; }
}
body() { jq -e "$@" "$tmp/body" >/dev/null || { echo "unexpected body: $(cat "$tmp/body")" >&2; return 1; }; }
secret() { printf 'fixture-update-api-%s-%s' "$1" "$(od -An -N8 -tx1 /dev/urandom | tr -d ' \n')"; }
model_requests() { curl -fsS "$model/requests" | jq --arg c "$1" '[.requests[]|select(.credential==$c)]|length'; }
# The stored credential, decrypted with the installation key, is the expected one.
stored() { # NAME EXPECTED-FILE
  dc exec -T server cat /var/lib/clawrium/key/encryption.key >"$tmp/installation.key"
  sql "select encode(ciphertext,'base64') from provider_credentials where provider_name='$1'" | base64 -d >"$tmp/ciphertext"
  CLAWRIUM_PROVIDER_TEST_KEY_FILE="$tmp/installation.key" CLAWRIUM_PROVIDER_TEST_CIPHER_FILE="$tmp/ciphertext" \
    CLAWRIUM_PROVIDER_TEST_NAME="$1" CLAWRIUM_PROVIDER_TEST_EXPECTED_FILE="$2" \
    "$CLAWRIUM_PROVIDER_TEST_BINARY" -test.run '^TestRuntimeStoredProviderCredential$' -test.count=1 >/dev/null
}

key_path=/api/providers/update%20key
file_path=/api/providers/update%20sign-in
for authentication in '' 'Cookie: clawrium_session=invalid'; do
  test "$(curl -s -o /dev/null -w '%{http_code}' -X PATCH ${authentication:+-H "$authentication"} --data '{"description":"x"}' "$base$key_path")" = 401
done

"$harness" acquire
held=1
key=sk-$(secret key); next=sk-$(secret next); bad=sk-$(secret bad)
file_first=$("$harness" signin "$(secret file)")
file_next=$("$harness" signin "$(secret file-next)")
ok 201 POST /api/providers "$(jq -nc --arg c "$key" '{name:"update key",type:"codex-api-key",credential:$c}')"
ok 201 POST /api/providers "$(jq -nc --arg c "$file_first" '{name:"update sign-in",type:"codex-chatgpt",credential:$c}')"
# "update key" is the default of the agent in the first sandbox and only held by
# the one in the second; the third's agent and the empty fourth do not have it.
for name in one two three four; do ok 201 POST /api/sandboxes "{\"name\":\"update api $name\"}"; done
ok 201 POST /api/agents '{"name":"update api first","type":"codex","sandbox":"update-api-one","providers":["update key"]}'
ok 201 POST /api/agents '{"name":"update api second","type":"codex","sandbox":"update-api-two","providers":["update sign-in","update key"]}'
ok 201 POST /api/agents '{"name":"update api third","type":"codex","sandbox":"update-api-three","providers":["update sign-in"]}'
apply() { # KIND SANDBOX
  local operation status=running
  ok 202 POST "/api/sandboxes/$2/$1" '{"host":"test-host"}'
  operation=$(jq -er .operation.id "$tmp/body")
  for _ in $(seq 1 300); do
    ok 200 GET "/api/sandboxes/$2/logs?host=test-host"
    status=$(jq -r --arg op "$operation" '.operations[]|select(.id==$op)|.status' "$tmp/body")
    test "$status" = running || break
    sleep 0.2
  done
  test "$status" = succeeded
}
# states ONE TWO THREE FOUR: the sandboxes on the test host, everywhere they show.
states() {
  local expected
  expected=$(jq -nc '$ARGS.positional' --args "$@")
  ok 200 GET /api/sandboxes
  body --argjson want "$expected" '[.sandboxes[]|select(.name|startswith("update api "))]|
    [(.[]|select(.name=="update api one")),(.[]|select(.name=="update api two")),(.[]|select(.name=="update api three")),(.[]|select(.name=="update api four"))]
    |[.[].hosts[0].state]==$want'
  ok 200 GET /api/hosts/test-host
  body --argjson want "$expected" '.host.sandboxes as $all | [("one","two","three","four") as $n | $all[]|select(.identifier=="update-api-"+$n).state]==$want'
}
for name in one two three four; do apply install "update-api-$name"; done
states installed installed installed installed
"$harness" listing >"$tmp/machine"
reapply() { apply sync update-api-one; apply sync update-api-two; test "$#" = 0 || apply sync "$1"; states installed installed installed installed; }
needs='[{host:"test-host",command:"clawctl sandbox sync update-api-one --host test-host"},{host:"test-host",command:"clawctl sandbox sync update-api-two --host test-host"}]'

ok 200 GET "$key_path"; cp "$tmp/body" "$tmp/added"
changed_at=$(jq -r .provider.credential_changed_at "$tmp/added")

# A description and labels change nothing on any host or any state.
ok 200 PATCH "$key_path" '{"description":"changed over HTTP","labels":{"surface":"http"}}'
body --arg at "$changed_at" '.needs_sync==[] and (.provider|.description=="changed over HTTP" and .labels=={surface:"http"} and .credential_changed_at==$at)'
ok 200 PATCH "$key_path" '{"description":"","labels":{}}'
body '.needs_sync==[] and .provider.description=="" and .provider.labels=={}'
states installed installed installed installed
ok 200 GET /api/agents
body '[.agents[]|select(.name|startswith("update api ")).state]==["configured","configured","configured"]'

# Rejections change nothing.
printf '%s' "$key" >"$tmp/key"
jq -nc --arg c "$bad" '{credential:$c,reason:"fixture: this key is revoked"}' |
  curl -fsS -H 'Content-Type: application/json' --data @- "$model/refuse"
refused 422 'this key is revoked; the previous credential stays in use' PATCH "$key_path" "$(jq -nc --arg c "$bad" '{credential:$c,description:"not saved"}')"
refused 400 'API key is required' PATCH "$key_path" '{"credential":""}'
refused 400 'must not be empty' PATCH "$file_path" '{"credential":""}'
refused 400 'name cannot be changed' PATCH "$key_path" '{"name":"other"}'
refused 400 'type cannot be changed' PATCH "$key_path" '{"type":"codex-chatgpt"}'
refused 400 'does not offer model' PATCH "$key_path" '{"model":"gpt-unknown"}'
refused 400 'at least one change' PATCH "$key_path" '{}'
refused 400 'invalid provider request' PATCH "$key_path" '{"credential_changed_at":"2000-01-01T00:00:00Z"}'
refused 400 'non-empty keys and values' PATCH "$key_path" '{"labels":{"a":""}}'
refused 404 'provider not found' PATCH /api/providers/absent '{"description":"x"}'
ok 200 GET "$key_path"
jq -e --slurpfile added "$tmp/added" '.provider==$added[0].provider' "$tmp/body" >/dev/null
stored 'update key' "$tmp/key"
states installed installed installed installed

# A replacement is validated once, then every sandbox with an agent that has the
# provider is Configured, default or not. The others are unchanged.
printf '%s' "$next" >"$tmp/next"
ok 200 PATCH "$key_path" "$(jq -nc --arg c "$next" '{credential:$c}')"
body --arg at "$changed_at" ".needs_sync==$needs and .provider.credential_changed_at>\$at and (.provider|has(\"credential\")|not)"
body '[.provider.agents[]|[.name,.state]]==[["update api first","configured"],["update api second","configured"]]'
test "$(model_requests "$next")" = 1
stored 'update key' "$tmp/next"
test "$(sql "select count(*) from provider_credentials where provider_name='update key'")" = 1
states configured configured installed installed
# Nothing has changed on the machine.
"$harness" listing >"$tmp/machine-after"
diff -u "$tmp/machine" "$tmp/machine-after" >&2 || { echo 'the test host changed across a credential replacement' >&2; false; }
reapply

# A sign-in file is replaced as uploaded, without a request.
printf '%s' "$file_next" >"$tmp/file-next"
requests=$(curl -fsS "$model/requests" | jq '.requests|length')
ok 200 PATCH "$file_path" "$(jq -nc --arg c "$file_next" '{credential:$c}')"
body '[.needs_sync[].command|split(" ")[3]]==["update-api-three","update-api-two"]'
test "$(curl -fsS "$model/requests" | jq '.requests|length')" = "$requests"
stored 'update sign-in' "$tmp/file-next"
states installed configured configured installed
apply sync update-api-two; apply sync update-api-three

# A new default model from the list: the same sandboxes are Configured.
ok 200 PATCH "$key_path" '{"model":"gpt-6-sol"}'
body ".needs_sync==$needs and .provider.default_model==\"gpt-6-sol\" and [.provider.models[]|select(.default).name]==[\"gpt-6-sol\"]"
states configured configured installed installed
reapply
ok 200 PATCH "$key_path" '{"model":"gpt-6-sol"}'
body '.needs_sync==[]'
states installed installed installed installed

# A credential is not checked again: not by reading or changing other things.
jq -nc --arg c "$next" '{credential:$c,reason:"revoked later"}' | curl -fsS -H 'Content-Type: application/json' --data @- "$model/refuse"
requests=$(model_requests "$next")
ok 200 PATCH "$key_path" '{"description":"still usable","model":"gpt-6.3-astra"}'
ok 200 GET "$key_path"
test "$(model_requests "$next")" = "$requests"
refused 405 'method not allowed' POST "$key_path" '{}'

# No credential is in a response, the database dump or a log.
dc exec -T db pg_dump -U clawrium clawrium >"$tmp/backup"
dc logs --no-color server db >"$tmp/logs" 2>&1
for value in "$key" "$next" "$bad" "$file_first" "$file_next"; do
  for surface in "$seen" "$tmp/backup" "$tmp/logs"; do
    if grep -Fq -- "$value" "$surface"; then echo "a credential reached ${surface##*/}" >&2; exit 1; fi
  done
done

"$harness" release
held=
curl -fsS -H 'Content-Type: application/json' --data "$(jq -nc --arg c "$next" '{credential:$c}')" "$model/accept"
sql "DELETE FROM sandboxes WHERE identifier LIKE 'update-api-%'; DELETE FROM providers WHERE name LIKE 'update %'"
printf 'provider update API acceptance passed\n'
