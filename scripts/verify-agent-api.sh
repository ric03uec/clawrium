#!/usr/bin/env bash
# #1174 HTTP acceptance, run inside an owned host-operations Compose project:
# creating Codex agents in sandboxes, giving and taking their providers, their
# rejections, and the sandbox becoming Configured on the test host. Then #1175:
# changing and deleting agents, and sandboxes with agents. Credentials
# are made up; the model service is the shared stand-in. The same actions are
# read back from the recorded activity (#1213).
set -Eeuo pipefail
trap 'printf "VERIFY_AGENT_API_ERROR line=%s\n" "$LINENO" >&2' ERR
root=$(cd "$(dirname "$0")/.." && pwd)
: "${CLAWRIUM_HOSTOPS_URL:?}" "${CLAWRIUM_HOSTOPS_PROJECT:?}" "${CLAWRIUM_AGENT_TEST_BINARY:?}" "${CLAWRIUM_SERVER_TEST_BINARY:?}" "${CLAWRIUM_ACTIVITY_TEST_BINARY:?}" "${CLAWRIUM_OPERATIONS_TEST_BINARY:?}"
tmp=$(mktemp -d); held=
finish() {
  local status=$?
  test -z "$held" || "$harness" release || status=1
  rm -rf "$tmp"
  exit "$status"
}
trap finish EXIT
harness=$root/scripts/test-host.sh
base=$CLAWRIUM_HOSTOPS_URL; cookie=$tmp/cookie
compose=(docker compose -p "$CLAWRIUM_HOSTOPS_PROJECT" -f "$root/build/docker-compose.yml" -f "$root/build/docker-compose.test.yml" -f "$root/build/docker-compose.host-operations.yml")
test -z "${CLAWRIUM_VERIFIER_IMAGE:-}" || compose+=(-f "$root/build/docker-compose.verifier.yml")
test -z "${CLAWRIUM_HOSTOPS_COMPOSE_OVERRIDE:-}" || compose+=(-f "$CLAWRIUM_HOSTOPS_COMPOSE_OVERRIDE")
compose+=(--env-file /dev/null)
dc() { "${compose[@]}" "$@"; }
sql() { dc exec -T db psql -v ON_ERROR_STOP=1 -U clawrium -d clawrium -Atqc "$1"; }

# Kernel contracts against a real database, in their own database.
dc exec -T db createdb -U clawrium clawrium_agent_contracts
dc cp "$CLAWRIUM_AGENT_TEST_BINARY" db:/tmp/agent-kernel-tests
dc exec -T -e CLAWRIUM_AGENT_TEST_DATABASE_URL='postgres://clawrium:clawrium@127.0.0.1:5432/clawrium_agent_contracts?sslmode=disable' db /tmp/agent-kernel-tests -test.run '^TestPostgresAgents$' -test.count=1

# The database's own refusals, and the upgrade of one with Codex records.
dc exec -T db createdb -U clawrium clawrium_compatibility_contracts
dc cp "$CLAWRIUM_SERVER_TEST_BINARY" db:/tmp/server-kernel-tests
dc exec -T -e CLAWRIUM_COMPATIBILITY_TEST_DATABASE_URL='postgres://clawrium:clawrium@127.0.0.1:5432/clawrium_compatibility_contracts?sslmode=disable' db /tmp/server-kernel-tests -test.run '^TestPostgresCompatibility$' -test.count=1 -test.v

# #1213: the upgrade to the activity table, and the records each change writes.
# The records run in the server's container, which can make host keys.
dc exec -T db createdb -U clawrium clawrium_activity_upgrade
dc exec -T -e CLAWRIUM_ACTIVITY_UPGRADE_DATABASE_URL='postgres://clawrium:clawrium@127.0.0.1:5432/clawrium_activity_upgrade?sslmode=disable' db /tmp/server-kernel-tests -test.run '^TestPostgresActivityUpgrade$' -test.count=1
dc exec -T db createdb -U clawrium clawrium_activity_contracts
dc cp "$CLAWRIUM_ACTIVITY_TEST_BINARY" server:/tmp/activity-kernel-tests
dc exec -T -e CLAWRIUM_ACTIVITY_TEST_DATABASE_URL='postgres://clawrium:clawrium@db:5432/clawrium_activity_contracts?sslmode=disable' server /tmp/activity-kernel-tests -test.run '^TestPostgresActivity$' -test.count=1
dc exec -T db createdb -U clawrium clawrium_address_contracts
dc cp "$CLAWRIUM_OPERATIONS_TEST_BINARY" server:/tmp/operations-kernel-tests
dc exec -T -e CLAWRIUM_ADDRESS_TEST_DATABASE_URL='postgres://clawrium:clawrium@db:5432/clawrium_address_contracts?sslmode=disable' server /tmp/operations-kernel-tests -test.run '^TestPostgresAddressChangeRecord$' -test.count=1

curl -fsS -c "$cookie" -H 'Content-Type: application/json' --data '{"username":"admin","password":"isolated-operations-password"}' "$base/api/auth/sign-in" >/dev/null
call() { # METHOD PATH [JSON]; prints the status, leaves the body in $tmp/body
  local data=()
  test -z "${3:-}" || data=(-H 'Content-Type: application/json' --data "$3")
  curl -sS -o "$tmp/body" -w '%{http_code}' -b "$cookie" -X "$1" "${data[@]}" "$base$2"
}
ok() { local status; status=$(call "$2" "$3" "${4:-}"); test "$status" = "$1" || { echo "$2 $3: $status $(cat "$tmp/body")" >&2; return 1; }; }
refused() { # STATUS REASON METHOD PATH [JSON]
  local status reason=$2
  status=$(call "$3" "$4" "${5:-}")
  test "$status" = "$1" && jq -e --arg reason "$reason" '.error|contains($reason)' "$tmp/body" >/dev/null ||
    { echo "$3 $4: expected $1 $reason, got $status $(cat "$tmp/body")" >&2; return 1; }
}
body() { jq -e "$@" "$tmp/body" >/dev/null || { echo "unexpected body: $(cat "$tmp/body")" >&2; return 1; }; }
# The newest record's ID, and what has been recorded since one, oldest first.
newest() { ok 200 GET '/api/activity?size=1' && jq -r '.activity[0].id // 0' "$tmp/body"; }
recorded() { # ID [[type,name,what happened,result]...]
  ok 200 GET '/api/activity?size=50'
  body --argjson since "$1" --argjson want "$2" '[.activity[]|select(.id>$since)|[.type,.name,.summary,.result]]|reverse==$want'
}

# Without a session every request is rejected.
for request in 'GET /api/agents' 'GET /api/agents/anything' 'GET /api/agent-types' 'POST /api/agents' 'PATCH /api/agents/anything' 'GET /api/activity'; do
  test "$(curl -s -o /dev/null -w '%{http_code}' -X "${request% *}" "$base${request#* }")" = 401
  test "$(curl -s -o /dev/null -w '%{http_code}' -X "${request% *}" -H 'Cookie: clawrium_session=invalid' "$base${request#* }")" = 401
done
ok 200 GET /api/agent-types
body '[.agent_types[]|[.type,.label,.provider_types]]==[["codex","Codex",["codex-api-key","codex-chatgpt"]],
  ["pi","Pi",["claude-api-key","codex-api-key","openrouter-api-key"]],["claude-code","Claude Code",["claude-api-key"]]] and (.agent_types[0].default_version|test("^[0-9.]+$"))
  and [.agent_types[1,2].default_version]==["1.11.0","2.1.352"] and ([.agent_types[]|has("creatable")]|any|not)'
version=$(jq -r '.agent_types[0].default_version' "$tmp/body")
# No route changes what is accepted.
for method in POST PUT PATCH DELETE; do
  refused 405 'method not allowed' "$method" /api/agent-types '{}'
  refused 405 'method not allowed' "$method" /api/activity '{}'
done
refused 400 'page must be one whole number, 1 or more' GET '/api/activity?page=0'
refused 400 'size must be one whole number from 1 to 50' GET '/api/activity?size=51'

"$harness" acquire
held=1
# Enrolling the test host over HTTP was recorded.
ok 200 GET '/api/activity?size=50'
body '[.activity[]|select(.type=="host" and .name=="test-host" and .result=="succeeded" and .exists)|.summary]|any(startswith("Initialized"))'
since=$(newest)
for name in 'agent api one' 'agent api two'; do
  ok 201 POST /api/sandboxes "{\"name\":\"$name\"}"
  body '.sandbox.agents==[]'
done
# The sandbox is Installed on the test host; only its state is changed here.
apply() {
  local operation status=running
  ok 202 POST "/api/sandboxes/agent-api-one/$1" '{"host":"test-host"}'
  operation=$(jq -er .operation.id "$tmp/body")
  for _ in $(seq 1 300); do
    ok 200 GET '/api/sandboxes/agent-api-one/logs?host=test-host'
    status=$(jq -r --arg op "$operation" '.operations[]|select(.id==$op)|.status' "$tmp/body")
    test "$status" = running || break
    sleep 0.2
  done
  test "$status" = succeeded
  pair installed
}
pair() {
  ok 200 GET /api/sandboxes/agent-api-one
  body --arg state "$1" '[.sandbox.hosts[]|select(.name=="test-host").state]==[$state]'
}
recorded "$since" '[["sandbox","agent api one","Created","succeeded"],["sandbox","agent api two","Created","succeeded"]]'
since=$(newest)
apply install
recorded "$since" '[["sandbox","agent api one","Installed on test-host","succeeded"]]'
body '.activity[0]|.log and .exists and .host=="test-host" and .reference=="agent-api-one" and .operation_id!="" and (has("reason")|not)'

# A credential the model service turns away: recorded as failed with its
# reason, and the credential is in neither the reply nor the database.
secret=sk-$(od -An -N12 -tx1 /dev/urandom | tr -d ' \n')
jq -nc --arg c "$secret" '{credential:$c,reason:("key "+$c+" was turned away")}' | curl -fsS --data @- "$("$harness" model-url)/refuse" >/dev/null
since=$(newest)
# Testing details that are not saved records nothing, even when refused.
ok 200 POST /api/provider-tests "$(jq -nc --arg c "$secret" '{type:"codex-api-key",credential:$c}')"
body --arg c "$secret" '.check.status=="refused" and (tostring|contains($c)|not)'
recorded "$since" '[]'
status=$(call POST /api/providers "$(jq -nc --arg c "$secret" '{name:"agent turned away",type:"codex-api-key",credential:$c,model:"gpt-6.3-astra"}')")
test "$status" = 422 || { echo "refused credential: $status" >&2; exit 1; }
recorded "$since" '[["provider","agent turned away","Created","failed"]]'
body --arg c "$secret" '(.activity[0]|.reason|contains("was turned away")) and (.activity[0].exists|not) and (tostring|contains($c)|not)'
sql 'SELECT * FROM activity' >"$tmp/rows"
grep -Fq 'was turned away' "$tmp/rows"
if grep -Fq -- "$secret" "$tmp/rows"; then echo 'a credential is in the activity table' >&2; exit 1; fi
since=$(newest)

for name in 'api sign-in' api-key spare; do
  type=codex-api-key; credential=sk-fixture-agent-api-$(od -An -N8 -tx1 /dev/urandom | tr -d ' \n')
  if test "$name" = 'api sign-in'; then type=codex-chatgpt; credential=$("$harness" signin agent-api); fi
  ok 201 POST /api/providers "$(jq -nc --arg n "agent $name" --arg t "$type" --arg c "$credential" '{name:$n,type:$t,credential:$c,model:"gpt-6.3-astra"}')"
done

recorded "$since" '[["provider","agent api sign-in","Created","succeeded"],["provider","agent api-key","Created","succeeded"],["provider","agent spare","Created","succeeded"]]'
since=$(newest)

# A name and a sandbox are enough; no host is named. No provider: Created, warned.
machine=$("$harness" exec sh -c 'getent passwd; ls -A /home; ls /etc/sudoers.d' | sha256sum)
ok 201 POST /api/agents '{"name":"Api Reviewer","type":"codex","sandbox":"agent api one","description":"over HTTP"}'
body --arg v "$version" '.agent | .name=="Api Reviewer" and .identifier=="api-reviewer" and .type=="codex" and .version==$v
  and .state=="created" and .state_reason=="it has no provider" and .default_provider=="" and .providers==[] and .description=="over HTTP"
  and .sandbox=={name:"agent api one",identifier:"agent-api-one"} and ([.hosts[]|{name,state}]==[{name:"test-host",state:"configured"}])'
pair configured
recorded "$since" '[["agent","Api Reviewer","Created","succeeded"]]'

# Refusals, reads, signing in and signing out record nothing.
since=$(newest)
curl -fsS -c "$tmp/other-cookie" -H 'Content-Type: application/json' --data '{"username":"admin","password":"isolated-operations-password"}' "$base/api/auth/sign-in" >/dev/null
curl -fsS -b "$tmp/other-cookie" -X POST "$base/api/auth/logout" >/dev/null
refused 409 'already has a Codex agent' POST /api/agents '{"name":"second","type":"codex","sandbox":"agent-api-one"}'
refused 409 'already exists' POST /api/agents '{"name":"Api Reviewer","type":"codex","sandbox":"agent-api-two"}'
refused 400 'supported types: codex, pi, claude-code' POST /api/agents '{"name":"other","type":"claude","sandbox":"agent-api-two"}'
refused 404 'sandbox not found' POST /api/agents '{"name":"other","type":"codex","sandbox":"absent"}'
refused 400 'a sandbox is required' POST /api/agents '{"name":"other","type":"codex"}'
refused 400 'invalid agent request' POST /api/agents '{"name":"other","type":"codex","sandbox":"agent-api-two","host":"test-host"}'
refused 404 'provider "absent" not found' POST /api/agents '{"name":"other","type":"codex","sandbox":"agent-api-two","providers":["absent"]}'
refused 400 'is not one of' POST /api/agents '{"name":"other","type":"codex","sandbox":"agent-api-two","default_provider":"agent api-key"}'
ok 200 GET /api/agents
body '[.agents[].name]==["Api Reviewer"]'
recorded "$since" '[]'

# With providers it is Configured; the first given is the default unless named.
ok 201 POST /api/agents '{"name":"api second","type":"codex","sandbox":"agent-api-two","version":"0.1.0","providers":["agent api-key","agent api sign-in"]}'
body '.agent | .state=="configured" and .state_reason=="" and .version=="0.1.0" and .default_provider=="agent api-key"
  and [.providers[]|[.name,.type,.default]]==[["agent api-key","codex-api-key",true],["agent api sign-in","codex-chatgpt",false]] and .hosts==[]'

# Every change to an agent's providers or default makes the sandbox Configured.
apply sync
patch() { ok 200 PATCH /api/agents/api-reviewer "$1"; }
patch '{"add_providers":["agent api-key","agent api sign-in","agent spare"]}'
body '.agent | .state=="configured" and .default_provider=="agent api-key" and (.providers|length)==3'
pair configured
apply sync
patch '{"default_provider":"agent api sign-in"}'
body '.agent | .default_provider=="agent api sign-in" and [.providers[]|select(.default).name]==["agent api sign-in"]'
pair configured
apply sync
refused 409 'already has provider' PATCH /api/agents/api-reviewer '{"add_providers":["agent spare"]}'
refused 404 'provider "absent" not found' PATCH /api/agents/api-reviewer '{"add_providers":["absent"]}'
refused 404 'does not have provider' PATCH /api/agents/api-reviewer '{"remove_providers":["absent"]}'
refused 400 'cannot be moved to another sandbox' PATCH /api/agents/api-reviewer '{"sandbox":"agent-api-two"}'
refused 400 'identifier cannot be changed' PATCH /api/agents/api-reviewer '{"identifier":"other"}'
refused 404 'agent not found' PATCH /api/agents/absent '{"default_provider":"agent spare"}'
pair installed
# The default is taken off and the next one takes over.
patch '{"remove_providers":["agent api sign-in"]}'
body '.agent.default_provider=="agent spare" and (.agent.providers|length)==2'
pair configured
apply sync
patch '{"remove_providers":["agent spare","agent api-key"]}'
body '.agent | .state=="created" and .state_reason=="it has no provider" and .default_provider=="" and .providers==[]'
pair configured

# A provider of a type Codex does not accept.
ok 201 POST /api/providers '{"name":"agent router","type":"openrouter-api-key","credential":"sk-fixture-agent-router","model":"fixture/alpha"}'
reason='provider "agent router" is of type openrouter-api-key, which a codex agent does not accept; accepted provider types: codex-api-key, codex-chatgpt'
refused 422 "$reason" PATCH /api/agents/api-reviewer '{"add_providers":["agent router"]}'
ok 200 GET /api/providers/agent%20router
body '.provider|.type=="openrouter-api-key" and .default_model=="fixture/alpha" and .agents==[]'
ok 200 DELETE /api/providers/agent%20router '{"confirm_name":"agent router","agents":[],"hosts":[]}'
patch '{"add_providers":["agent api-key"]}'

# Shown with its state wherever it is: list, detail, sandbox and provider.
ok 200 GET /api/agents
body '[.agents[]|[.name,.type,.state,.default_provider,.sandbox.name,[.hosts[].state]]]
  ==[["Api Reviewer","codex","configured","agent api-key","agent api one",["configured"]],["api second","codex","configured","agent api-key","agent api two",[]]]'
ok 200 GET '/api/agents?sandbox=agent%20api%20two'
body '[.agents[].name]==["api second"]'
ok 200 GET '/api/agents/Api%20Reviewer'
body '.agent.identifier=="api-reviewer"'
ok 200 GET /api/sandboxes/agent-api-one
body '[.sandbox.agents[]|[.name,.identifier,.type,.state,.state_reason,.default_provider]]==[["Api Reviewer","api-reviewer","codex","configured","","agent api-key"]]'
ok 200 GET /api/providers/agent%20api-key
body '[.provider.agents[]|[.name,.sandbox,.state]]==[["Api Reviewer","agent api one","configured"],["api second","agent api two","configured"]]'
# A renamed sandbox keeps its agent.
ok 200 PUT /api/sandboxes/agent-api-two '{"name":"agent api two renamed"}'
ok 200 GET '/api/agents/api-second'
body '.agent.sandbox=={name:"agent api two renamed",identifier:"agent-api-two"}'
# Nothing has changed on the machine.
test "$("$harness" exec sh -c 'getent passwd; ls -A /home; ls /etc/sudoers.d' | sha256sum)" = "$machine"

# #1175: an operator changes or deletes an agent.
for request in 'PATCH /api/agents/api-reviewer' 'DELETE /api/agents/api-reviewer'; do
  test "$(curl -s -o /dev/null -w '%{http_code}' -X "${request% *}" "$base${request#* }")" = 401
  test "$(curl -s -o /dev/null -w '%{http_code}' -X "${request% *}" -H 'Cookie: clawrium_session=invalid' "$base${request#* }")" = 401
done
needs='[{host:"test-host",command:"clawctl sandbox sync agent-api-one --host test-host"}]'
apply sync

# A rename or a description changes nothing on any host.
since=$(newest)
patch '{"name":"Api Renamed","description":"renamed over HTTP"}'
body '.needs_sync==[] and (.agent|.name=="Api Renamed" and .identifier=="api-reviewer" and .description=="renamed over HTTP" and [.hosts[].state]==["installed"])'
patch '{"description":""}'
body '.needs_sync==[] and .agent.description==""'
recorded "$since" '[["agent","Api Renamed","Renamed from Api Reviewer, description changed","succeeded"],["agent","Api Renamed","Description changed","succeeded"]]'
pair installed
refused 409 'already exists' PATCH /api/agents/api-reviewer '{"name":"api second"}'
refused 400 'must not contain' PATCH /api/agents/api-reviewer '{"name":"a/b"}'
refused 400 'name is required' PATCH /api/agents/api-reviewer '{"name":""}'
refused 400 'version must look like' PATCH /api/agents/api-reviewer '{"version":"latest"}'
refused 400 'at least one change' PATCH /api/agents/api-reviewer '{}'
patch "{\"version\":\"$version\"}"
body '.needs_sync==[]'
pair installed
# A new version: Configured, and the reply names the host and the command.
patch '{"version":"0.179.0"}'
body ".needs_sync==$needs and .agent.version==\"0.179.0\""
pair configured
apply sync

# The delete repeats what the operator was shown; a stale answer is refused.
refused 400 'invalid agent request' DELETE /api/agents/api-reviewer
refused 409 'must match the agent name "Api Renamed"' DELETE /api/agents/api-reviewer '{"confirm_name":"Api Reviewer","hosts":["test-host"]}'
refused 409 'confirm the current hosts: test-host' DELETE /api/agents/api-reviewer '{"confirm_name":"Api Renamed","hosts":[]}'
refused 404 'agent not found' DELETE /api/agents/absent '{"confirm_name":"absent","hosts":[]}'
pair installed
since=$(newest)
ok 200 DELETE /api/agents/api-reviewer '{"confirm_name":"Api Renamed","hosts":["test-host"]}'
body ".deleted and .agent.name==\"Api Renamed\" and [.agent.hosts[].state]==[\"configured\"] and .needs_sync==$needs"
pair configured
recorded "$since" '[["agent","Api Renamed","Deleted","succeeded"]]'
refused 404 'agent not found' GET /api/agents/api-reviewer
ok 200 GET /api/agents
body '[.agents[].name]==["api second"]'
ok 200 GET /api/sandboxes/agent-api-one
body '.sandbox.agents==[]'
ok 200 GET /api/providers/agent%20api-key
body '[.provider.agents[].name]==["api second"]'
test "$("$harness" exec sh -c 'getent passwd; ls -A /home; ls /etc/sudoers.d' | sha256sum)" = "$machine"
apply sync
# The sandbox holds a new agent of the type.
ok 201 POST /api/agents '{"name":"Api Reviewer","type":"codex","sandbox":"agent-api-one","providers":["agent api-key"]}'
body ".needs_sync==$needs"

# On no host, an agent is changed and deleted at once.
ok 200 PATCH /api/agents/api-second '{"version":"2.0.0"}'
body '.needs_sync==[] and .agent.hosts==[]'
ok 200 DELETE /api/agents/api-second '{"confirm_name":"api second","hosts":[]}'
body '.deleted and .needs_sync==[]'
pair configured

# #1204: a Pi agent, beside the Codex one, is created, changed and deleted the
# same way. It takes the three API-key types and not the ChatGPT sign-in.
for each in 'pi router|openrouter-api-key|fixture/alpha' 'pi claude|claude-api-key|claude-fixture-opus'; do
  IFS='|' read -r name type chosen <<<"$each"
  ok 201 POST /api/providers "$(jq -nc --arg n "agent $name" --arg t "$type" --arg m "$chosen" --arg c "sk-fixture-agent-${name// /-}" '{name:$n,type:$t,credential:$c,model:$m}')"
done
reason='provider "agent api sign-in" is of type codex-chatgpt, which a pi agent does not accept; accepted provider types: claude-api-key, codex-api-key, openrouter-api-key'
refused 422 "$reason" POST /api/agents '{"name":"Api Pi","type":"pi","sandbox":"agent-api-one","providers":["agent api sign-in"]}'
ok 201 POST /api/agents '{"name":"Api Pi","type":"pi","sandbox":"agent-api-one","providers":["agent pi router","agent pi claude","agent api-key"]}'
body ".needs_sync==$needs and (.agent|.type==\"pi\" and .version==\"1.11.0\" and .state==\"configured\" and .default_provider==\"agent pi router\"
  and [.providers[].type]==[\"openrouter-api-key\",\"claude-api-key\",\"codex-api-key\"])"
refused 409 'already has a Pi agent' POST /api/agents '{"name":"second pi","type":"pi","sandbox":"agent-api-one"}'
refused 422 "$reason" PATCH /api/agents/api-pi '{"add_providers":["agent api sign-in"]}'
ok 200 PATCH /api/agents/api-pi '{"default_provider":"agent pi claude","remove_providers":["agent api-key"]}'
body '.agent | .default_provider=="agent pi claude" and (.providers|length)==2'
ok 200 PATCH /api/agents/api-pi '{"name":"Api Pi Renamed","description":"over HTTP"}'
body '.needs_sync==[] and (.agent|.identifier=="api-pi" and .name=="Api Pi Renamed")'
ok 200 GET /api/sandboxes/agent-api-one
body '[.sandbox.agents[]|[.name,.type]]|sort==[["Api Pi Renamed","pi"],["Api Reviewer","codex"]]'
ok 200 DELETE /api/agents/api-pi '{"confirm_name":"Api Pi Renamed","hosts":["test-host"]}'
body ".deleted and .needs_sync==$needs"
for name in 'agent%20pi%20router' 'agent%20pi%20claude'; do
  ok 200 DELETE "/api/providers/$name" "$(curl -fsS -b "$cookie" "$base/api/providers/$name" | jq -c '.provider|{confirm_name:.name,agents:[],hosts:[]}')"
done

# #1205: a Claude Code agent is created, changed and deleted the same way. It
# takes a Claude API key and nothing else.
ok 201 POST /api/providers '{"name":"agent claude","type":"claude-api-key","credential":"sk-fixture-agent-claude","model":"claude-fixture-opus"}'
ok 201 POST /api/providers '{"name":"agent claude spare","type":"claude-api-key","credential":"sk-fixture-agent-claude-spare","model":"claude-fixture-haiku"}'
ok 201 POST /api/providers '{"name":"agent router","type":"openrouter-api-key","credential":"sk-fixture-agent-router","model":"fixture/alpha"}'
for each in 'agent api-key|codex-api-key' 'agent api sign-in|codex-chatgpt' 'agent router|openrouter-api-key'; do
  IFS='|' read -r name type <<<"$each"
  reason="provider \"$name\" is of type $type, which a claude-code agent does not accept; accepted provider types: claude-api-key"
  refused 422 "$reason" POST /api/agents "{\"name\":\"Api Claude\",\"type\":\"claude-code\",\"sandbox\":\"agent-api-one\",\"providers\":[\"$name\"]}"
done
ok 201 POST /api/agents '{"name":"Api Claude","type":"claude-code","sandbox":"agent-api-one","providers":["agent claude","agent claude spare"]}'
body ".needs_sync==$needs and (.agent|.type==\"claude-code\" and .version==\"2.1.352\" and .state==\"configured\" and .default_provider==\"agent claude\")"
refused 409 'already has a Claude Code agent' POST /api/agents '{"name":"second claude","type":"claude-code","sandbox":"agent-api-one"}'
refused 422 "$reason" PATCH /api/agents/api-claude '{"add_providers":["agent router"]}'
ok 200 PATCH /api/agents/api-claude '{"default_provider":"agent claude spare","remove_providers":["agent claude"]}'
body '.agent | .default_provider=="agent claude spare" and (.providers|length)==1'
ok 200 PATCH /api/agents/api-claude '{"name":"Api Claude Renamed","description":"over HTTP"}'
body '.needs_sync==[] and (.agent|.identifier=="api-claude" and .name=="Api Claude Renamed")'
ok 200 GET /api/sandboxes/agent-api-one
body '[.sandbox.agents[]|[.name,.type]]|sort==[["Api Claude Renamed","claude-code"],["Api Reviewer","codex"]]'
ok 200 DELETE /api/agents/api-claude '{"confirm_name":"Api Claude Renamed","hosts":["test-host"]}'
body ".deleted and .needs_sync==$needs"
for name in 'agent%20claude' 'agent%20claude%20spare' 'agent%20router'; do
  ok 200 DELETE "/api/providers/$name" "$(curl -fsS -b "$cookie" "$base/api/providers/$name" | jq -c '.provider|{confirm_name:.name,agents:[],hosts:[]}')"
done

# Deleting the sandbox confirms its agents, uninstalls it and takes them with it.
refused 409 'confirm current agents: Api Reviewer' DELETE /api/sandboxes/agent-api-one '{"confirm_name":"agent api one","hosts":["test-host"]}'
ok 200 GET /api/agents/api-reviewer
since=$(newest)
ok 200 DELETE /api/sandboxes/agent-api-one '{"confirm_name":"agent api one","hosts":["test-host"],"agents":["Api Reviewer"]}'
# Deleting an installed sandbox uninstalls it, an operation with its own record.
recorded "$since" '[["sandbox","agent api one","Deleted","succeeded"],["sandbox","agent api one","Uninstalled from test-host","succeeded"],["agent","Api Reviewer","Deleted","succeeded"]]'
body --argjson since "$since" '[.activity[]|select(.id>$since)|.exists]==[false,false,false]'
refused 404 'agent not found' GET /api/agents/api-reviewer
ok 200 GET /api/providers
body '[.providers[].name|select(startswith("agent "))]|length==3'
if "$harness" exec sh -c 'getent passwd | grep -q "^claw-"'; then echo 'a sandbox account survived its delete' >&2; exit 1; fi

"$harness" release
held=
sql "DELETE FROM sandboxes WHERE identifier IN ('agent-api-one','agent-api-two'); DELETE FROM providers WHERE name LIKE 'agent %'"
printf 'agent API acceptance passed\n'
