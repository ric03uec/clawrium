#!/usr/bin/env bash
# #1177 HTTP acceptance, run inside an owned host-operations Compose project:
# removing a provider, the confirmation, the agents it leaves Failed, which
# sandboxes become Configured on the test host, and recovering an agent.
# Credentials are made up.
set -Eeuo pipefail
trap 'printf "VERIFY_PROVIDER_REMOVE_API_ERROR line=%s\n" "$LINENO" >&2' ERR
root=$(cd "$(dirname "$0")/.." && pwd)
: "${CLAWRIUM_HOSTOPS_URL:?}" "${CLAWRIUM_HOSTOPS_PROJECT:?}"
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
  body --argjson want "$expected" '[.sandboxes[]|select(.name|startswith("remove api "))]|
    [(.[]|select(.name=="remove api one")),(.[]|select(.name=="remove api two")),(.[]|select(.name=="remove api three")),(.[]|select(.name=="remove api four"))]
    |[.[].hosts[0].state]==$want'
  ok 200 GET /api/hosts/test-host
  body --argjson want "$expected" '.host.sandboxes as $all | [("one","two","three","four") as $n | $all[]|select(.identifier=="remove-api-"+$n).state]==$want'
}
agent_is() { # NAME STATE REASON DEFAULT
  ok 200 GET "/api/agents/$1"
  body --arg s "$2" --arg r "$3" --arg d "$4" '.agent|.state==$s and .state_reason==$r and .default_provider==$d'
}
# Exactly what is on the machine, and a search of it for a credential.
on_machine() {
  "$harness" exec sh -c 'grep -rFqs -- "$1" /home /etc /tmp /var/tmp /var/lib /var/log /usr/local /root' sh "$1"
}
absent_from_machine() {
  "$harness" exec sh -c '! grep -rFqs -- "$1" /home /etc /tmp /var/tmp /var/lib /var/log /usr/local /root' sh "$1"
}

key_path=/api/providers/remove%20key
for authentication in '' 'Cookie: clawrium_session=invalid'; do
  test "$(curl -s -o /dev/null -w '%{http_code}' -X DELETE ${authentication:+-H "$authentication"} --data '{}' "$base$key_path")" = 401
done

"$harness" acquire
held=1
key=sk-$(secret key); file=$("$harness" signin "$(secret file)")
ok 201 POST /api/providers "$(jq -nc --arg c "$key" '{name:"remove key",type:"codex-api-key",credential:$c,model:"gpt-6.3-astra"}')"
ok 201 POST /api/providers "$(jq -nc --arg c "$file" '{name:"remove sign-in",type:"codex-chatgpt",credential:$c,model:"gpt-6.3-astra"}')"
ok 201 POST /api/providers "$(jq -nc --arg c "$file" '{name:"remove spare",type:"codex-chatgpt",credential:$c,model:"gpt-6.3-astra"}')"
# "remove key" is the only provider of the first agent and the default of the
# second; the third's agent and the empty fourth sandbox do not have it.
for name in one two three four; do ok 201 POST /api/sandboxes "{\"name\":\"remove api $name\"}"; done
ok 201 POST /api/agents '{"name":"remove-api-first","type":"codex","sandbox":"remove-api-one","providers":["remove key"]}'
ok 201 POST /api/agents '{"name":"remove-api-second","type":"codex","sandbox":"remove-api-two","providers":["remove key","remove sign-in"]}'
ok 201 POST /api/agents '{"name":"remove-api-third","type":"codex","sandbox":"remove-api-three","providers":["remove sign-in"]}'
for name in one two three four; do apply install "remove-api-$name"; done
states installed installed installed installed
on_machine "$key"

# The operator is told the agents, their sandboxes and their hosts.
ok 200 GET "$key_path"
body '[.provider.agents[]|[.identifier,.sandbox,[.hosts[].name]]]==[["remove-api-first","remove api one",["test-host"]],["remove-api-second","remove api two",["test-host"]]]'
confirmed='{"confirm_name":"remove key","agents":["remove-api-first","remove-api-second"],"hosts":["test-host"]}'

# Rejections remove nothing. The last: another change while confirming.
refused 404 'provider not found' DELETE /api/providers/absent '{"confirm_name":"absent","agents":[],"hosts":[]}'
refused 400 'invalid provider request' DELETE "$key_path" '{"force":true}'
refused 409 'must match the provider name' DELETE "$key_path" '{"agents":["remove-api-first","remove-api-second"],"hosts":["test-host"]}'
refused 409 'hosts: test-host' DELETE "$key_path" '{"confirm_name":"remove key","agents":["remove-api-first","remove-api-second"],"hosts":[]}'
ok 200 PATCH /api/agents/remove-api-third '{"add_providers":["remove key"]}'
refused 409 'current agents: remove-api-first, remove-api-second, remove-api-third' DELETE "$key_path" "$confirmed"
ok 200 PATCH /api/agents/remove-api-third '{"remove_providers":["remove key"]}'
ok 200 GET "$key_path"
apply sync remove-api-three
states installed installed installed installed
"$harness" listing >"$tmp/machine"

# A provider no agent uses affects nothing else.
ok 200 DELETE /api/providers/remove%20spare '{"confirm_name":"remove spare","agents":[],"hosts":[]}'
body '.deleted and .needs_sync==[] and .provider.name=="remove spare" and .provider.agents==[]'
refused 404 'provider not found' GET /api/providers/remove%20spare
states installed installed installed installed
agent_is remove-api-third configured '' 'remove sign-in'

reason='provider remove key was removed'
sealed=$(sql "select encode(ciphertext,'hex') from provider_credentials where provider_name='remove key'")
test -n "$sealed"
ok 200 DELETE "$key_path" "$confirmed"
body --arg r "$reason" '.deleted and (.provider|.name=="remove key" and (has("credential")|not) and [.agents[]|[.state,.state_reason]]==[["failed",$r],["failed",$r]])'
body '.needs_sync==[{host:"test-host",command:"clawctl sandbox sync remove-api-one --host test-host"},{host:"test-host",command:"clawctl sandbox sync remove-api-two --host test-host"}]'
# The provider and the stored credential are gone.
refused 404 'provider not found' GET "$key_path"
refused 404 'provider not found' PATCH "$key_path" '{"description":"back"}'
refused 404 'provider not found' DELETE "$key_path" "$confirmed"
ok 200 GET /api/providers
body '[.providers[].name]|index("remove key")==null'
test "$(sql "select count(*) from provider_credentials where provider_name='remove key'")" = 0
dc exec -T db pg_dump -U clawrium clawrium >"$tmp/backup"
if grep -Fq -- "$sealed" "$tmp/backup"; then echo 'the removed credential is still in the database' >&2; exit 1; fi
# Each agent stays, is Failed and lists the provider as removed.
agent_is remove-api-first failed "$reason" 'remove key'
body '.agent.providers==[{name:"remove key",type:"codex-api-key",default:true,removed:true}]'
agent_is remove-api-second failed "$reason" 'remove key'
body '[.agent.providers[]|[.name,.removed]]==[["remove key",true],["remove sign-in",false]]'
agent_is remove-api-third configured '' 'remove sign-in'
ok 200 GET /api/sandboxes/remove-api-one
body --arg r "$reason" '[.sandbox.agents[]|[.state,.state_reason]]==[["failed",$r]]'
states configured configured installed installed
# Nothing changed on the machine; a sync leaves no removed credential on it.
"$harness" listing >"$tmp/machine-after"
diff -u "$tmp/machine" "$tmp/machine-after" >&2 || { echo 'the test host changed across a provider removal' >&2; false; }
on_machine "$key"
apply sync remove-api-one; apply sync remove-api-two
states installed installed installed installed
absent_from_machine "$key"
agent_is remove-api-first failed "$reason" 'remove key'

# A later provider of the same name is another one; the removed entry comes off
# first, and recovers the agent.
ok 201 POST /api/providers "$(jq -nc --arg c "$file" '{name:"remove key",type:"codex-chatgpt",credential:$c,model:"gpt-6.3-astra"}')"
body '.provider.agents==[]'
agent_is remove-api-first failed "$reason" 'remove key'
refused 409 'still lists the deleted provider' PATCH /api/agents/remove-api-first '{"add_providers":["remove key"]}'
refused 400 'cannot be the default' PATCH /api/agents/remove-api-second '{"default_provider":"remove key"}'
ok 200 PATCH /api/agents/remove-api-first '{"remove_providers":["remove key"]}'
body '.agent|.state=="created" and .state_reason=="it has no provider" and .default_provider=="" and .providers==[]'
ok 200 PATCH /api/agents/remove-api-second '{"remove_providers":["remove key"]}'
body '.agent|.state=="configured" and .state_reason=="" and .default_provider=="remove sign-in"'
states configured configured installed installed

# No credential is in a response or a log.
dc logs --no-color server db >"$tmp/logs" 2>&1
for value in "$key" "$file"; do
  for surface in "$seen" "$tmp/logs"; do
    if grep -Fq -- "$value" "$surface"; then echo "a credential reached ${surface##*/}" >&2; exit 1; fi
  done
done

"$harness" release
held=
sql "DELETE FROM sandboxes WHERE identifier LIKE 'remove-api-%'; DELETE FROM providers WHERE name LIKE 'remove %'"
printf 'provider removal API acceptance passed\n'
