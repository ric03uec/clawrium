#!/usr/bin/env bash
# #1177 clawctl acceptance with the compiled client, run inside an owned
# host-operations Compose project: removing a provider, its confirmation, the
# agents it leaves Failed, the sandboxes that become Configured on the test
# host, and recovering an agent. Credentials are made up.
set -Eeuo pipefail
trap 'printf "VERIFY_PROVIDER_REMOVE_CLI_ERROR line=%s\n" "$LINENO" >&2' ERR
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
bin=$tmp/clawctl; export CLAWRIUM_CONFIG_DIR=$tmp/config
go build -o "$bin" "$root/backend/client/cmd/clawctl"; cli(){ "$bin" "$@"; }
model=$("$harness" model-url)
seen=$tmp/output
# run NAME ARGS... keeps the output of a command that must succeed.
run() { local name=$1; shift; cli "$@" >"$tmp/$name" 2>&1 || { cat "$tmp/$name" >&2; return 1; }; cat "$tmp/$name" >>"$seen"; }
has() { grep -Fxq -- "$2" "$tmp/$1" || { echo "missing line: $2" >&2; cat "$tmp/$1" >&2; return 1; }; }
unsynced() { ! grep -q '^Needs sync:' "$tmp/$1" || { cat "$tmp/$1" >&2; return 1; }; }
rejected() { # REASON ARGS...
  local reason=$1; shift
  if cli "$@" >"$tmp/rejected" 2>&1; then echo "expected a non-zero exit: $*" >&2; return 1; fi
  cat "$tmp/rejected" >>"$seen"
  grep -Fq -- "$reason" "$tmp/rejected" || { echo "$*: missing reason $reason" >&2; cat "$tmp/rejected" >&2; return 1; }
}
secret() { printf 'fixture-remove-cli-%s-%s' "$1" "$(od -An -N8 -tx1 /dev/urandom | tr -d ' \n')"; }

cli server set "$CLAWRIUM_HOSTOPS_URL" >/dev/null
rejected 'not signed in' provider delete anything --yes
printf '%s\n' "$CLAWRIUM_HOSTOPS_PASSWORD" | cli sign-in --password-stdin >/dev/null

"$harness" acquire
held=1
key=sk-$(secret key); refresh=$(secret file)
"$harness" signin "$refresh" >"$tmp/auth.json"
printf '%s\n' "$key" | run p1 provider create 'remove cli-key' --type codex-api-key --model gpt-6.3-astra
run p2 provider create 'remove cli sign-in' --type codex-chatgpt --model gpt-6.3-astra --file "$tmp/auth.json"
run p3 provider create 'remove cli spare' --type codex-chatgpt --model gpt-6.3-astra --file "$tmp/auth.json"
for name in one two three; do run sandbox sandbox create "remove cli $name"; done
run a1 agent create remove-cli-first --type codex --sandbox remove-cli-one --provider 'remove cli-key'
run a2 agent create remove-cli-second --type codex --sandbox remove-cli-two --provider 'remove cli-key' --provider 'remove cli sign-in'
run a3 agent create remove-cli-third --type codex --sandbox remove-cli-three --provider 'remove cli sign-in'
for name in one two three; do run install sandbox install "remove-cli-$name" --host test-host; done
on_machine() { "$harness" exec sh -c 'grep -rFqs -- "$1" /home /etc /tmp /var/tmp /var/lib /var/log /usr/local /root' sh "$1"; }
on_machine "$key"
states() { # ONE TWO THREE: each sandbox's state on the test host.
  local name
  for name in one two three; do
    run pair sandbox describe "remove-cli-$name"
    grep -Eq "^Host: test-host \($1( at [^)]*)?\)\$" "$tmp/pair" || { echo "remove-cli-$name is not $1" >&2; cat "$tmp/pair" >&2; return 1; }
    shift
  done
}

# Told what it reaches, then declined: nothing is removed.
printf 'nope\n' | rejected 'deletion declined' provider delete 'remove cli-key'
for line in 'remove-cli-first (sandbox remove cli one)' 'remove-cli-second (sandbox remove cli two)' \
  'installed on 1 host: test-host' 'The credential stays on each host until the sandbox is synced there or uninstalled.'; do
  grep -Fq -- "$line" "$tmp/rejected" || { echo "not told: $line" >&2; cat "$tmp/rejected" >&2; exit 1; }
done
rejected 'read deletion confirmation' provider delete 'remove cli-key' </dev/null
rejected 'usage is provider delete' provider delete 'remove cli-key' --force
rejected 'provider not found' provider delete absent --yes
run same provider describe 'remove cli-key'; has same 'Agent: remove-cli-first (sandbox remove cli one, configured) type codex'
states installed installed installed

# Another client changes who uses it while the confirmation is open.
mkfifo "$tmp/answer"
cli provider delete 'remove cli-key' <"$tmp/answer" >"$tmp/stale" 2>&1 & deleting=$!
exec 9>"$tmp/answer"
for _ in $(seq 1 100); do grep -q 'to confirm deletion' "$tmp/stale" && break; sleep 0.1; done
run edit agent edit remove-cli-third --add-provider 'remove cli-key'
printf 'remove cli-key\n' >&9
exec 9>&-
if wait "$deleting"; then echo 'a stale confirmation was accepted' >&2; exit 1; fi
grep -Fq 'what uses the provider changed; confirm the current agents: remove-cli-first, remove-cli-second, remove-cli-third' "$tmp/stale"
run edit agent edit remove-cli-third --remove-provider 'remove cli-key'
run sync sandbox sync remove-cli-three --host test-host
states installed installed installed

printf 'remove cli spare\n' | run delete provider delete 'remove cli spare'
grep -Fq 'No agent uses provider remove cli spare.' "$tmp/delete"; grep -Fq 'Deleted provider: remove cli spare' "$tmp/delete"; unsynced delete
rejected 'provider not found' provider describe 'remove cli spare'
states installed installed installed

reason='failed (provider remove cli-key was removed)'
run delete provider delete 'remove cli-key' --yes
has delete 'Deleted provider: remove cli-key'
has delete "Agent: remove-cli-first (sandbox remove cli one, $reason)"
has delete "Agent: remove-cli-second (sandbox remove cli two, $reason)"
has delete 'Needs sync: test-host. Run: clawctl sandbox sync remove-cli-one --host test-host'
has delete 'Needs sync: test-host. Run: clawctl sandbox sync remove-cli-two --host test-host'
test "$(grep -c '^Needs sync:' "$tmp/delete")" = 2
rejected 'provider not found' provider describe 'remove cli-key'
run list provider get
if grep -q '^remove cli-key ' "$tmp/list"; then echo 'the provider is still listed' >&2; exit 1; fi
states configured configured installed
run first agent describe remove-cli-first
has first "State: $reason"; has first 'Provider: remove cli-key (codex-api-key) (default) (deleted)'
run sandbox sandbox describe remove-cli-one; has sandbox "Agent: remove-cli-first (codex, $reason, default provider remove cli-key) version 0.180.0, providers remove cli-key"
run third agent describe remove-cli-third; has third 'State: configured'
on_machine "$key"
for name in one two; do run sync sandbox sync "remove-cli-$name" --host test-host; done
"$harness" exec sh -c '! grep -rFqs -- "$1" /home /etc /tmp /var/tmp /var/lib /var/log /usr/local /root' sh "$key"

# Same result: the agents read the same over HTTP.
printf '%s\n' "$CLAWRIUM_HOSTOPS_PASSWORD" | jq -Rc '{username:"admin",password:.}' |
  curl -fsS -c "$tmp/cookie" -H 'Content-Type: application/json' --data @- "$CLAWRIUM_HOSTOPS_URL/api/auth/sign-in" >/dev/null
api() { curl -fsS -b "$tmp/cookie" "$CLAWRIUM_HOSTOPS_URL$1"; }
for id in remove-cli-first remove-cli-second; do
  api "/api/agents/$id" | jq -e '.agent|.state=="failed" and .state_reason=="provider remove cli-key was removed" and .providers[0].removed' >/dev/null
done
test "$(curl -s -o /dev/null -w '%{http_code}' -b "$tmp/cookie" "$CLAWRIUM_HOSTOPS_URL/api/providers/remove%20cli-key")" = 404

# Taking the removed provider off recovers the agent.
run edit agent edit remove-cli-first --remove-provider 'remove cli-key'
has edit 'State: created (it has no provider)'; has edit 'Warning: this agent has no provider'
run edit agent edit remove-cli-second --remove-provider 'remove cli-key'
has edit 'State: configured'; has edit 'Default provider: remove cli sign-in'

for value in "$key" "$refresh"; do
  if grep -Fq -- "$value" "$seen"; then echo 'a credential reached clawctl output' >&2; exit 1; fi
done

"$harness" release
held=
compose=(docker compose -p "$CLAWRIUM_HOSTOPS_PROJECT" -f "$root/build/docker-compose.yml" -f "$root/build/docker-compose.test.yml" -f "$root/build/docker-compose.host-operations.yml")
test -z "${CLAWRIUM_VERIFIER_IMAGE:-}" || compose+=(-f "$root/build/docker-compose.verifier.yml")
test -z "${CLAWRIUM_HOSTOPS_COMPOSE_OVERRIDE:-}" || compose+=(-f "$CLAWRIUM_HOSTOPS_COMPOSE_OVERRIDE")
"${compose[@]}" --env-file /dev/null exec -T db psql -v ON_ERROR_STOP=1 -U clawrium -d clawrium -qc \
  "DELETE FROM sandboxes WHERE identifier LIKE 'remove-cli-%'; DELETE FROM providers WHERE name LIKE 'remove %'"
printf 'provider removal CLI acceptance passed\n'
