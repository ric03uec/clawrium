#!/usr/bin/env bash
# #1178 HTTP acceptance, run inside an owned host-operations Compose project:
# installing and syncing a sandbox puts its Codex agents on the test host with
# their credentials and proves each reaches its model. The agents are the real
# published program; the model service is the shared stand-in. Every
# credential is made up.
set -Eeuo pipefail
trap 'printf "VERIFY_SANDBOX_AGENTS_API_ERROR line=%s\n" "$LINENO" >&2' ERR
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
harness=$root/scripts/test-host.sh
base=$CLAWRIUM_HOSTOPS_URL; cookie=$tmp/cookie
compose=(docker compose -p "$CLAWRIUM_HOSTOPS_PROJECT" -f "$root/build/docker-compose.yml" -f "$root/build/docker-compose.test.yml" -f "$root/build/docker-compose.host-operations.yml")
test -z "${CLAWRIUM_VERIFIER_IMAGE:-}" || compose+=(-f "$root/build/docker-compose.verifier.yml")
test -z "${CLAWRIUM_HOSTOPS_COMPOSE_OVERRIDE:-}" || compose+=(-f "$CLAWRIUM_HOSTOPS_COMPOSE_OVERRIDE")
compose+=(--env-file /dev/null --profile test-host)
dc() { "${compose[@]}" "$@"; }
on_host() { dc exec -T test-host "$@"; }
sql() { dc exec -T db psql -v ON_ERROR_STOP=1 -U clawrium -d clawrium -Atqc "$1"; }
sign_in() { curl -fsS -c "$cookie" -H 'Content-Type: application/json' --data '{"username":"admin","password":"isolated-operations-password"}' "$base/api/auth/sign-in" >/dev/null; }
# The sign-in after an interrupt, told apart from the harness's own.
sign_in_again() { sign_in || { local status=$?; echo "interrupt: the caller's sign-in after it failed (exit $status)" >&2; return "$status"; }; }
call() { # METHOD PATH [JSON]; prints the status, leaves the body in $tmp/body
  local data=()
  test -z "${3:-}" || data=(-H 'Content-Type: application/json' --data "$3")
  curl -sS -o "$tmp/body" -w '%{http_code}' -b "$cookie" -X "$1" "${data[@]}" "$base$2"
  cat "$tmp/body" >>"$tmp/responses"
}
ok() { local status; status=$(call "$2" "$3" "${4:-}"); test "$status" = "$1" || { echo "$2 $3: $status $(cat "$tmp/body")" >&2; return 1; }; }
body() { jq -e "$@" "$tmp/body" >/dev/null || { echo "unexpected body: $(cat "$tmp/body")" >&2; return 1; }; }

# Operations. `start` leaves the operation's ID in $op; `finished` waits for it
# and leaves its record in $tmp/record.
start() { ok 202 POST "/api/sandboxes/$2/$1" '{"host":"test-host"}'; op=$(jq -er .operation.id "$tmp/body"); sandbox=$2; }
finished() {
  local status=
  for _ in $(seq 1 600); do
    ok 200 GET "/api/sandboxes/$sandbox/logs?host=test-host" >/dev/null
    jq -c --arg op "$op" '.operations[]|select(.id==$op)' "$tmp/body" >"$tmp/record"
    status=$(jq -r .status "$tmp/record")
    test "$status" = running || break
    sleep 0.2
  done
  test "$status" = "$1" || { echo "operation $op: expected $1: $(cat "$tmp/record")" >&2; return 1; }
}
apply() { start "$1" "$2"; finished succeeded; }
record() { jq -e "$@" "$tmp/record" >/dev/null || { echo "unexpected operation: $(cat "$tmp/record")" >&2; return 1; }; }
line() { record --arg l "$1" '.lines|any(contains($l))'; }
pair() { ok 200 GET "/api/sandboxes/$1"; jq -c '.sandbox.hosts[]|select(.name=="test-host")' "$tmp/body"; }
state() { local got; got=$(pair "$1" | jq -r .state); test "$got" = "$2" || { echo "$1 is $got, not $2" >&2; return 1; }; }

# The model service stand-in.
asked() { curl -fsS "$model/requests" | jq -r --arg c "$1" '[.requests[]|select(.method=="POST" and (.path|endswith("/responses")) and .credential==$c)]|length'; }
forget_requests() { curl -fsS -X POST "$model/reset" >/dev/null; }

# The machine. Every file holding the value, wherever it is.
holding() { on_host sh -c 'grep -rlaF -e "$1" / --exclude-dir=proc --exclude-dir=sys --exclude-dir=dev 2>/dev/null | sort | tr "\n" " "' sh "$1"; }
only_in() { local value=$1 got; shift; got=$(holding "$value"); test "$got" = "${*:+$* }" || { echo "expected a credential only in [$*], found [$got]" >&2; return 1; }; }
home() { printf '/home/claw-%s' "$1"; }
version_on_host() { on_host "$(home "$1")/.local/bin/codex" --version | awk '{print $2}'; }

sign_in
"$harness" acquire
held=1
model=$("$harness" model-url)
random() { od -An -N8 -tx1 /dev/urandom | tr -d ' \n'; }
key=sk-host-api-$(random); spare=sk-host-spare-$(random); next_key=sk-host-next-$(random)
"$harness" signin "first-$(random)" >"$tmp/signin"; "$harness" signin "second-$(random)" >"$tmp/signin-next"
token=$(jq -r .tokens.access_token "$tmp/signin"); next_token=$(jq -r .tokens.access_token "$tmp/signin-next")
add() { jq -nc --arg n "$1" --arg t "$2" --rawfile c "$3" --arg m "${4:-gpt-6.3-astra}" '{name:$n,type:$t,credential:$c,model:$m}'; }
ok 201 POST /api/providers "$(add 'host sign-in' codex-chatgpt "$tmp/signin")"
ok 201 POST /api/providers "$(add 'host key' codex-api-key <(printf '%s' "$key") gpt-6-sol)"
ok 201 POST /api/providers "$(add 'host spare' codex-api-key <(printf '%s' "$spare"))"
for name in one two three four; do ok 201 POST /api/sandboxes "{\"name\":\"agents $name\"}"; done
version=0.180.0; earlier=0.179.0
ok 201 POST /api/agents "{\"name\":\"Both\",\"type\":\"codex\",\"sandbox\":\"agents-one\",\"providers\":[\"host sign-in\",\"host key\",\"host spare\"]}"
ok 201 POST /api/agents '{"name":"Keyed","type":"codex","sandbox":"agents-two","providers":["host key"]}'
ok 201 POST /api/agents '{"name":"Bare","type":"codex","sandbox":"agents-three"}'

# Without a session an install or sync is refused and nothing starts.
for kind in install sync uninstall; do
  for cookie_header in 'x: none' 'Cookie: clawrium_session=invalid'; do
    test "$(curl -s -o /dev/null -w '%{http_code}' -X POST -H "$cookie_header" -H 'Content-Type: application/json' --data '{"host":"test-host"}' "$base/api/sandboxes/agents-one/$kind")" = 401
  done
done
test "$(sql 'select count(*) from sandbox_operations')" = 0

# An install puts the agent on the host at its version, with every credential,
# the default in use, and proves it by one request to the model.
forget_requests
apply install agents-one
for text in 'agent Both: installing codex 0.180.0' 'agent Both: installed codex 0.180.0' 'default provider host sign-in' \
  'agent Both: requesting model gpt-6.3-astra through provider host sign-in' 'agent Both: the model answered' 'sandbox install succeeded'; do line "$text"; done
record '.warning==null or .warning==""'
state agents-one installed
pair agents-one | jq -e '.installed_at and (.warning//"")==""' >/dev/null
test "$(asked "$token")" = 1; test "$(asked "$key")" = 0
one=$(home agents-one)
test "$(version_on_host agents-one)" = "$version"
on_host cmp - "$one/.codex/auth.json" <"$tmp/signin"
test "$(on_host cat "$one/.codex/config.toml")" = 'model = "gpt-6.3-astra"'
test "$(on_host cat "$one/.codex/providers/host key.json" | jq -r .OPENAI_API_KEY)" = "$key"
test "$(on_host cat "$one/.codex/providers/host spare.json" | jq -r .OPENAI_API_KEY)" = "$spare"
# The sandbox user's alone: its own files, and no rights beyond them.
test -z "$(on_host find "$one/.codex" "$one/.local" ! -user claw-agents-one -print)"
test "$(on_host stat -c %a "$one/.codex" "$one/.codex/auth.json" "$one/.codex/providers" "$one/.codex/providers/host key.json" | tr '\n' ' ')" = '700 600 700 600 '
test "$(on_host id -nG claw-agents-one)" = claw-agents-one
on_host sh -c '! grep -rqs claw-agents-one /etc/sudoers /etc/sudoers.d'
only_in "$token" "$one/.codex/auth.json"
only_in "$key" "$one/.codex/providers/host key.json"
only_in "$spare" "$one/.codex/providers/host spare.json"

# An API key alone, with the provider's own default model in the request.
apply install agents-two
test "$(asked "$key")" = 1
curl -fsS "$model/requests" | jq -e --arg c "$key" '[.requests[]|select(.method=="POST" and .credential==$c)][0].body|fromjson.model=="gpt-6-sol"' >/dev/null
two=$(home agents-two)
on_host cat "$two/.codex/auth.json" | jq -e --arg k "$key" '.=={auth_mode:"apikey",OPENAI_API_KEY:$k}' >/dev/null

# No provider: installed with a warning and no request. No agents: as before.
requests=$(curl -fsS "$model/requests" | jq '.requests|length')
apply install agents-three
warning='agent Bare has no provider and cannot reach a model'
record --arg w "$warning" '.warning==$w'
line "warning: $warning"
state agents-three installed; pair agents-three | jq -e --arg w "$warning" '.warning==$w' >/dev/null
test "$(version_on_host agents-three)" = "$version"
on_host sh -c "test ! -e $(home agents-three)/.codex/auth.json"
apply install agents-four
record '[.lines[]|select(test("agent"))]==[]'
state agents-four installed
on_host sh -c "test ! -e $(home agents-four)/.codex && test ! -e $(home agents-four)/.local/bin/codex"
test "$(curl -fsS "$model/requests" | jq '.requests|length')" = "$requests"

# What the host and the sandbox list, and the log under both.
ok 200 GET /api/hosts/test-host
body '[.host.sandboxes[]|{(.identifier):[.agents[].name]}]|add=={"agents-four":[],"agents-one":["Both"],"agents-three":["Bare"],"agents-two":["Keyed"]}'
ok 200 GET /api/sandboxes/agents-one
body '[.sandbox.agents[]|.name]==["Both"] and [.sandbox.hosts[]|[.name,.state]]==[["test-host","installed"]]'
ok 200 GET /api/hosts/test-host/logs
body '[.sandbox_operations[]|select(.sandbox_identifier=="agents-one")][0].lines|any(.=="agent Both: the model answered")'

# Syncing where nothing changed asks the model again and rewrites nothing.
files() { on_host sh -c "find $one/.codex/auth.json $one/.codex/config.toml $one/.codex/providers $one/.local/share/clawrium/codex/$version/bin/codex -exec stat -c '%n %i %Y' {} + | sort"; }
files >"$tmp/before"
forget_requests
apply sync agents-one
line 'codex 0.180.0 is already installed'
test "$(asked "$token")" = 1
files >"$tmp/after"; cmp "$tmp/before" "$tmp/after"

# So do sandboxes with no provider and with no agents. An agent added to an
# installed sandbox is installed by the next sync.
requests=$(curl -fsS "$model/requests" | jq '.requests|length')
apply sync agents-three; record --arg w "$warning" '.warning==$w'; state agents-three installed
apply sync agents-four; record '[.lines[]|select(test("agent"))]==[]'; state agents-four installed
test "$(curl -fsS "$model/requests" | jq '.requests|length')" = "$requests"
ok 201 POST /api/agents '{"name":"Late","type":"codex","sandbox":"agents-four","providers":["host spare"]}'
state agents-four configured
apply sync agents-four
line 'agent Late: installed codex 0.180.0'; line 'agent Late: the model answered'
state agents-four installed
test "$(version_on_host agents-four)" = "$version"
on_host cat "$(home agents-four)/.codex/auth.json" | jq -e --arg k "$spare" '.OPENAI_API_KEY==$k' >/dev/null
ok 200 DELETE /api/agents/late '{"confirm_name":"Late","hosts":["test-host"]}'
apply sync agents-four
only_in "$spare" "$one/.codex/providers/host spare.json"

# A request the model does not answer: the sandbox is Installed with a warning
# that names the agent and the step, and a later answered sync clears it.
jq -nc --arg c "$key" '{credential:$c,reason:"the model service turned this request away"}' | curl -fsS --data @- "$model/refuse" >/dev/null
apply sync agents-two
record '.warning|startswith("agent Keyed: request to the model: ") and contains("turned this request away")'
record '.entries|any(.result=="warning" and (.detail|contains("turned this request away")))'
line 'sandbox sync finished with a warning'
state agents-two installed
pair agents-two | jq -e '.warning|startswith("agent Keyed: request to the model: ")' >/dev/null
state agents-one installed; state agents-three installed
jq -nc --arg c "$key" '{credential:$c}' | curl -fsS --data @- "$model/accept" >/dev/null
apply sync agents-two
pair agents-two | jq -e '(.warning//"")==""' >/dev/null
state agents-two installed

# A credential that cannot be placed fails at that step.
on_host sh -c "rm $two/.codex/auth.json && mkdir -p $two/.codex/auth.json/blocked"
start sync agents-two; finished failed
record '.reason|startswith("agent Keyed: placing credentials: ")'
state agents-two failed; state agents-one installed
on_host rm -r "$two/.codex/auth.json"
apply sync agents-two
state agents-two installed

# A version that cannot be installed fails at that step; the retry applies the
# version the agent has by then and removes the previous one.
ok 200 PATCH /api/agents/keyed '{"version":"9.9.9"}'
state agents-two configured
start sync agents-two; finished failed
record '.reason=="agent Keyed: installing: codex 9.9.9 was not found in the package registry"'
ok 200 PATCH /api/agents/keyed "{\"version\":\"$earlier\"}"
apply sync agents-two
test "$(version_on_host agents-two)" = "$earlier"
test "$(on_host ls "$two/.local/share/clawrium/codex")" = "$earlier"

# A replaced credential replaces the previous one; a provider taken off and one
# removed from Clawrium leave the machine at the next sync.
ok 200 PATCH '/api/providers/host%20sign-in' "$(jq -nc --rawfile c "$tmp/signin-next" '{credential:$c}')"
state agents-one configured; state agents-two installed
apply sync agents-one
state agents-one installed
on_host cmp - "$one/.codex/auth.json" <"$tmp/signin-next"
only_in "$token"
only_in "$next_token" "$one/.codex/auth.json"
ok 200 PATCH /api/agents/both '{"remove_providers":["host spare"]}'
apply sync agents-one
only_in "$spare"
ok 200 PATCH '/api/providers/host%20key' "$(jq -nc --arg c "$next_key" '{credential:$c}')"
apply sync agents-one; apply sync agents-two
only_in "$key"
only_in "$next_key" "$one/.codex/providers/host key.json" "$two/.codex/auth.json"
# The default is removed: it is skipped, and the one that is left is used. An
# agent left with none is installed with the warning.
remove() { ok 200 DELETE "/api/providers/$1" "$(curl -fsS -b "$cookie" "$base/api/providers/$1" | jq -c '.provider|{confirm_name:.name,agents:[.agents[].identifier],hosts:([.agents[].hosts[].name]|unique)}')"; }
remove 'host%20sign-in'
forget_requests
apply sync agents-one
test "$(asked "$next_key")" = 1
only_in "$next_token"
remove 'host%20key'
ok 200 GET /api/agents/keyed; body '.agent.state=="failed"'
forget_requests
apply sync agents-two; record '.warning=="agent Keyed has no provider and cannot reach a model"'
apply sync agents-one; record '.warning=="agent Both has no provider and cannot reach a model"'
test "$(curl -fsS "$model/requests" | jq '.requests|length')" = 0
only_in "$next_key"

# A change made while a sync runs: it finishes with what it started with, the
# host is then Configured, and the next sync applies the change.
"$harness" signin "during-$(random)" >"$tmp/signin-during"; during=$(jq -r .tokens.access_token "$tmp/signin-during")
"$harness" signin "after-$(random)" >"$tmp/signin-after"; after=$(jq -r .tokens.access_token "$tmp/signin-after")
ok 201 POST /api/providers "$(add 'host again' codex-chatgpt "$tmp/signin-during")"
ok 200 PATCH /api/agents/both '{"add_providers":["host again"],"default_provider":"host again"}'
apply sync agents-one
"$harness" hold-model /responses
start sync agents-one; "$harness" model-reached
ok 200 PATCH '/api/providers/host%20again' "$(jq -nc --rawfile c "$tmp/signin-after" '{credential:$c}')"
"$harness" release-model
finished succeeded
state agents-one configured
only_in "$during" "$one/.codex/auth.json"; only_in "$after"
apply sync agents-one; state agents-one installed
only_in "$after" "$one/.codex/auth.json"
# The same for a removed provider and a deleted agent.
"$harness" hold-model /responses
start sync agents-one; "$harness" model-reached
remove 'host%20again'
ok 200 DELETE /api/agents/both '{"confirm_name":"Both","hosts":["test-host"]}'
"$harness" release-model
finished succeeded
state agents-one configured
only_in "$after" "$one/.codex/auth.json"
apply sync agents-one; state agents-one installed
line 'removed agent both and its credentials'
only_in "$after"
on_host sh -c "test ! -e $one/.codex && test ! -e $one/.local/share/clawrium && test ! -e $one/.local/bin/codex"

# Interrupted: a restarted server and a dropped connection leave the sandbox
# Failed with a reason, and a retry completes it.
ok 201 POST /api/providers "$(add 'host last' codex-api-key <(printf '%s' "$spare"))"
ok 200 PATCH /api/agents/keyed '{"remove_providers":["host key"],"add_providers":["host last"]}'
for how in restart disconnect; do
  "$harness" hold-model /responses
  start sync agents-two; "$harness" model-reached
  "$harness" interrupt "$how"; sign_in_again
  finished failed
  case "$how" in
    restart) record '.reason=="workflow interrupted by kernel restart"' ;;
    disconnect) record '.reason=="agent Keyed: request to the model: the connection to the host was lost"' ;;
  esac
  state agents-two failed
  "$harness" release-model
  apply sync agents-two; state agents-two installed
done
# An interrupted first install is completed by installing again.
start uninstall agents-two; finished succeeded
"$harness" hold-model /responses
start install agents-two; "$harness" model-reached
"$harness" interrupt restart; sign_in_again
finished failed; state agents-two failed
"$harness" release-model
apply install agents-two; state agents-two installed

# Uninstalling removes the agents and their credentials with the user space.
start uninstall agents-two; finished succeeded
line 'agent Keyed: removing it and its credentials'
on_host sh -c "! getent passwd claw-agents-two && test ! -e $two"
only_in "$spare"

# #1204: a Codex and a Pi agent in one sandbox. Pi holds a provider of every
# type it accepts and reaches its model through the default one.
asked_at() { curl -fsS "$model/requests" | jq -r --arg c "$2" --arg p "$1" '[.requests[]|select(.method=="POST" and (.path|endswith($p)) and .credential==$c)]|length'; }
model_in() { curl -fsS "$model/requests" | jq -r --arg c "$2" --arg p "$1" '[.requests[]|select(.method=="POST" and (.path|endswith($p)) and .credential==$c)][-1].body|fromjson.model'; }
pi_key=sk-host-pi-$(random); router=sk-host-router-$(random); claude=sk-host-claude-$(random); mixed=sk-host-mixed-$(random)
ok 201 POST /api/providers "$(add 'pi key' codex-api-key <(printf '%s' "$pi_key") gpt-6-sol)"
ok 201 POST /api/providers "$(add 'pi router' openrouter-api-key <(printf '%s' "$router") fixture/alpha)"
ok 201 POST /api/providers "$(add 'pi claude' claude-api-key <(printf '%s' "$claude") claude-fixture-opus)"
ok 201 POST /api/providers "$(add 'mixed codex' codex-api-key <(printf '%s' "$mixed") gpt-6-sol)"
ok 201 POST /api/sandboxes '{"name":"agents mixed"}'
ok 201 POST /api/agents '{"name":"Mixed Codex","type":"codex","sandbox":"agents-mixed","providers":["mixed codex"]}'
ok 201 POST /api/agents '{"name":"Mixed Pi","type":"pi","sandbox":"agents-mixed","providers":["pi router","pi claude","pi key"]}'
body '.agent | .type=="pi" and .version=="1.11.0" and .default_provider=="pi router"'
status=$(call POST /api/agents '{"name":"second pi","type":"pi","sandbox":"agents-mixed"}'); test "$status" = 409
body '.error=="sandbox \"agents mixed\" already has a Pi agent; a sandbox holds at most one agent of each type"'

forget_requests
apply install agents-mixed
for text in 'agent Mixed Codex: installed codex 0.180.0' 'agent Mixed Codex: the model answered' 'agent Mixed Pi: installing pi 1.11.0' \
  'agent Mixed Pi: installed pi 1.11.0' 'agent Mixed Pi: requesting model fixture/alpha through provider pi router' 'agent Mixed Pi: the model answered' 'sandbox install succeeded'; do line "$text"; done
state agents-mixed installed
test "$(asked_at /chat/completions "$router")" = 1; test "$(model_in /chat/completions "$router")" = fixture/alpha
test "$(asked_at /v1/messages "$claude")" = 0; test "$(asked_at /responses "$pi_key")" = 0
mix=$(home agents-mixed); agent_dir=$mix/.pi/agent
test "$(on_host "$mix/.local/bin/pi" --version)" = 1.11.0
placed() { on_host cat "$agent_dir/$1" | jq -e --arg s "$2" --arg k "$3" '.=={($s):{type:"api_key",key:$k}}' >/dev/null; }
placed auth.json openrouter "$router"; placed 'providers/pi claude.json' anthropic "$claude"; placed 'providers/pi key.json' openai "$pi_key"
on_host cat "$agent_dir/settings.json" | jq -e '.=={defaultProvider:"openrouter",defaultModel:"fixture/alpha"}' >/dev/null
# The same ownership and permissions as Codex's.
test -z "$(on_host find "$mix/.pi" "$mix/.local" ! -user claw-agents-mixed -print)"
test "$(on_host stat -c %a "$mix/.pi" "$agent_dir" "$agent_dir/auth.json" "$agent_dir/providers" "$agent_dir/providers/pi key.json" | tr '\n' ' ')" = '700 700 600 700 600 '
only_in "$router" "$agent_dir/auth.json"; only_in "$claude" "$agent_dir/providers/pi claude.json"; only_in "$pi_key" "$agent_dir/providers/pi key.json"
only_in "$mixed" "$mix/.codex/auth.json"
# What the operator runs in the sandbox, with no options, uses the default.
on_host runuser -u claw-agents-mixed -- env HOME="$mix" PI_OFFLINE=1 NODE_EXTRA_CA_CERTS=/etc/ssl/certs/ca-certificates.crt sh -c 'cd && .local/bin/pi --print --no-session "Say ok."' >/dev/null
test "$(asked_at /chat/completions "$router")" = 2; test "$(model_in /chat/completions "$router")" = fixture/alpha

# An unchanged sync asks again and rewrites nothing.
pi_files() { on_host sh -c "find $agent_dir/auth.json $agent_dir/settings.json $agent_dir/models.json $agent_dir/providers $mix/.local/share/clawrium/pi -name pi -o -name '*.json' | sort | xargs -d '\n' stat -c '%n %i %Y'"; }
pi_files >"$tmp/before"
apply sync agents-mixed; line 'pi 1.11.0 is already installed'
pi_files >"$tmp/after"; cmp "$tmp/before" "$tmp/after"

# Each accepted type as the default. A model Pi already lists is not added.
ok 200 PATCH /api/agents/mixed-pi '{"default_provider":"pi claude"}'
state agents-mixed configured
forget_requests
apply sync agents-mixed
placed auth.json anthropic "$claude"; test "$(model_in /v1/messages "$claude")" = claude-fixture-opus
ok 200 PATCH /api/agents/mixed-pi '{"default_provider":"pi key"}'
forget_requests
apply sync agents-mixed
placed auth.json openai "$pi_key"; test "$(model_in /responses "$pi_key")" = gpt-6-sol
on_host sh -c "test ! -e $agent_dir/models.json"

# No credential is an argument of any process while a model is asked.
ok 200 PATCH /api/agents/mixed-pi '{"default_provider":"pi router"}'
"$harness" hold-model /chat/completions
start sync agents-mixed; "$harness" model-reached
on_host sh -c 'cat /proc/[0-9]*/cmdline 2>/dev/null | tr "\0" " "' >"$tmp/arguments" || true
dc exec -T server sh -c 'cat /proc/[0-9]*/cmdline 2>/dev/null | tr "\0" " "' >>"$tmp/arguments" || true
grep -q -- '--provider openrouter' "$tmp/arguments"
for value in "$router" "$claude" "$pi_key" "$mixed"; do if grep -Fq -- "$value" "$tmp/arguments"; then echo 'a credential was a process argument' >&2; exit 1; fi; done
"$harness" release-model; finished succeeded

# One agent that fails does not hide the other's result.
ok 200 PATCH /api/agents/mixed-pi '{"version":"9.9.9"}'
start sync agents-mixed; finished failed
record '.reason=="agent Mixed Pi: installing: pi 9.9.9 was not found among its published releases"'
line 'agent Mixed Codex: the model answered'
record '.entries|any(.result=="failed" and (.detail|startswith("agent Mixed Pi: installing: ")))'
state agents-mixed failed
pair agents-mixed | jq -e '.reason|startswith("agent Mixed Pi: ")' >/dev/null
ok 200 PATCH /api/agents/mixed-pi '{"version":"1.10.0"}'
ok 200 PATCH /api/agents/mixed-codex '{"version":"9.9.9"}'
jq -nc --arg c "$router" '{credential:$c,reason:"this key was turned away"}' | curl -fsS --data @- "$model/refuse" >/dev/null
start sync agents-mixed; finished failed
record '.reason|startswith("agent Mixed Codex: installing: codex 9.9.9 was not found in the package registry; agent Mixed Pi: request to the model: ")'
record '.reason|contains("this key was turned away")'
line 'agent Mixed Pi: installed pi 1.10.0'
test "$(on_host ls "$mix/.local/share/clawrium/pi")" = 1.10.0
ok 200 PATCH /api/agents/mixed-codex '{"version":"0.180.0"}'
apply sync agents-mixed
record '.warning|startswith("agent Mixed Pi: request to the model: ") and contains("this key was turned away")'
line 'agent Mixed Codex: the model answered'
ok 200 GET /api/agents/mixed-pi; body '.agent.warning|contains("this key was turned away")'
ok 200 GET /api/agents/mixed-codex; body '(.agent.warning//"")==""'
jq -nc --arg c "$router" '{credential:$c}' | curl -fsS --data @- "$model/accept" >/dev/null

# A name's format characters are written as escapes into the operation's
# record, and its warning is still found.
ok 200 PATCH /api/agents/mixed-pi '{"name":"Mixed\u202ePi","version":"1.11.0","remove_providers":["pi router","pi claude","pi key"]}'
apply sync agents-mixed
record '.warning=="agent Mixed\\u202ePi has no provider and cannot reach a model"'
line 'agent Mixed\u202ePi: installed pi 1.11.0'
record --arg raw "$(printf '\342\200\256')" '[.reason,.warning,.lines[],(.entries[]|.text,.detail)]|all((.//"")|contains($raw)|not)'
ok 200 PATCH /api/agents/mixed-pi '{"name":"Mixed Pi","add_providers":["pi router","pi claude","pi key"]}'
apply sync agents-mixed

# Carried from #1203: updating, replacing the credential of and removing an
# OpenRouter or Claude provider that Pi holds does what it does to a Codex one.
needs='[{host:"test-host",command:"clawctl sandbox sync agents-mixed --host test-host"}]'
changed() { body ".needs_sync==$needs"; state agents-mixed configured; }
router_next=sk-host-router-next-$(random); claude_next=sk-host-claude-next-$(random); mixed_next=sk-host-mixed-next-$(random)
for each in "pi%20router|mixed-pi|$router_next|fixture/gamma" "pi%20claude|mixed-pi|$claude_next|claude-fixture-haiku" "mixed%20codex|mixed-codex|$mixed_next|gpt-6-luna"; do
  IFS='|' read -r provider agent next_credential next_model <<<"$each"
  state agents-mixed installed
  ok 200 PATCH "/api/providers/$provider" "$(jq -nc --arg c "$next_credential" '{credential:$c}')"; changed
  apply sync agents-mixed
  ok 200 PATCH "/api/providers/$provider" "{\"model\":\"$next_model\"}"; changed
  apply sync agents-mixed
done
placed auth.json openrouter "$router_next"; placed 'providers/pi claude.json' anthropic "$claude_next"
on_host cat "$agent_dir/settings.json" | jq -e '.defaultModel=="fixture/gamma"' >/dev/null
only_in "$router"; only_in "$claude"; only_in "$mixed"
only_in "$mixed_next" "$mix/.codex/auth.json"
for each in "pi%20router|mixed-pi|pi router" "pi%20claude|mixed-pi|pi claude" "mixed%20codex|mixed-codex|mixed codex"; do
  IFS='|' read -r provider agent name <<<"$each"
  remove "$provider"; changed
  ok 200 GET "/api/agents/$agent"; body --arg n "$name" '.agent | .state=="failed" and (.state_reason|contains($n)) and (.providers|any(.name==$n and .removed))'
  apply sync agents-mixed
done
only_in "$router_next"; only_in "$claude_next"; only_in "$mixed_next"
# The default that is left is the one in use.
placed auth.json openai "$pi_key"

# Deleting Pi takes what it put there at the next sync and leaves Codex.
ok 200 DELETE /api/agents/mixed-pi '{"confirm_name":"Mixed Pi","hosts":["test-host"]}'
apply sync agents-mixed
line 'removed agent mixed-pi and its credentials'
only_in "$pi_key"
on_host sh -c "test ! -e $mix/.pi && test ! -e $mix/.local/bin/pi && test ! -e $mix/.local/share/clawrium/pi && test -x $mix/.local/bin/codex"
# A Pi agent on its own, removed with the sandbox's user space.
ok 200 DELETE /api/agents/mixed-codex '{"confirm_name":"Mixed Codex","hosts":["test-host"]}'
ok 201 POST /api/agents '{"name":"Lone Pi","type":"pi","sandbox":"agents-mixed","providers":["pi key"]}'
apply sync agents-mixed
line 'agent Lone Pi: the model answered'
on_host sh -c "test ! -e $mix/.codex && test ! -e $mix/.local/bin/codex"
only_in "$pi_key" "$agent_dir/auth.json"
start uninstall agents-mixed; finished succeeded
line 'agent Lone Pi: removing it and its credentials'
only_in "$pi_key"

# No credential is in a response, a log or the database.
dc logs --no-color >"$tmp/logs" 2>&1
dc exec -T db pg_dump -U clawrium clawrium >"$tmp/database"
for value in "$key" "$spare" "$next_key" "$token" "$next_token" "$during" "$after" \
  "$pi_key" "$router" "$claude" "$mixed" "$router_next" "$claude_next" "$mixed_next"; do
  for surface in "$tmp/responses" "$tmp/logs" "$tmp/database"; do
    if grep -Fq -- "$value" "$surface"; then echo "a credential reached ${surface##*/}" >&2; exit 1; fi
  done
done
held=
"$harness" release
echo 'sandbox agents API acceptance passed'
