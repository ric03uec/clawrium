#!/usr/bin/env bash
# #1176 clawctl acceptance with the compiled client, run inside an owned
# host-operations Compose project: replacing a provider's credential and
# changing its details, the rejections, and which sandboxes become Configured on
# the test host. Credentials are made up; the model service is the stand-in.
set -Eeuo pipefail
trap 'printf "VERIFY_PROVIDER_UPDATE_CLI_ERROR line=%s\n" "$LINENO" >&2' ERR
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
secret() { printf 'fixture-update-cli-%s-%s' "$1" "$(od -An -N8 -tx1 /dev/urandom | tr -d ' \n')"; }
model_requests() { curl -fsS "$model/requests" | jq --arg c "$1" '[.requests[]|select(.credential==$c)]|length'; }

cli server set "$CLAWRIUM_HOSTOPS_URL" >/dev/null
rejected 'not signed in' provider edit anything --description x
printf '%s\n' "$CLAWRIUM_HOSTOPS_PASSWORD" | cli sign-in --password-stdin >/dev/null

"$harness" acquire
held=1
key=sk-$(secret key); next=sk-$(secret next); prompted=sk-$(secret prompted); bad=sk-$(secret bad)
file_refresh=$(secret file); file_next=$(secret file-next)
"$harness" signin "$file_refresh" >"$tmp/auth.json"
printf '%s\n' "$key" | run p1 provider create 'update cli-key' --type codex-api-key --model gpt-6.3-astra
run p2 provider create 'update cli sign-in' --type codex-chatgpt --model gpt-6.3-astra --file "$tmp/auth.json"
for name in one two three four; do run sandbox sandbox create "update cli $name"; done
run a1 agent create 'update cli first' --type codex --sandbox update-cli-one --provider 'update cli-key'
run a2 agent create 'update cli second' --type codex --sandbox update-cli-two --provider 'update cli sign-in' --provider 'update cli-key'
run a3 agent create 'update cli third' --type codex --sandbox update-cli-three --provider 'update cli sign-in'
for name in one two three four; do run install sandbox install "update-cli-$name" --host test-host; done
# states ONE TWO THREE FOUR: each sandbox's state on the test host.
states() {
  local name
  for name in one two three four; do
    run pair sandbox describe "update-cli-$name"
    grep -Eq "^Host: test-host \($1( at [^)]*)?\)\$" "$tmp/pair" || { echo "update-cli-$name is not $1" >&2; cat "$tmp/pair" >&2; return 1; }
    shift
  done
}
sync_of() { local name; for name in "$@"; do run sync sandbox sync "update-cli-$name" --host test-host; done; }
needs() { has "$1" "Needs sync: test-host. Run: clawctl sandbox sync update-cli-$2 --host test-host"; }
states installed installed installed installed
run added provider describe 'update cli-key'
changed_at=$(grep '^Credential changed: ' "$tmp/added")

run edit provider edit 'update cli-key' --description 'changed from clawctl' --label surface=cli --label team=a
has edit 'Description: changed from clawctl'; has edit 'Labels: surface=cli, team=a'; has edit "$changed_at"; unsynced edit
run edit provider edit 'update cli-key' --description ''
has edit 'Description: none'; has edit 'Labels: surface=cli, team=a'; unsynced edit
states installed installed installed installed

printf '%s\n' "$CLAWRIUM_HOSTOPS_PASSWORD" | jq -Rc '{username:"admin",password:.}' |
  curl -fsS -c "$tmp/cookie" -H 'Content-Type: application/json' --data @- "$CLAWRIUM_HOSTOPS_URL/api/auth/sign-in" >/dev/null
api() { local path=$1; shift; curl -fsS -b "$tmp/cookie" "$@" "$CLAWRIUM_HOSTOPS_URL$path"; }
labels_over_http() { api '/api/providers/update%20cli-key' | jq -e --argjson want "$1" '.provider.labels==$want' >/dev/null || { api '/api/providers/update%20cli-key' | jq .provider.labels >&2; return 1; }; }
unlabelled() { ! grep -q '^Labels:' "$tmp/$1" || { cat "$tmp/$1" >&2; return 1; }; }

# Labels are removed one at a time, down to none, and read the same over HTTP
# and back. Removing one the provider does not have changes nothing.
run edit provider edit 'update cli-key' --remove-label team
has edit 'Labels: surface=cli'; unsynced edit
run edit provider edit 'update cli-key' --remove-label absent
has edit 'Labels: surface=cli'
rejected '--remove-label requires a value' provider edit 'update cli-key' --remove-label
rejected '--remove-label requires a value' provider edit 'update cli-key' --remove-label ''
run edit provider edit 'update cli-key' --remove-label surface
unlabelled edit; unsynced edit; labels_over_http '{}'
# Set over HTTP, read and then removed from clawctl; cleared over HTTP, read
# from clawctl. A format character in a label is printed escaped and kept.
mark=$(printf '\342\200\256')
jq -nc --arg v "a${mark}b" '{labels:{note:$v}}' |
  api '/api/providers/update%20cli-key' -X PATCH -H 'Content-Type: application/json' --data @- >/dev/null
run edit provider describe 'update cli-key'
has edit 'Labels: note=a\u202eb'
labels_over_http "$(jq -nc --arg v "a${mark}b" '{note:$v}')"
api '/api/providers/update%20cli-key' -X PATCH -H 'Content-Type: application/json' --data '{"labels":{}}' >/dev/null
run edit provider describe 'update cli-key'
unlabelled edit
run edit provider edit 'update cli-key' --label surface=cli --label team=a
has edit 'Labels: surface=cli, team=a'
states installed installed installed installed
run added provider describe 'update cli-key'

# Rejections exit non-zero with the reason and change nothing.
jq -nc --arg c "$bad" '{credential:$c,reason:"fixture: this key is revoked"}' |
  curl -fsS -H 'Content-Type: application/json' --data @- "$model/refuse"
printf '%s\n' "$bad" | rejected 'this key is revoked; the previous credential stays in use' provider edit 'update cli-key' --credential
rejected 'no API key was given' provider edit 'update cli-key' --credential </dev/null
rejected 'never from an argument' provider edit 'update cli-key' --credential "$next"
rejected '--file is not used' provider edit 'update cli-key' --credential --file /etc/hostname
rejected '--file PATH is required' provider edit 'update cli sign-in' --credential
: >"$tmp/empty"
rejected 'is empty' provider edit 'update cli sign-in' --credential --file "$tmp/empty"
rejected 'name cannot be changed' provider edit 'update cli-key' --name other
rejected 'type cannot be changed' provider edit 'update cli-key' --type codex-chatgpt
rejected '--model requires a value' provider edit 'update cli-key' --model ''
rejected 'provide --credential' provider edit 'update cli-key'
rejected 'provider not found' provider edit absent --description x
run same provider describe 'update cli-key'
cmp "$tmp/added" "$tmp/same"
states installed installed installed installed

# The new key from standard input: every sandbox with an agent that has the
# provider is Configured, and the command names each.
printf '%s\n' "$next" | run edit provider edit 'update cli-key' --credential
test "$(grep '^Credential changed: ' "$tmp/edit")" != "$changed_at"
needs edit one; needs edit two
test "$(grep -c '^Needs sync:' "$tmp/edit")" = 2
has edit 'Agent: update cli first (sandbox update cli one, configured) type codex'
test "$(model_requests "$next")" = 1
states configured configured installed installed
sync_of one two
states installed installed installed installed

# The new key from a prompt, on a real terminal that must not echo it.
printf '%s' "$prompted" >"$tmp/prompt-key"
python3 -I - "$bin" "$tmp/prompt-key" >"$tmp/prompt" <<'PY'
import os, pty, sys
binary, key_file = sys.argv[1:]
key = open(key_file, "rb").read()
pid, terminal = pty.fork()
if pid == 0:
    os.execv(binary, [binary, "provider", "edit", "update cli-key", "--credential"])
output, sent = b"", False
while True:
    try:
        chunk = os.read(terminal, 4096)
    except OSError:
        break
    if not chunk:
        break
    output += chunk
    if not sent and b"API key: " in output:
        os.write(terminal, key + b"\r")
        sent = True
sys.stdout.buffer.write(output)
sys.exit(os.waitstatus_to_exitcode(os.waitpid(pid, 0)[1]))
PY
cat "$tmp/prompt" >>"$seen"
grep -Fq 'API key: ' "$tmp/prompt"; grep -Fq 'update-cli-two --host test-host' "$tmp/prompt"
test "$(model_requests "$prompted")" = 1
sync_of one two

# A new sign-in file, named the way the first one was.
"$harness" signin "$file_next" >"$tmp/auth.json"
run edit provider edit 'update cli sign-in' --credential --file "$tmp/auth.json"
grep -Fq "Sending sign-in file: $tmp/auth.json (" "$tmp/edit"
needs edit two; needs edit three
states installed configured configured installed
sync_of two three

run edit provider edit 'update cli-key' --model gpt-6-sol
has edit 'Default model: gpt-6-sol'; needs edit one; needs edit two
states configured configured installed installed

# Same result: the provider and what it affects read the same over HTTP.
run same provider describe 'update cli-key'
api '/api/providers/update%20cli-key' | jq -r '.provider | "Name: \(.name)", "Type: \(.type)", "Default model: \(.default_model)",
  "Credential changed: \(.credential_changed_at)", "Labels: \(.labels|to_entries|map(.key+"="+.value)|sort|join(", "))",
  (.agents[] | "Agent: \(.name) (sandbox \(.sandbox), \(.state)) type \(.type)")' >"$tmp/expected"
while IFS= read -r line; do has same "$line"; done <"$tmp/expected"
api /api/hosts/test-host | jq -e '.host.sandboxes as $all | [("one","two","three","four") as $n | $all[]|select(.identifier=="update-cli-"+$n).state]
  ==["configured","configured","installed","installed"]' >/dev/null
run host host describe test-host
grep -Eq '^Sandbox: update cli one \(configured' "$tmp/host"; grep -Eq '^Sandbox: update cli three \(installed' "$tmp/host"

for value in "$key" "$next" "$prompted" "$bad" "$file_refresh" "$file_next"; do
  if grep -Fq -- "$value" "$seen"; then echo 'a credential reached clawctl output' >&2; exit 1; fi
  if grep -rFq -- "$value" "$CLAWRIUM_CONFIG_DIR"; then echo 'clawctl kept a credential' >&2; exit 1; fi
done

"$harness" release
held=
compose=(docker compose -p "$CLAWRIUM_HOSTOPS_PROJECT" -f "$root/build/docker-compose.yml" -f "$root/build/docker-compose.test.yml" -f "$root/build/docker-compose.host-operations.yml")
test -z "${CLAWRIUM_VERIFIER_IMAGE:-}" || compose+=(-f "$root/build/docker-compose.verifier.yml")
test -z "${CLAWRIUM_HOSTOPS_COMPOSE_OVERRIDE:-}" || compose+=(-f "$CLAWRIUM_HOSTOPS_COMPOSE_OVERRIDE")
"${compose[@]}" --env-file /dev/null exec -T db psql -v ON_ERROR_STOP=1 -U clawrium -d clawrium -qc \
  "DELETE FROM sandboxes WHERE identifier LIKE 'update-cli-%'; DELETE FROM providers WHERE name LIKE 'update %'"
printf 'provider update CLI acceptance passed\n'
