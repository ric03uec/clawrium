#!/usr/bin/env bash
# #1173 HTTP acceptance, run inside an owned host-operations Compose project:
# adding and reading Codex providers, their rejections, and where a credential
# does and does not appear. Credentials are made up; the model service is the
# shared stand-in.
set -euo pipefail
trap 'status=$?; printf "VERIFY_PROVIDER_API_ERROR line=%s status=%s\n" "$LINENO" "$status" >&2' ERR
root=$(cd "$(dirname "$0")/.." && pwd)
: "${CLAWRIUM_HOSTOPS_URL:?}" "${CLAWRIUM_HOSTOPS_PROJECT:?}"
tmp=$(mktemp -d); trap 'rm -rf "$tmp"' EXIT
umask 077
base=$CLAWRIUM_HOSTOPS_URL; cookie=$tmp/cookie; seen=$tmp/responses
compose=(docker compose -p "$CLAWRIUM_HOSTOPS_PROJECT" -f "$root/build/docker-compose.yml" -f "$root/build/docker-compose.test.yml" -f "$root/build/docker-compose.host-operations.yml")
test -z "${CLAWRIUM_VERIFIER_IMAGE:-}" || compose+=(-f "$root/build/docker-compose.verifier.yml")
test -z "${CLAWRIUM_HOSTOPS_COMPOSE_OVERRIDE:-}" || compose+=(-f "$CLAWRIUM_HOSTOPS_COMPOSE_OVERRIDE")
compose+=(--env-file /dev/null)
dc() { "${compose[@]}" "$@"; }
model=$("$root/scripts/test-host.sh" model-url)

# Kernel contracts against a real database, in their own database.
dc exec -T db createdb -U clawrium clawrium_provider_contracts
CGO_ENABLED=0 go test -c -o "$tmp/provider-kernel-tests" ./backend/kernel/apps/providers
chmod 755 "$tmp/provider-kernel-tests"
dc cp "$tmp/provider-kernel-tests" db:/tmp/provider-kernel-tests
dc exec -T -e CLAWRIUM_PROVIDER_TEST_DATABASE_URL='postgres://clawrium:clawrium@127.0.0.1:5432/clawrium_provider_contracts?sslmode=disable' db /tmp/provider-kernel-tests -test.run '^TestPostgresProviders$' -test.count=1

curl -fsS -c "$cookie" -H 'Content-Type: application/json' --data '{"username":"admin","password":"isolated-operations-password"}' "$base/api/auth/sign-in" >/dev/null
# Every response body is kept, to check at the end that none holds a credential.
call() { # METHOD PATH [BODY-FILE]; prints the status, leaves the body in $tmp/body
  local data=()
  test -z "${3:-}" || data=(-H 'Content-Type: application/json' --data-binary "@$3")
  curl -sS -o "$tmp/body" -w '%{http_code}' -b "$cookie" -X "$1" "${data[@]}" "$base$2"
  cat "$tmp/body" >>"$seen"
}
get() { test "$(call GET "$1")" = 200; cat "$tmp/body"; }
# add NAME TYPE CREDENTIAL-FILE [JQ-FILTER]
add() {
  jq -nc --arg name "$1" --arg type "$2" --rawfile credential "$3" "{name:\$name,type:\$type,credential:\$credential}${4:-}" >"$tmp/request"
  call POST /api/providers "$tmp/request"
}
refused() { # STATUS REASON
  test "$(cat "$tmp/status")" = "$1"
  jq -e --arg reason "$2" '.error|contains($reason)' "$tmp/body" >/dev/null
}
model_requests() { curl -fsS "$model/requests" | jq -c --arg c "$1" '[.requests[]|select(.credential==$c)]'; }

# Without a session every request is rejected.
for request in 'GET /api/providers' 'GET /api/providers/anything' 'GET /api/provider-types' 'POST /api/providers'; do
  test "$(curl -s -o /dev/null -w '%{http_code}' -X "${request% *}" "$base${request#* }")" = 401
  test "$(curl -s -o /dev/null -w '%{http_code}' -X "${request% *}" -H 'Cookie: clawrium_session=invalid' "$base${request#* }")" = 401
done

get /api/provider-types | jq -e '[.provider_types[].type]==["codex-chatgpt","codex-api-key"]
  and all(.provider_types[]; ([.models[]|select(.default)]|length)==1
    and all(.models[]; (.name|length>0) and .context_window>0 and .max_output_tokens>0 and (.thinking_modes|length>0)))' >/dev/null
get /api/providers | jq -e '.providers==[]' >/dev/null

# A ChatGPT sign-in file is accepted as uploaded, without a request.
file_secret=fixture-api-refresh-$(od -An -N8 -tx1 /dev/urandom | tr -d ' \n')
printf '{"tokens":{"refresh_token":"%s"}}\n' "$file_secret" >"$tmp/auth.json"
cp "$tmp/auth.json" "$tmp/uploaded.json"
requests_before=$(curl -fsS "$model/requests" | jq '.requests|length')
test "$(add 'api sign-in' codex-chatgpt "$tmp/auth.json" ' + {description:"from a file",labels:{surface:"http"}}')" = 201
jq -e '.provider | .name=="api sign-in" and .type=="codex-chatgpt" and .description=="from a file" and .labels.surface=="http"
  and .default_model=="gpt-6.3-astra" and (.credential_changed_at|test("Z$")) and .agents==[] and (.models|length>1)
  and ([.models[]|select(.default).name]==["gpt-6.3-astra"]) and (has("credential")|not)' "$tmp/body" >/dev/null
test "$(curl -fsS "$model/requests" | jq '.requests|length')" = "$requests_before"
# The server's copy is its own.
printf 'changed after upload\n' >"$tmp/auth.json"; rm "$tmp/auth.json"

# An API key is validated with a request to the service before it is added.
key=sk-fixture-api-$(od -An -N8 -tx1 /dev/urandom | tr -d ' \n')
printf '%s' "$key" >"$tmp/key"
test "$(add api-key codex-api-key "$tmp/key" ' + {model:"gpt-6-sol"}')" = 201
jq -e '.provider | .default_model=="gpt-6-sol" and ([.models[]|select(.default).name]==["gpt-6-sol"])' "$tmp/body" >/dev/null
model_requests "$key" | jq -e 'length==1 and .[0].method=="GET" and .[0].host=="api.openai.com" and .[0].path=="/v1/models"' >/dev/null

# Rejections: each returns its reason and saves nothing.
add api-key codex-api-key "$tmp/key" >"$tmp/status"; refused 409 'a provider named "api-key" already exists'
add 'api sign-in' codex-chatgpt "$tmp/uploaded.json" >"$tmp/status"; refused 409 'already exists'
add other claude-api-key "$tmp/key" >"$tmp/status"; refused 400 'supported types: codex-chatgpt, codex-api-key'
add other codex-api-key "$tmp/key" ' + {model:"gpt-unknown"}' >"$tmp/status"; refused 400 'does not offer model'
add 'a/b' codex-api-key "$tmp/key" >"$tmp/status"; refused 400 'must not contain /'
: >"$tmp/empty"
add other codex-chatgpt "$tmp/empty" >"$tmp/status"; refused 400 'must not be empty'
add other codex-api-key "$tmp/empty" >"$tmp/status"; refused 400 'API key is required'
bad_key=sk-fixture-bad-$(od -An -N8 -tx1 /dev/urandom | tr -d ' \n')
printf '%s' "$bad_key" >"$tmp/bad-key"
jq -nc --arg c "$bad_key" '{credential:$c,reason:("fixture: key " + $c + " is revoked")}' |
  curl -fsS -H 'Content-Type: application/json' --data @- "$model/refuse"
add refused-key codex-api-key "$tmp/bad-key" >"$tmp/status"; refused 422 'is revoked'
model_requests "$bad_key" | jq -e 'length==1 and (.[0].accepted|not)' >/dev/null
test "$(call GET /api/providers/refused-key)" = 404
test "$(call GET /api/providers/other)" = 404
get /api/providers | jq -e '[.providers[].name]|sort==["api sign-in","api-key"]' >/dev/null

# Once added, a credential is not checked again.
jq -nc --arg c "$key" '{credential:$c,reason:"revoked later"}' | curl -fsS -H 'Content-Type: application/json' --data @- "$model/refuse"
get /api/providers/api-key >"$tmp/key-record"
get '/api/providers/api%20sign-in' >"$tmp/file-record"
jq -e '.provider.agents==[]' "$tmp/file-record" >/dev/null
model_requests "$key" | jq -e 'length==1' >/dev/null

# The database and its backup hold no credential in plain form, and both
# providers and credentials survive a restart of the stack.
dc exec -T db pg_dump -U clawrium clawrium >"$tmp/backup"
grep -q 'provider_credentials' "$tmp/backup"
dc stop server db >/dev/null 2>&1
dc up -d --no-deps --wait db >/dev/null 2>&1
dc up -d --no-deps --wait server >/dev/null 2>&1
get /api/providers/api-key | cmp - "$tmp/key-record"
get '/api/providers/api%20sign-in' | cmp - "$tmp/file-record"
dc exec -T server cat /var/lib/clawrium/key/encryption.key >"$tmp/installation.key"
for stored in 'api sign-in:uploaded.json' 'api-key:key'; do
  name=${stored%:*}
  dc exec -T db psql -U clawrium -d clawrium -Atc "select encode(ciphertext,'base64') from provider_credentials where provider_name='$name'" | base64 -d >"$tmp/ciphertext"
  test -s "$tmp/ciphertext"
  CLAWRIUM_PROVIDER_TEST_KEY_FILE="$tmp/installation.key" CLAWRIUM_PROVIDER_TEST_CIPHER_FILE="$tmp/ciphertext" \
    CLAWRIUM_PROVIDER_TEST_NAME="$name" CLAWRIUM_PROVIDER_TEST_EXPECTED_FILE="$tmp/${stored#*:}" \
    "$tmp/provider-kernel-tests" -test.run '^TestRuntimeStoredProviderCredential$' -test.count=1
done

# No credential, plain or encoded, is in a response, the backup or a log.
dc logs --no-color server db >"$tmp/logs" 2>&1
for secret in "$key" "$bad_key" "$file_secret"; do
  for form in "$secret" "$(printf '%s' "$secret" | base64 -w0)" "$(printf '%s' "$secret" | od -An -tx1 | tr -d ' \n')"; do
    for surface in "$seen" "$tmp/backup" "$tmp/logs"; do
      if grep -Fq -- "$form" "$surface"; then
        echo "a credential reached ${surface##*/}" >&2
        exit 1
      fi
    done
  done
done
curl -fsS -H 'Content-Type: application/json' --data "$(jq -nc --arg c "$key" '{credential:$c}')" "$model/accept"
printf 'provider API acceptance passed\n'
