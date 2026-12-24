#!/usr/bin/env bash
# #1173 and #1203 HTTP acceptance, run inside an owned host-operations Compose
# project: adding and reading providers of every type, their lists and default
# models, their rejections, and where a credential does and does not appear. Credentials are made up; the model service is the
# shared stand-in.
set -euo pipefail
trap 'status=$?; printf "VERIFY_PROVIDER_API_ERROR line=%s status=%s\n" "$LINENO" "$status" >&2' ERR
root=$(cd "$(dirname "$0")/.." && pwd)
: "${CLAWRIUM_HOSTOPS_URL:?}" "${CLAWRIUM_HOSTOPS_PROJECT:?}" "${CLAWRIUM_PROVIDER_TEST_BINARY:?}"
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
dc cp "$CLAWRIUM_PROVIDER_TEST_BINARY" db:/tmp/provider-kernel-tests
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
for request in 'GET /api/providers' 'GET /api/providers/anything' 'GET /api/provider-types' 'POST /api/providers' 'POST /api/provider-tests'; do
  test "$(curl -s -o /dev/null -w '%{http_code}' -X "${request% *}" "$base${request#* }")" = 401
  test "$(curl -s -o /dev/null -w '%{http_code}' -X "${request% *}" -H 'Cookie: clawrium_session=invalid' "$base${request#* }")" = 401
done

# shown FILTER...: the body matches, or it is printed.
shown() { jq -e "$@" "$tmp/body" >/dev/null || { echo "unexpected body: $(cat "$tmp/body")" >&2; return 1; }; }
# fetched CREDENTIAL: what the model service was asked with it.
fetched() {
  model_requests "$1" >"$tmp/asked"
  jq -r '.[] | (.host | split(".") | .[-2]) + " " + .path + (if .query == "" then "" else "?" + .query end)' "$tmp/asked"
}
asked() { # CREDENTIAL EXPECTED-LINES
  local got
  got=$(fetched "$1")
  test "$got" = "$2" || { printf 'model requests were:\n%s\nnot:\n%s\n' "$got" "$2" >&2; return 1; }
}
# test_credential TYPE CREDENTIAL-FILE: the first step of adding.
test_credential() {
  jq -nc --arg type "$1" --rawfile credential "$2" '{type:$type,credential:$credential}' >"$tmp/request"
  test "$(call POST /api/provider-tests "$tmp/request")" = 200 || { cat "$tmp/body" >&2; return 1; }
}
fixture() { # PATH CREDENTIAL [REASON]: controls the stand-in
  jq -nc --arg c "$2" --arg reason "${3:-}" '{credential:$c,reason:$reason}' | curl -fsS -H 'Content-Type: application/json' --data @- "$model/$1"
}
secret() { printf 'fixture-api-%s-%s' "$1" "$(od -An -N8 -tx1 /dev/urandom | tr -d ' \n')"; }

get /api/provider-types >/dev/null
shown '[.provider_types[]|[.type,.label,.credential]]==[["codex-chatgpt","Codex (ChatGPT sign-in)","file"],
  ["codex-api-key","Codex (API key)","api-key"],["openrouter-api-key","OpenRouter (API key)","api-key"],["claude-api-key","Claude (API key)","api-key"]]
  and all(.provider_types[]; has("models")|not)'
get /api/providers >/dev/null; shown '.providers==[]'

# What each service lists, unfiltered and in its order, and what is asked for it.
openai_list='["gpt-6.3-astra","gpt-6.1-sol","gpt-6-sol","gpt-6-luna","fixture-embedding"]'
openai_asked='openai /v1/models
openai /v1/models?after=gpt-6.1-sol
openai /v1/models?after=gpt-6-luna'
chatgpt_list='["gpt-6.3-astra","gpt-6-sol","gpt-6-luna","fixture-hidden"]'
chatgpt_asked='chatgpt /backend-api/codex/models?client_version=0.180.0'
openrouter_list='["fixture/alpha","fixture/beta:free","fixture/gamma","~fixture/latest","fixture/embedding"]'
openrouter_asked='openrouter /api/v1/key
openrouter /api/v1/models
openrouter /api/v1/models?offset=2
openrouter /api/v1/models?offset=4'
claude_list='["claude-fixture-opus","claude-fixture-sonnet","claude-fixture-haiku"]'
claude_asked='anthropic /v1/models?limit=1000
anthropic /v1/models?after_id=claude-fixture-sonnet&limit=1000'

"$root/scripts/test-host.sh" signin "$(secret refresh)" >"$tmp/auth.json"
file_secret=$(jq -r .tokens.refresh_token "$tmp/auth.json")
file_token=$(jq -r .tokens.access_token "$tmp/auth.json")
cp "$tmp/auth.json" "$tmp/uploaded.json"
key=sk-$(secret key); router=sk-or-$(secret key); claude=sk-ant-$(secret key)
printf '%s' "$key" >"$tmp/key"; printf '%s' "$router" >"$tmp/router"; printf '%s' "$claude" >"$tmp/claude"

# The two steps of adding: the list comes back, and adding does not fetch again.
# NAME TYPE CREDENTIAL-FILE SENT LIST ASKED PICK [JQ-FILTER]
two_steps() {
  test_credential "$2" "$3"
  shown --argjson list "$5" '.check.status=="valid" and .models==$list'
  asked "$4" "$6"
  get /api/providers >/dev/null; shown --arg n "$1" '[.providers[]|select(.name==$n)]==[]'
  test "$(add "$1" "$2" "$3" " + {model:\"$7\"}${8:-}")" = 201 || { cat "$tmp/body" >&2; return 1; }
  shown --arg n "$1" --arg t "$2" --arg m "$7" '.provider | .name==$n and .type==$t and .default_model==$m and .agents==[]
    and (.credential_changed_at|test("Z$")) and .check.status=="valid" and (has("credential")|not) and (has("models")|not)'
  asked "$4" "$6"
}
two_steps 'api sign-in' codex-chatgpt "$tmp/auth.json" "$file_token" "$chatgpt_list" "$chatgpt_asked" fixture-hidden ' + {description:"from a file",labels:{surface:"http"}}'
get /api/providers/api%20sign-in >/dev/null; shown '.provider | .description=="from a file" and .labels.surface=="http"'
# The server's copy is its own.
printf 'changed after upload\n' >"$tmp/auth.json"; rm "$tmp/auth.json"
two_steps api-key codex-api-key "$tmp/key" "$key" "$openai_list" "$openai_asked" gpt-6-sol
two_steps router openrouter-api-key "$tmp/router" "$router" "$openrouter_list" "$openrouter_asked" 'fixture/beta:free'
two_steps claude claude-api-key "$tmp/claude" "$claude" "$claude_list" "$claude_asked" claude-fixture-haiku
# Adding in one request fetches the list itself, once.
direct=sk-ant-$(secret direct); printf '%s' "$direct" >"$tmp/direct"
test "$(add 'claude direct' claude-api-key "$tmp/direct" ' + {model:"claude-fixture-opus"}')" = 201
asked "$direct" "$claude_asked"

# Rejections: each returns its reason and saves nothing.
picked=' + {model:"gpt-6-sol"}'
add api-key codex-api-key "$tmp/key" "$picked" >"$tmp/status"; refused 409 'a provider named "api-key" already exists'
add 'api sign-in' codex-chatgpt "$tmp/uploaded.json" "$picked" >"$tmp/status"; refused 409 'already exists'
add other claude "$tmp/key" "$picked" >"$tmp/status"; refused 400 'supported types: codex-chatgpt, codex-api-key, openrouter-api-key, claude-api-key'
add 'a/b' codex-api-key "$tmp/key" "$picked" >"$tmp/status"; refused 400 'must not contain /'
# A default cannot be left out, empty or a model the service does not list.
for given in '' ' + {model:""}' ' + {model:null}'; do
  add other codex-api-key "$tmp/key" "$given" >"$tmp/status"; refused 400 'it cannot be left out or cleared'
done
add other codex-api-key "$tmp/key" ' + {model:"gpt-unknown"}' >"$tmp/status"; refused 400 'does not list model "gpt-unknown"'
: >"$tmp/empty"
add other codex-chatgpt "$tmp/empty" "$picked" >"$tmp/status"; refused 400 'must not be empty'
add other openrouter-api-key "$tmp/empty" "$picked" >"$tmp/status"; refused 400 'API key is required'
printf '{"tokens":{}}' >"$tmp/no-sign-in"
add other codex-chatgpt "$tmp/no-sign-in" "$picked" >"$tmp/status"; refused 422 'the file has no ChatGPT sign-in'

# For every type: a rejected credential, then a list that cannot be fetched.
# TYPE CREDENTIAL-FILE SENT
rejections() {
  fixture refuse "$3" "stand-in: $3 is revoked"
  test_credential "$1" "$2"
  shown '.check.status=="refused" and (.check.detail|contains("answered 401: stand-in: [redacted] is revoked")) and .models==[]'
  add refused "$1" "$2" "$picked" >"$tmp/status"; refused 422 'was not accepted and nothing was saved: the model service answered 401: stand-in: [redacted] is revoked'
  fixture accept "$3"
  fixture unlist "$3" 'stand-in: the list is out'
  test_credential "$1" "$2"
  shown '.check.status=="could_not_test" and (.check.detail|contains("answered 503: stand-in: the list is out")) and .models==[]'
  add unlisted "$1" "$2" "$picked" >"$tmp/status"; refused 502 'the list of models could not be fetched and nothing was saved: the model service answered 503: stand-in: the list is out'
  fixture accept "$3"
}
for type in codex-api-key openrouter-api-key claude-api-key; do
  bad=sk-$(secret "bad-$type"); printf '%s' "$bad" >"$tmp/bad-$type"
  rejections "$type" "$tmp/bad-$type" "$bad"
  # OpenRouter's list is public: a refused key never reaches it.
  test "$type" != openrouter-api-key || test "$(fetched "$bad" | head -2)" = 'openrouter /api/v1/key
openrouter /api/v1/key'
done
"$root/scripts/test-host.sh" signin "$(secret bad-file)" >"$tmp/bad-file"
rejections codex-chatgpt "$tmp/bad-file" "$(jq -r .tokens.access_token "$tmp/bad-file")"
for name in refused unlisted other; do test "$(call GET "/api/providers/$name")" = 404; done
get /api/providers >/dev/null
shown '[.providers[].name]|sort==["api sign-in","api-key","claude","claude direct","router"]'
test "$(dc exec -T db psql -U clawrium -d clawrium -Atc 'select count(*) from provider_credentials')" = 5

# An OpenRouter or Claude provider is changed, given a new key and removed as a
# Codex one is. No agent can hold one yet, so no host is named.
for row in "router openrouter-api-key openrouter /api/v1/key|fixture/gamma" "claude claude-api-key anthropic /v1/models?limit=1|claude-fixture-sonnet"; do
  read -r name type check <<<"${row%|*}"
  get "/api/providers/$name" >"$tmp/added"
  jq -nc --arg m "${row#*|}" '{model:$m,description:"changed",labels:{surface:"http"}}' >"$tmp/request"
  test "$(call PATCH "/api/providers/$name" "$tmp/request")" = 200
  shown --arg m "${row#*|}" '.needs_sync==[] and (.provider|.default_model==$m and .description=="changed" and .labels.surface=="http")'
  printf '{"model":""}' >"$tmp/request"; test "$(call PATCH "/api/providers/$name" "$tmp/request")" = 400
  shown '.error|contains("cannot be left out or cleared")'
  bad=sk-$(secret "bad-replacement"); fixture refuse "$bad" 'stand-in: revoked'
  jq -nc --arg c "$bad" '{credential:$c}' >"$tmp/request"; test "$(call PATCH "/api/providers/$name" "$tmp/request")" = 422
  shown '.error|contains("answered 401: stand-in: revoked; the previous credential stays in use")'
  next=sk-$(secret "next-$name"); printf '%s' "$next" >"$tmp/next-$name"
  jq -nc --arg c "$next" '{credential:$c}' >"$tmp/request"; test "$(call PATCH "/api/providers/$name" "$tmp/request")" = 200
  shown --slurpfile added "$tmp/added" '.needs_sync==[] and (.provider|.credential_changed_at > $added[0].provider.credential_changed_at and (has("check")|not))'
  asked "$next" "$check"
  # The connection test reads the whole list with the stored key.
  test "$(call POST "/api/providers/$name/check")" = 200
  shown '.provider.check|.status=="valid" and (.detail|contains("is available to it"))'
done
jq -nc '{confirm_name:"claude direct",agents:[],hosts:[]}' >"$tmp/request"
test "$(call DELETE /api/providers/claude%20direct "$tmp/request")" = 200
shown '.deleted and .needs_sync==[]'
test "$(call GET /api/providers/claude%20direct)" = 404
test "$(dc exec -T db psql -U clawrium -d clawrium -Atc "select count(*) from provider_credentials where provider_name='claude direct'")" = 0

# A name with a format character is accepted and returned as it is.
printf -v bidi 'bidi\xe2\x80\xaegpj'
test "$(add "$bidi" codex-api-key "$tmp/key" "$picked")" = 201
shown --arg n "$bidi" '.provider.name==$n'
jq -nc --arg n "$bidi" '{confirm_name:$n,agents:[],hosts:[]}' >"$tmp/request"
test "$(call DELETE "/api/providers/$(jq -rn --arg n "$bidi" '$n|@uri')" "$tmp/request")" = 200

# Once added, a credential is not checked again, and no list is fetched again.
jq -nc --arg c "$key" '{credential:$c,reason:"revoked later"}' | curl -fsS -H 'Content-Type: application/json' --data @- "$model/refuse"
requests_before=$(model_requests "$key" | jq length)
get /api/providers/api-key >"$tmp/key-record"
get '/api/providers/api%20sign-in' >"$tmp/file-record"
jq -e '.provider.agents==[]' "$tmp/file-record" >/dev/null
test "$(model_requests "$key" | jq length)" = "$requests_before"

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
for stored in 'api sign-in:uploaded.json' 'api-key:key' 'router:next-router' 'claude:next-claude'; do
  name=${stored%:*}
  dc exec -T db psql -U clawrium -d clawrium -Atc "select encode(ciphertext,'base64') from provider_credentials where provider_name='$name'" | base64 -d >"$tmp/ciphertext"
  test -s "$tmp/ciphertext"
  CLAWRIUM_PROVIDER_TEST_KEY_FILE="$tmp/installation.key" CLAWRIUM_PROVIDER_TEST_CIPHER_FILE="$tmp/ciphertext" \
    CLAWRIUM_PROVIDER_TEST_NAME="$name" CLAWRIUM_PROVIDER_TEST_EXPECTED_FILE="$tmp/${stored#*:}" \
    "$CLAWRIUM_PROVIDER_TEST_BINARY" -test.run '^TestRuntimeStoredProviderCredential$' -test.count=1
done

# No credential, plain or encoded, is in a response, the backup or a log.
dc logs --no-color server db >"$tmp/logs" 2>&1
for secret in "$key" "$router" "$claude" "$direct" "$file_secret" "$file_token" \
  "$(cat "$tmp/bad-codex-api-key")" "$(cat "$tmp/bad-openrouter-api-key")" "$(cat "$tmp/next-router")" "$(cat "$tmp/next-claude")"; do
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
