#!/usr/bin/env bash
# #1174 clawctl acceptance with the compiled client, run inside an owned
# host-operations Compose project: Codex agents in sandboxes, their providers,
# the rejections and the sandbox becoming Configured on the test host. Then
# #1175: changing and deleting agents, and sandboxes with agents.
set -Eeuo pipefail
trap 'printf "VERIFY_AGENT_CLI_ERROR line=%s\n" "$LINENO" >&2' ERR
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
harness=$root/scripts/test-host.sh
bin=$tmp/clawctl; export CLAWRIUM_CONFIG_DIR=$tmp/config
go build -o "$bin" "$root/backend/client/cmd/clawctl"; cli(){ "$bin" "$@"; }
# run NAME ARGS... keeps the output of a command that must succeed.
run() { local name=$1; shift; cli "$@" >"$tmp/$name" 2>&1 || { cat "$tmp/$name" >&2; return 1; }; }
has() { grep -Fxq -- "$2" "$tmp/$1" || { echo "missing line: $2" >&2; cat "$tmp/$1" >&2; return 1; }; }
rejected() { # REASON ARGS...
  local reason=$1; shift
  if cli "$@" >"$tmp/rejected" 2>&1; then echo "expected a non-zero exit: $*" >&2; return 1; fi
  grep -Fq -- "$reason" "$tmp/rejected" || { echo "$*: missing reason $reason" >&2; cat "$tmp/rejected" >&2; return 1; }
}

cli server set "$CLAWRIUM_HOSTOPS_URL" >/dev/null
rejected 'not signed in' agent get
rejected 'not signed in' agent create x --type codex --sandbox y
printf '%s\n' "$CLAWRIUM_HOSTOPS_PASSWORD" | cli sign-in --password-stdin >/dev/null

run types agent get --types
grep -Eq '^codex Codex default-version=[0-9.]+ provider-types=codex-api-key,codex-chatgpt$' "$tmp/types"
version=$(sed -n 's/.*default-version=\([0-9.]*\) .*/\1/p' "$tmp/types")

"$harness" acquire
held=1
run one sandbox create 'agent cli one'; has one 'Agents: none'
run two sandbox create 'agent cli two'
run install sandbox install agent-cli-one --host test-host
apply() { run sync sandbox sync agent-cli-one --host test-host; pair installed; }
pair() { run pair sandbox describe agent-cli-one; grep -Eq "^Host: test-host \($1( at [^)]*)?\)\$" "$tmp/pair" || { cat "$tmp/pair" >&2; return 1; }; }
pair installed

"$harness" signin agent-cli >"$tmp/auth.json"
run p1 provider create 'agent cli sign-in' --type codex-chatgpt --model gpt-6.3-astra --file "$tmp/auth.json"
printf 'sk-fixture-agent-cli-1\n' | run p2 provider create 'agent cli-key' --type codex-api-key --model gpt-6.3-astra
printf 'sk-fixture-agent-cli-2\n' | run p3 provider create 'agent cli spare' --type codex-api-key --model gpt-6.3-astra

# A key refused when clawctl creates a provider is one failed entry.
activity() { curl -fsS -b "$tmp/cookie" "$CLAWRIUM_HOSTOPS_URL/api/activity?size=50" >"$tmp/activity"; }
jq -nc --arg p "$CLAWRIUM_HOSTOPS_PASSWORD" '{username:"admin",password:$p}' |
  curl -fsS -c "$tmp/cookie" -H 'Content-Type: application/json' --data @- "$CLAWRIUM_HOSTOPS_URL/api/auth/sign-in" >/dev/null
refused=sk-$(od -An -N12 -tx1 /dev/urandom | tr -d ' \n')
jq -nc --arg c "$refused" '{credential:$c,reason:"this key was turned away"}' | curl -fsS --data @- "$("$harness" model-url)/refuse" >/dev/null
activity; since=$(jq '.activity[0].id // 0' "$tmp/activity")
printf '%s\n' "$refused" | rejected 'this key was turned away' provider create 'agent cli refused' --type codex-api-key --model gpt-6.3-astra
activity
jq -e --argjson since "$since" '[.activity[]|select(.id>$since)|[.type,.name,.summary,.result]]==[["provider","agent cli refused","Created","failed"]]' "$tmp/activity" >/dev/null ||
  { cat "$tmp/activity" >&2; exit 1; }

run create agent create 'Cli Reviewer' --type codex --sandbox 'agent cli one' --description 'from clawctl'
# #1213: what clawctl did is in the activity, and clawctl itself lists none.
activity
jq -e '.activity[0]|[.type,.name,.summary,.result]==["agent","Cli Reviewer","Created","succeeded"]' "$tmp/activity" >/dev/null ||
  { cat "$tmp/activity" >&2; exit 1; }
run totals dashboard
grep -Eq '^Agents: [0-9]+ \([0-9]+ installed\)$' "$tmp/totals" || { cat "$tmp/totals" >&2; exit 1; }
if grep -Eiq 'activity|Cli Reviewer' "$tmp/totals"; then echo 'clawctl dashboard lists activity' >&2; cat "$tmp/totals" >&2; exit 1; fi
run help --help
grep -Eq '^ +dashboard +show fleet totals$' "$tmp/help" || { cat "$tmp/help" >&2; exit 1; }
for line in 'Name: Cli Reviewer' 'Identifier: cli-reviewer' 'Type: codex' "Version: $version" 'Description: from clawctl' \
  'State: created (it has no provider)' 'Sandbox: agent cli one (agent-cli-one)' 'Default provider: none' \
  'Warning: this agent has no provider' 'Sandbox on hosts: 1 configured' 'Host: test-host (configured)'; do
  has create "$line"
done
pair configured

rejected 'already has a Codex agent' agent create second --type codex --sandbox agent-cli-one
rejected 'already exists' agent create 'Cli Reviewer' --type codex --sandbox agent-cli-two
rejected 'supported types: codex, pi' agent create other --type claude --sandbox agent-cli-two
rejected 'sandbox not found' agent create other --type codex --sandbox absent
rejected '--sandbox is required' agent create other --type codex
rejected 'unknown option --host' agent create other --type codex --sandbox agent-cli-two --host test-host
rejected 'provider "absent" not found' agent create other --type codex --sandbox agent-cli-two --provider absent
rejected 'is not one of' agent create other --type codex --sandbox agent-cli-two --default-provider 'agent cli-key'
rejected 'agent not found' agent describe other

run second agent create 'cli second' --type codex --sandbox agent-cli-two --version 0.1.0 --provider 'agent cli-key' --provider 'agent cli sign-in'
for line in 'Version: 0.1.0' 'State: configured' 'Default provider: agent cli-key' 'Provider: agent cli-key (codex-api-key) (default) model gpt-6.3-astra, status valid' \
  'Provider: agent cli sign-in (codex-chatgpt) model gpt-6.3-astra, status valid' 'Sandbox on hosts: no hosts'; do
  has second "$line"
done

apply
run edit agent edit cli-reviewer --add-provider 'agent cli-key' --add-provider 'agent cli sign-in' --add-provider 'agent cli spare'
has edit 'State: configured'; has edit 'Default provider: agent cli-key'
pair configured
apply
run edit agent edit 'Cli Reviewer' --default-provider 'agent cli sign-in'
has edit 'Provider: agent cli sign-in (codex-chatgpt) (default) model gpt-6.3-astra, status valid'
pair configured
apply
rejected 'already has provider' agent edit cli-reviewer --add-provider 'agent cli spare'
rejected 'provider "absent" not found' agent edit cli-reviewer --add-provider absent
rejected 'does not have provider' agent edit cli-reviewer --remove-provider absent
rejected 'is not one of' agent edit cli-reviewer --default-provider absent
rejected 'cannot be moved to another sandbox' agent edit cli-reviewer --sandbox agent-cli-two
pair installed
run edit agent edit cli-reviewer --remove-provider 'agent cli sign-in'
has edit 'Default provider: agent cli spare'
pair configured
apply
run edit agent edit cli-reviewer --remove-provider 'agent cli spare' --remove-provider 'agent cli-key'
has edit 'State: created (it has no provider)'; has edit 'Warning: this agent has no provider'
pair configured

compose=(docker compose -p "$CLAWRIUM_HOSTOPS_PROJECT" -f "$root/build/docker-compose.yml" -f "$root/build/docker-compose.test.yml" -f "$root/build/docker-compose.host-operations.yml")
test -z "${CLAWRIUM_VERIFIER_IMAGE:-}" || compose+=(-f "$root/build/docker-compose.verifier.yml")
test -z "${CLAWRIUM_HOSTOPS_COMPOSE_OVERRIDE:-}" || compose+=(-f "$CLAWRIUM_HOSTOPS_COMPOSE_OVERRIDE")
sql() { "${compose[@]}" --env-file /dev/null exec -T db psql -v ON_ERROR_STOP=1 -U clawrium -d clawrium -Atqc "$1"; }
# A provider of a type Codex does not accept.
printf 'sk-fixture-agent-router\n' | run p4 provider create 'agent router' --type openrouter-api-key --model fixture/alpha
reason='provider "agent router" is of type openrouter-api-key, which a codex agent does not accept; accepted provider types: codex-api-key, codex-chatgpt'
rejected "$reason" agent edit cli-reviewer --add-provider 'agent router'
run p5 provider delete 'agent router' --yes
run types agent get --types
has types 'codex Codex default-version=0.180.0 provider-types=codex-api-key,codex-chatgpt'
has types 'pi Pi default-version=1.11.0 provider-types=claude-api-key,codex-api-key,openrouter-api-key'
has types 'claude-code Claude Code default-version=2.1.352 provider-types=claude-api-key'
test "$(wc -l <"$tmp/types")" = 3
run edit agent edit cli-reviewer --add-provider 'agent cli-key'

# Shown with its state wherever it is.
run list agent get
has list 'Cli Reviewer type=codex state=configured default-provider=agent cli-key sandbox=agent cli one hosts=1 configured'
has list 'cli second type=codex state=configured default-provider=agent cli-key sandbox=agent cli two hosts=no hosts'
run filtered agent get --sandbox 'agent cli two'
test "$(wc -l <"$tmp/filtered")" = 1; grep -Fq 'cli second ' "$tmp/filtered"
rejected 'sandbox not found' agent get --sandbox absent
run sandbox sandbox describe agent-cli-one
has sandbox 'Agent: Cli Reviewer (codex, configured, default provider agent cli-key) version 0.180.0, providers agent cli-key'
run provider provider describe 'agent cli-key'
has provider 'Agent: Cli Reviewer (sandbox agent cli one, configured) type codex'
has provider 'Agent: cli second (sandbox agent cli two, configured) type codex'

# Same result: each agent reads the same over HTTP as from clawctl.
printf '%s\n' "$CLAWRIUM_HOSTOPS_PASSWORD" | jq -Rc '{username:"admin",password:.}' |
  curl -fsS -c "$tmp/cookie" -H 'Content-Type: application/json' --data @- "$CLAWRIUM_HOSTOPS_URL/api/auth/sign-in" >/dev/null
for id in cli-reviewer cli-second; do
  curl -fsS -b "$tmp/cookie" "$CLAWRIUM_HOSTOPS_URL/api/agents/$id" >"$tmp/http"
  run same agent describe "$id"
  jq -r '.agent | "Name: \(.name)", "Identifier: \(.identifier)", "Type: \(.type)", "Sandbox: \(.sandbox.name) (\(.sandbox.identifier))",
    "Version: \(.version)", "State: \(.state)", "Default provider: \(.default_provider)",
    (.providers[] | "Provider: \(.name) (\(.type))" + (if .default then " (default)" else "" end)
      + (if (.model // "") == "" then "" else " model \(.model), status \(if (.status // "") == "" then "not tested" else .status end)" end))' "$tmp/http" >"$tmp/expected"
  while IFS= read -r line; do has same "$line"; done <"$tmp/expected"
  test "$(grep -c '^Provider: ' "$tmp/same")" = "$(jq '.agent.providers|length' "$tmp/http")"
done

# #1175: an operator changes or deletes an agent.
sync_line='Needs sync: test-host. Run: clawctl sandbox sync agent-cli-one --host test-host'
unsynced() { ! grep -q '^Needs sync:' "$tmp/$1" || { cat "$tmp/$1" >&2; return 1; }; }
apply

run edit agent edit cli-reviewer --name 'Cli Renamed' --description 'renamed from clawctl'
has edit 'Name: Cli Renamed'; has edit 'Identifier: cli-reviewer'; has edit 'Description: renamed from clawctl'; unsynced edit
run edit agent edit 'Cli Renamed' --description ''
has edit 'Description: none'; unsynced edit
pair installed
rejected 'already exists' agent edit cli-reviewer --name 'cli second'
rejected 'must not contain' agent edit cli-reviewer --name a/b
rejected 'version must look like' agent edit cli-reviewer --version latest
run edit agent edit cli-reviewer --version 0.179.0
has edit 'Version: 0.179.0'; has edit "$sync_line"
pair configured
# The command it names applies the change.
read -ra named <<<"${sync_line#*Run: clawctl }"
run named "${named[@]}"
pair installed

printf 'nope\n' | rejected 'deletion declined' agent delete cli-reviewer
rejected 'read deletion confirmation' agent delete cli-reviewer </dev/null
rejected 'usage is agent delete' agent delete cli-reviewer --force
rejected 'agent not found' agent delete absent --yes
pair installed
printf 'Cli Renamed\n' | run delete agent delete cli-reviewer
grep -Fq 'Sandbox agent cli one of agent Cli Renamed is installed on hosts: test-host' "$tmp/delete"
grep -Fq 'Deleted agent: Cli Renamed' "$tmp/delete"; has delete "$sync_line"
pair configured
rejected 'agent not found' agent describe cli-reviewer
test "$(curl -s -o /dev/null -w '%{http_code}' -b "$tmp/cookie" "$CLAWRIUM_HOSTOPS_URL/api/agents/cli-reviewer")" = 404
run sandbox sandbox describe agent-cli-one; has sandbox 'Agents: none'
run provider provider describe 'agent cli-key'; has provider 'Agent: cli second (sandbox agent cli two, configured) type codex'
apply

# Another client changes the agent while the confirmation is open.
mkfifo "$tmp/answer"
cli agent delete cli-second <"$tmp/answer" >"$tmp/stale" 2>&1 & deleting=$!
exec 9>"$tmp/answer"
for _ in $(seq 1 100); do grep -q 'to confirm deletion' "$tmp/stale" && break; sleep 0.1; done
grep -Fq 'is installed on hosts: none' "$tmp/stale"
run edit agent edit cli-second --name 'cli moved' --version 2.0.0
unsynced edit
printf 'cli second\n' >&9
exec 9>&-
if wait "$deleting"; then echo 'a stale confirmation was accepted' >&2; exit 1; fi
grep -Fq 'must match the agent name "cli moved"' "$tmp/stale"
run delete agent delete cli-second --yes
grep -Fq 'Deleted agent: cli moved' "$tmp/delete"; unsynced delete

# #1204: a Pi agent is created, changed and deleted from clawctl the same way.
# It takes the three API-key types and not the ChatGPT sign-in.
printf 'sk-fixture-agent-pi-router\n' | run p6 provider create 'agent pi router' --type openrouter-api-key --model fixture/alpha
printf 'sk-fixture-agent-pi-claude\n' | run p7 provider create 'agent pi claude' --type claude-api-key --model claude-fixture-opus
pi_reason='provider "agent cli sign-in" is of type codex-chatgpt, which a pi agent does not accept; accepted provider types: claude-api-key, codex-api-key, openrouter-api-key'
rejected "$pi_reason" agent create 'cli pi' --type pi --sandbox agent-cli-one --provider 'agent cli sign-in'
run pi agent create 'cli pi' --type pi --sandbox agent-cli-one --provider 'agent pi router' --provider 'agent pi claude' --provider 'agent cli-key'
for line in 'Type: pi' 'Version: 1.11.0' 'State: configured' 'Default provider: agent pi router' \
  'Provider: agent pi claude (claude-api-key) model claude-fixture-opus, status valid'; do has pi "$line"; done
rejected 'already has a Pi agent' agent create 'second pi' --type pi --sandbox agent-cli-one
rejected "$pi_reason" agent edit cli-pi --add-provider 'agent cli sign-in'
run edit agent edit cli-pi --default-provider 'agent pi claude' --remove-provider 'agent cli-key'
has edit 'Default provider: agent pi claude'
run edit agent edit cli-pi --name "$(printf 'cli\342\200\256pi')"
has edit 'Name: cli\u202epi'
run list agent get; has list 'cli\u202epi type=pi state=configured default-provider=agent pi claude sandbox=agent cli one hosts=1 configured'
if grep -q "$(printf '\342\200\256')" "$tmp/list" "$tmp/edit"; then echo 'a format character was printed' >&2; exit 1; fi
curl -fsS -b "$tmp/cookie" "$CLAWRIUM_HOSTOPS_URL/api/agents/cli-pi" | jq -e '.agent|.type=="pi" and .default_provider=="agent pi claude" and [.providers[].name]==["agent pi router","agent pi claude"]' >/dev/null
printf 'cli\\u202epi\n' | run delete agent delete cli-pi
# The confirmation prompt is on the same line.
grep -Fq 'Deleted agent: cli\u202epi' "$tmp/delete"
run p8 provider delete 'agent pi router' --yes
run p9 provider delete 'agent pi claude' --yes

# #1205: a Claude Code agent takes a Claude API key and nothing else, and is
# created, changed and deleted from clawctl the same way.
printf 'sk-fixture-agent-claude\n' | run c1 provider create 'agent claude' --type claude-api-key --model claude-fixture-opus
printf 'sk-fixture-agent-claude-spare\n' | run c2 provider create 'agent claude spare' --type claude-api-key --model claude-fixture-haiku
printf 'sk-fixture-agent-router\n' | run c3 provider create 'agent router' --type openrouter-api-key --model fixture/alpha
for each in 'agent cli-key|codex-api-key' 'agent cli sign-in|codex-chatgpt' 'agent router|openrouter-api-key'; do
  IFS='|' read -r name type <<<"$each"
  claude_reason="provider \"$name\" is of type $type, which a claude-code agent does not accept; accepted provider types: claude-api-key"
  rejected "$claude_reason" agent create 'cli claude' --type claude-code --sandbox agent-cli-one --provider "$name"
done
run claude agent create 'cli claude' --type claude-code --sandbox agent-cli-one --provider 'agent claude' --provider 'agent claude spare'
for line in 'Type: claude-code' 'Version: 2.1.352' 'State: configured' 'Default provider: agent claude' \
  'Provider: agent claude spare (claude-api-key) model claude-fixture-haiku, status valid'; do has claude "$line"; done
rejected 'already has a Claude Code agent' agent create 'second claude' --type claude-code --sandbox agent-cli-one
rejected "$claude_reason" agent edit cli-claude --add-provider 'agent router'
run edit agent edit cli-claude --default-provider 'agent claude spare' --remove-provider 'agent claude'
has edit 'Default provider: agent claude spare'
run edit agent edit cli-claude --name "$(printf 'cli\342\200\256claude')"
has edit 'Name: cli\u202eclaude'
run list agent get; has list 'cli\u202eclaude type=claude-code state=configured default-provider=agent claude spare sandbox=agent cli one hosts=1 configured'
if grep -q "$(printf '\342\200\256')" "$tmp/list" "$tmp/edit"; then echo 'a format character was printed' >&2; exit 1; fi
curl -fsS -b "$tmp/cookie" "$CLAWRIUM_HOSTOPS_URL/api/agents/cli-claude" | jq -e '.agent|.type=="claude-code" and .default_provider=="agent claude spare" and [.providers[].name]==["agent claude spare"]' >/dev/null
printf 'cli\\u202eclaude\n' | run delete agent delete cli-claude
grep -Fq 'Deleted agent: cli\u202eclaude' "$tmp/delete"
for name in 'agent claude' 'agent claude spare' 'agent router'; do run c4 provider delete "$name" --yes; done

# The sandbox holds a new agent of the type, and takes it when it is deleted.
run create agent create 'cli again' --type codex --sandbox agent-cli-one --provider 'agent cli-key'
has create "$sync_line"
printf 'agent cli one\n' | run sandbox sandbox delete agent-cli-one
has sandbox 'Agents deleted with it: cli again'
rejected 'agent not found' agent describe cli-again
run provider provider describe 'agent cli-key'
if "$harness" exec sh -c 'getent passwd | grep -q "^claw-"'; then echo 'a sandbox account survived its delete' >&2; exit 1; fi

"$harness" release
held=
sql "DELETE FROM sandboxes WHERE identifier IN ('agent-cli-one','agent-cli-two'); DELETE FROM providers WHERE name LIKE 'agent %'"
printf 'agent CLI acceptance passed\n'
