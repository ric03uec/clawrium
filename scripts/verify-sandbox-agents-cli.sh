#!/usr/bin/env bash
# #1178 clawctl acceptance with the compiled client, run inside an owned
# host-operations Compose project: sandbox install, sync, uninstall and logs
# with their agent steps on the test host, what they print and how they exit,
# and the same operations followed over HTTP. Credentials are made up.
set -Eeuo pipefail
trap 'printf "VERIFY_SANDBOX_AGENTS_CLI_ERROR line=%s\n" "$LINENO" >&2' ERR
root=$(cd "$(dirname "$0")/.." && pwd)
: "${CLAWRIUM_HOSTOPS_URL:?}" "${CLAWRIUM_HOSTOPS_PASSWORD:?}" "${CLAWRIUM_HOSTOPS_PROJECT:?}"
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
base=$CLAWRIUM_HOSTOPS_URL; cookie=$tmp/cookie
bin=$tmp/clawctl; export CLAWRIUM_CONFIG_DIR=$tmp/config
go build -o "$bin" "$root/backend/client/cmd/clawctl"; cli(){ "$bin" "$@"; }
seen=$tmp/output
# run NAME ARGS... keeps the output of a command that must succeed.
run() { local name=$1; shift; cli "$@" >"$tmp/$name" 2>&1 || { cat "$tmp/$name" >&2; return 1; }; cat "$tmp/$name" >>"$seen"; }
has() { grep -Fq -- "$2" "$tmp/$1" || { echo "missing: $2" >&2; cat "$tmp/$1" >&2; return 1; }; }
rejected() { # REASON ARGS...
  local reason=$1; shift
  if cli "$@" >"$tmp/rejected" 2>&1; then echo "expected a non-zero exit: $*" >&2; return 1; fi
  cat "$tmp/rejected" >>"$seen"
  grep -Fq -- "$reason" "$tmp/rejected" || { echo "$*: missing reason $reason" >&2; cat "$tmp/rejected" >&2; return 1; }
}
sign_in() { curl -fsS -c "$cookie" -H 'Content-Type: application/json' --data "{\"username\":\"admin\",\"password\":\"$CLAWRIUM_HOSTOPS_PASSWORD\"}" "$base/api/auth/sign-in" >/dev/null; }
api() { curl -fsS -b "$cookie" "$@"; }
on_host() { "$harness" exec "$@"; }
holding() { on_host sh -c 'grep -rlaF -e "$1" / --exclude-dir=proc --exclude-dir=sys --exclude-dir=dev 2>/dev/null | sort | tr "\n" " "' sh "$1"; }
only_in() { local value=$1 got; shift; got=$(holding "$value"); test "$got" = "${*:+$* }" || { echo "expected a credential only in [$*], found [$got]" >&2; return 1; }; }
apply() { run "$1" sandbox "$1" "agents-cli-$2" --host test-host; }
state() { run pair sandbox describe "agents-cli-$1"; grep -Eq "^Host: test-host \($2(:[^)]*)?( at [^)]*)?\)\$" "$tmp/pair" || { echo "agents-cli-$1 is not $2" >&2; cat "$tmp/pair" >&2; return 1; }; }
# The operation a command started is the newest one of its sandbox.
asked() { curl -fsS "$model/requests" | jq -r --arg c "$1" '[.requests[]|select(.method=="POST" and (.path|endswith("/responses")) and .credential==$c)]|length'; }
newest() { api "$base/api/sandboxes/agents-cli-$1/logs?host=test-host" | jq -c '.operations[0]'; }

cli server set "$base" >/dev/null
rejected 'not signed in' sandbox install anything --host test-host
rejected 'not signed in' sandbox sync anything --host test-host
printf '%s\n' "$CLAWRIUM_HOSTOPS_PASSWORD" | cli sign-in --password-stdin >/dev/null
sign_in

"$harness" acquire
held=1
model=$("$harness" model-url)
random() { od -An -N8 -tx1 /dev/urandom | tr -d ' \n'; }
key=sk-host-cli-$(random); next=sk-host-next-$(random)
"$harness" signin "cli-$(random)" >"$tmp/auth.json"; token=$(jq -r .tokens.access_token "$tmp/auth.json")
printf '%s\n' "$key" | run p1 provider create 'cli host key' --type codex-api-key --model gpt-6.3-astra
run p2 provider create 'cli host sign-in' --type codex-chatgpt --model gpt-6.3-astra --file "$tmp/auth.json"
for name in one two three; do run sandbox sandbox create "agents cli $name"; done
run a1 agent create 'Cli Both' --type codex --sandbox agents-cli-one --provider 'cli host key' --provider 'cli host sign-in' --default-provider 'cli host sign-in'
run a2 agent create 'Cli Bare' --type codex --sandbox agents-cli-two

# Install prints the agent steps and, for an agent with no provider, a warning.
apply install one
for text in 'agent Cli Both: installed codex 0.180.0' 'agent Cli Both: requesting model gpt-6.3-astra through provider cli host sign-in' 'agent Cli Both: the model answered' 'sandbox install succeeded'; do has install "$text"; done
if grep -q '^Warning:' "$tmp/install"; then exit 1; fi
one=/home/claw-agents-cli-one
on_host cat "$one/.codex/auth.json" | cmp - "$tmp/auth.json"
on_host cat "$one/.codex/providers/cli host key.json" | jq -e --arg k "$key" '.OPENAI_API_KEY==$k' >/dev/null
only_in "$token" "$one/.codex/auth.json"; only_in "$key" "$one/.codex/providers/cli host key.json"
apply install two
has install 'Warning: agent Cli Bare has no provider and cannot reach a model'
state one installed; state two installed
run describe sandbox describe agents-cli-two
has describe 'Warning on test-host: agent Cli Bare has no provider and cannot reach a model'
has describe 'Agent: Cli Bare (codex, created (it has no provider), default provider none)'
run host host describe test-host
for text in 'Sandbox: agents cli one (installed' '  Agent: Cli Both (codex 0.180.0)' '  Agent: Cli Bare (codex 0.180.0)' '  Warning: agent Cli Bare has no provider'; do has host "$text"; done
run logs sandbox logs agents-cli-one --host test-host; has logs 'agent Cli Both: the model answered'
run hostlogs host logs test-host; has hostlogs 'sandbox agents cli one install succeeded'; has hostlogs 'agent Cli Both: the model answered'

# An unanswered model request exits zero and warns, naming the agent and step.
jq -nc --arg c "$token" '{credential:$c,reason:"revoked for this test"}' | curl -fsS --data @- "$model/refuse" >/dev/null
apply sync one; has sync 'Warning: agent Cli Both: request to the model: '
state one installed; state two installed
jq -nc --arg c "$token" '{credential:$c}' | curl -fsS --data @- "$model/accept" >/dev/null
apply sync one; state one installed
# An unchanged sync asks the model again. Sandboxes with no provider and with
# no agents sync too, without a request.
requests=$(asked "$token"); apply sync one; test "$(asked "$token")" = "$((requests + 1))"
requests=$(curl -fsS "$model/requests" | jq '.requests|length')
apply sync two; has sync 'Warning: agent Cli Bare has no provider and cannot reach a model'
apply install three; apply sync three; state three installed
if grep -q 'agent ' "$tmp/sync"; then exit 1; fi
test "$(curl -fsS "$model/requests" | jq '.requests|length')" = "$requests"
run edit agent edit cli-both --version 9.9.9
rejected 'agent Cli Both: installing: codex 9.9.9 was not found in the package registry' sandbox sync agents-cli-one --host test-host
run edit agent edit cli-both --version 0.179.0
apply sync one; has sync 'agent Cli Both: installed codex 0.179.0'
test "$(on_host "$one/.local/bin/codex" --version | awk '{print $2}')" = 0.179.0

# Followed from another surface: the same state, reason and log.
record=$(newest one); id=$(jq -r .id <<<"$record")
run logs sandbox logs agents-cli-one --host test-host
has logs "$id succeeded"
jq -r '.lines[]' <<<"$record" | while IFS= read -r line; do has logs "$line"; has sync "$line" || [[ "$line" == 'sandbox sync succeeded' ]]; done
# Started over HTTP, read with clawctl.
started=$(api -H 'Content-Type: application/json' --data '{"host":"test-host"}' "$base/api/sandboxes/agents-cli-one/sync" | jq -r .operation.id)
for _ in $(seq 1 300); do test "$(newest one | jq -r .status)" = running || break; sleep 0.2; done
run logs sandbox logs agents-cli-one --host test-host; has logs "$started succeeded"

# Replaced, taken off and removed credentials leave the machine at a sync.
printf '%s\n' "$next" | run edit provider edit 'cli host key' --credential
state one configured
apply sync one
only_in "$key"; only_in "$next" "$one/.codex/providers/cli host key.json"
run edit agent edit cli-both --remove-provider 'cli host sign-in'
apply sync one
only_in "$token"
run delete provider delete 'cli host key' --yes
apply sync one
has sync 'Warning: agent Cli Both has no provider and cannot reach a model'
only_in "$next"

# A change while an install runs leaves the sandbox Configured; an
# interruption leaves it Failed, and clawctl exits non-zero for it.
printf '%s\n' "$key" | run p3 provider create 'cli host again' --type codex-api-key --model gpt-6.3-astra
run edit agent edit cli-both --remove-provider 'cli host key' --add-provider 'cli host again'
"$harness" hold-model /responses
cli sandbox sync agents-cli-one --host test-host >"$tmp/during" 2>&1 & syncing=$!
"$harness" model-reached
run edit agent delete cli-both --yes
"$harness" release-model
wait "$syncing"
state one configured
apply sync one; has sync 'removed agent cli-both and its credentials'
only_in "$key"
run a3 agent create 'Cli Again' --type codex --sandbox agents-cli-one --provider 'cli host again'
"$harness" hold-model /responses
cli sandbox sync agents-cli-one --host test-host >"$tmp/during" 2>&1 & syncing=$!
"$harness" model-reached
"$harness" interrupt disconnect
if wait "$syncing"; then echo 'an interrupted sync exited zero' >&2; exit 1; fi
has during 'sandbox sync failed: agent Cli Again: request to the model: the connection to the host was lost'
"$harness" release-model
state one failed
apply sync one; state one installed
"$harness" hold-model /responses
cli sandbox sync agents-cli-one --host test-host >"$tmp/during" 2>&1 & syncing=$!
"$harness" model-reached
"$harness" interrupt restart
if wait "$syncing"; then echo 'a sync cut off by a restart exited zero' >&2; exit 1; fi
"$harness" release-model
printf '%s\n' "$CLAWRIUM_HOSTOPS_PASSWORD" | cli sign-in --password-stdin >/dev/null
sign_in
state one failed
run logs sandbox logs agents-cli-one --host test-host; has logs 'workflow interrupted by kernel restart'
apply sync one; state one installed

# Uninstalling takes the agents and their credentials with the user space.
apply uninstall one
has uninstall 'agent Cli Again: removing it and its credentials'
on_host sh -c "! getent passwd claw-agents-cli-one && test ! -e $one"
only_in "$key"

# #1204: a Codex and a Pi agent in one sandbox, installed and synced by
# clawctl. Pi takes each of its three types as the default in turn.
asked_at() { curl -fsS "$model/requests" | jq -r --arg c "$2" --arg p "$1" '[.requests[]|select(.method=="POST" and (.path|endswith($p)) and .credential==$c)]|length'; }
pi_key=sk-host-cli-pi-$(random); router=sk-host-cli-router-$(random); claude=sk-host-cli-claude-$(random)
printf '%s\n' "$pi_key" | run q1 provider create 'cli pi key' --type codex-api-key --model gpt-6-sol
printf '%s\n' "$router" | run q2 provider create 'cli pi router' --type openrouter-api-key --model fixture/alpha
printf '%s\n' "$claude" | run q3 provider create 'cli pi claude' --type claude-api-key --model claude-fixture-opus
run mixed sandbox create 'agents cli mixed'
run q4 agent create 'Cli Codex' --type codex --sandbox agents-cli-mixed --provider 'cli host again'
run q5 agent create 'Cli Pi' --type pi --sandbox agents-cli-mixed --provider 'cli pi router' --provider 'cli pi claude' --provider 'cli pi key'
apply install mixed
for text in 'agent Cli Codex: the model answered' 'agent Cli Pi: installed pi 1.11.0' 'agent Cli Pi: requesting model fixture/alpha through provider cli pi router' 'agent Cli Pi: the model answered'; do has install "$text"; done
mix=/home/claw-agents-cli-mixed; agent_dir=$mix/.pi/agent
test "$(asked_at /chat/completions "$router")" = 1
only_in "$router" "$agent_dir/auth.json"; only_in "$claude" "$agent_dir/providers/cli pi claude.json"; only_in "$pi_key" "$agent_dir/providers/cli pi key.json"
run logs sandbox logs agents-cli-mixed --host test-host; has logs 'agent Cli Pi: the model answered'
run describe sandbox describe agents-cli-mixed
has describe 'Agent: Cli Pi (pi, configured, default provider cli pi router) version 1.11.0, providers cli pi router, cli pi claude, cli pi key'
# One agent that fails does not hide the other's result.
run edit agent edit cli-pi --version 9.9.9
rejected 'agent Cli Pi: installing: pi 9.9.9 was not found among its published releases' sandbox sync agents-cli-mixed --host test-host
has rejected 'agent Cli Codex: the model answered'
run describe sandbox describe agents-cli-mixed
has describe 'Host: test-host (failed: agent Cli Pi: installing: pi 9.9.9 was not found among its published releases'
run edit agent edit cli-pi --version 1.11.0 --default-provider 'cli pi claude'
apply sync mixed; has sync 'agent Cli Pi: requesting model claude-fixture-opus through provider cli pi claude'
test "$(asked_at /v1/messages "$claude")" = 1
# Updating, replacing the credential of and removing a provider Pi holds needs
# the same sync a Codex agent's provider does.
router_next=sk-host-cli-router-next-$(random); claude_next=sk-host-cli-claude-next-$(random)
for each in "cli pi router|$router_next|fixture/gamma" "cli pi claude|$claude_next|claude-fixture-haiku"; do
  IFS='|' read -r provider next_credential next_model <<<"$each"
  printf '%s\n' "$next_credential" | run edit provider edit "$provider" --credential
  has edit 'clawctl sandbox sync agents-cli-mixed --host test-host'; state mixed configured
  apply sync mixed
  run edit provider edit "$provider" --model "$next_model"
  has edit 'clawctl sandbox sync agents-cli-mixed --host test-host'; state mixed configured
  apply sync mixed
done
only_in "$router"; only_in "$claude"
only_in "$router_next" "$agent_dir/providers/cli pi router.json"; only_in "$claude_next" "$agent_dir/auth.json"
for provider in 'cli pi router' 'cli pi claude'; do
  run delete provider delete "$provider" --yes
  has delete 'clawctl sandbox sync agents-cli-mixed --host test-host'; state mixed configured
  run agentd agent describe cli-pi; has agentd 'State: failed'
  apply sync mixed
done
only_in "$router_next"; only_in "$claude_next"
only_in "$pi_key" "$agent_dir/auth.json"
run q6 agent delete cli-pi --yes
apply sync mixed; has sync 'removed agent cli-pi and its credentials'
only_in "$pi_key"
on_host sh -c "test ! -e $mix/.pi && test -x $mix/.local/bin/codex"
apply uninstall mixed

# #1205: a Claude Code agent from clawctl, alone in a sandbox and then beside
# Codex and Pi.
cc_key=sk-host-cli-cc-$(random); cc_spare=sk-host-cli-ccspare-$(random); trio_codex=sk-host-cli-triocodex-$(random); trio_pi=sk-host-cli-triopi-$(random)
printf '%s\n' "$cc_key" | run c1 provider create 'cli cc key' --type claude-api-key --model claude-fixture-opus
printf '%s\n' "$cc_spare" | run c2 provider create 'cli cc spare' --type claude-api-key --model claude-fixture-haiku
printf '%s\n' "$trio_codex" | run c3 provider create 'cli trio codex' --type codex-api-key --model gpt-6-sol
printf '%s\n' "$trio_pi" | run c4 provider create 'cli trio pi' --type codex-api-key --model gpt-6-sol
run trio sandbox create 'agents cli claude'
rejected 'provider "cli trio codex" is of type codex-api-key, which a claude-code agent does not accept; accepted provider types: claude-api-key' \
  agent create 'Cli Claude' --type claude-code --sandbox agents-cli-claude --provider 'cli trio codex'
run c5 agent create 'Cli Claude' --type claude-code --sandbox agents-cli-claude --provider 'cli cc key' --provider 'cli cc spare'
apply install claude
for text in 'agent Cli Claude: installed claude 2.1.352' 'agent Cli Claude: requesting model claude-fixture-opus through provider cli cc key' 'agent Cli Claude: the model answered' 'sandbox install succeeded'; do has install "$text"; done
cc=/home/claw-agents-cli-claude
test "$(asked_at /v1/messages "$cc_key")" = 1
only_in "$cc_key" "$cc/.claude/clawrium/api-key"; only_in "$cc_spare" "$cc/.claude/clawrium/providers/cli cc spare.key"
run c6 agent create 'Cli Trio Codex' --type codex --sandbox agents-cli-claude --provider 'cli trio codex'
run c7 agent create 'Cli Trio Pi' --type pi --sandbox agents-cli-claude --provider 'cli trio pi'
apply sync claude
for agent in 'Cli Claude' 'Cli Trio Codex' 'Cli Trio Pi'; do has sync "agent $agent: the model answered"; done
run describe sandbox describe agents-cli-claude
has describe 'Agent: Cli Claude (claude-code, configured, default provider cli cc key) version 2.1.352, providers cli cc key, cli cc spare'
# One agent that fails does not hide the others' results.
run edit agent edit cli-claude --version 9.9.9
rejected 'agent Cli Claude: installing: claude 9.9.9 was not found among its published releases' sandbox sync agents-cli-claude --host test-host
has rejected 'agent Cli Trio Codex: the model answered'; has rejected 'agent Cli Trio Pi: the model answered'
run describe sandbox describe agents-cli-claude
has describe 'Host: test-host (failed: agent Cli Claude: installing: claude 9.9.9 was not found among its published releases'
run edit agent edit cli-claude --version 2.1.352
apply sync claude
# Updating, replacing the credential of and removing a Claude provider that
# Claude Code holds needs the same sync, with the same effect, as Codex's.
cc_next=sk-host-cli-ccnext-$(random); codex_next=sk-host-cli-triocodexnext-$(random)
for each in "cli cc key|$cc_next|claude-fixture-sonnet" "cli trio codex|$codex_next|gpt-6-luna"; do
  IFS='|' read -r provider next_credential next_model <<<"$each"
  printf '%s\n' "$next_credential" | run edit provider edit "$provider" --credential
  has edit 'clawctl sandbox sync agents-cli-claude --host test-host'; state claude configured
  apply sync claude
  run edit provider edit "$provider" --model "$next_model"
  has edit 'clawctl sandbox sync agents-cli-claude --host test-host'; state claude configured
  apply sync claude
done
only_in "$cc_key"; only_in "$trio_codex"
only_in "$cc_next" "$cc/.claude/clawrium/api-key"; only_in "$codex_next" "$cc/.codex/auth.json"
for each in 'cli cc key|cli-claude' 'cli trio codex|cli-trio-codex'; do
  IFS='|' read -r provider agent <<<"$each"
  run delete provider delete "$provider" --yes
  has delete 'clawctl sandbox sync agents-cli-claude --host test-host'; state claude configured
  run agentd agent describe "$agent"; has agentd 'State: failed'
  apply sync claude
done
only_in "$cc_next"; only_in "$codex_next"
on_host cat "$cc/.claude/clawrium/api-key" | grep -Fxq -- "$cc_spare"
# Deleting it takes what it put there at the next sync and leaves the others.
run c8 agent delete cli-claude --yes
apply sync claude; has sync 'removed agent cli-claude and its credentials'
only_in "$cc_spare"
on_host sh -c "test ! -e $cc/.claude && test ! -e $cc/.claude.json && test ! -e $cc/.local/bin/claude && test ! -e $cc/.local/share/clawrium/claude && test -x $cc/.local/bin/codex && test -x $cc/.local/bin/pi"
apply uninstall claude

for value in "$key" "$next" "$token" "$pi_key" "$router" "$claude" "$router_next" "$claude_next" \
  "$cc_key" "$cc_spare" "$cc_next" "$trio_codex" "$codex_next" "$trio_pi"; do
  if grep -Fq -- "$value" "$seen" || grep -rFq -- "$value" "$CLAWRIUM_CONFIG_DIR"; then echo 'a credential reached clawctl' >&2; exit 1; fi
done
held=
"$harness" release
echo 'sandbox agents CLI acceptance passed'
