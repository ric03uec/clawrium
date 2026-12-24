#!/usr/bin/env bash
# #1173 and #1203 clawctl acceptance with the compiled client, run inside an
# owned host-operations Compose project against the model service stand-in.
set -euo pipefail
trap 'status=$?; printf "VERIFY_PROVIDER_CLI_ERROR line=%s status=%s\n" "$LINENO" "$status" >&2' ERR
root=$(cd "$(dirname "$0")/.." && pwd)
: "${CLAWRIUM_HOSTOPS_URL:?}" "${CLAWRIUM_HOSTOPS_PASSWORD:?}" "${CLAWRIUM_HOSTOPS_PROJECT:?}"
tmp=$(mktemp -d); trap 'rm -rf "$tmp"' EXIT
umask 077
bin=$tmp/clawctl; export CLAWRIUM_CONFIG_DIR=$tmp/config
go build -o "$bin" "$root/backend/client/cmd/clawctl"; cli(){ "$bin" "$@"; }
model=$("$root/scripts/test-host.sh" model-url)
seen=$tmp/output
# run NAME ARGS...: keeps each command's output, all of which is checked for credentials.
run() { local name=$1; shift; local status=0; cli "$@" >"$tmp/$name" 2>&1 || status=$?; cat "$tmp/$name" >>"$seen"; return "$status"; }
rejected() { # REASON NAME ARGS...
  local reason=$1; shift
  if run "$@"; then echo "expected a non-zero exit: ${*:2}" >&2; return 1; fi
  grep -Fq -- "$reason" "$tmp/$1" || { echo "${*:2}: missing reason $reason" >&2; cat "$tmp/$1" >&2; return 1; }
}
has() { grep -Fxq -- "$2" "$tmp/$1" || { echo "missing line: $2" >&2; cat "$tmp/$1" >&2; return 1; }; }
model_requests() { curl -fsS "$model/requests" | jq --arg c "$1" '[.requests[]|select(.credential==$c)]|length'; }

cli server set "$CLAWRIUM_HOSTOPS_URL" >/dev/null
# Signed out, every provider command is refused.
rejected 'not signed in' out provider get
rejected 'not signed in' out provider describe anything
printf '%s\n' "$CLAWRIUM_HOSTOPS_PASSWORD" | cli sign-in --password-stdin >/dev/null

run types provider get --types
printf '%s\n' 'codex-chatgpt Codex (ChatGPT sign-in)' 'codex-api-key Codex (API key)' \
  'openrouter-api-key OpenRouter (API key)' 'claude-api-key Claude (API key)' >"$tmp/expected-types"
diff -u "$tmp/expected-types" "$tmp/types" >&2

"$root/scripts/test-host.sh" signin "cli-$(od -An -N8 -tx1 /dev/urandom | tr -d ' \n')" >"$tmp/auth.json"
file_secret=$(jq -r .tokens.refresh_token "$tmp/auth.json")
file_token=$(jq -r .tokens.access_token "$tmp/auth.json")
run create-file provider create cli-signin --type codex-chatgpt --model gpt-6.3-astra --file "$tmp/auth.json" --description 'CLI sign-in' --label surface=cli
grep -Fq "Sending sign-in file: $tmp/auth.json (" "$tmp/create-file"
rm "$tmp/auth.json"
grep -Fxq 'Name: cli-signin' "$tmp/create-file"; grep -Fxq 'Type: codex-chatgpt' "$tmp/create-file"
grep -Fxq 'Description: CLI sign-in' "$tmp/create-file"; grep -Fxq 'Labels: surface=cli' "$tmp/create-file"
grep -Fxq 'Default model: gpt-6.3-astra' "$tmp/create-file"; grep -Eq '^Credential changed: 20[0-9-]+T' "$tmp/create-file"
grep -Fxq 'Agents: none use this provider' "$tmp/create-file"

# The key from standard input, with a chosen default model.
key=sk-fixture-cli-$(od -An -N8 -tx1 /dev/urandom | tr -d ' \n')
printf '%s\n' "$key" | run create-key provider create cli-key --type codex-api-key --model gpt-6-sol
grep -Fxq 'Default model: gpt-6-sol' "$tmp/create-key"
has create-key 'Connection: valid'
# One fetch of the list, which takes three pages from the stand-in.
test "$(model_requests "$key")" = 3

# The key from a prompt, on a real terminal that must not echo it, for each
# type that takes a key; then the model is picked from the list shown.
# TYPE NAME KEY-FILE ANSWER
prompted() {
  python3 -I - "$bin" "$1" "$2" "$3" "$4" >"$tmp/prompt" <<'PY'
import os, pty, sys, termios
binary, kind, name, key_file, answer = sys.argv[1:]
key = open(key_file, "rb").read()
pid, terminal = pty.fork()
if pid == 0:
    os.execv(binary, [binary, "provider", "create", name, "--type", kind])
output, steps = b"", [(b"API key: ", key + b"\r"), (b"Default model (name or number): ", answer.encode() + b"\n")]
while True:
    try:
        chunk = os.read(terminal, 4096)
    except OSError:
        break
    if not chunk:
        break
    output += chunk
    if steps and steps[0][0] in output:
        # Echo must already be off when the key is asked for.
        if len(steps) == 2 and termios.tcgetattr(terminal)[3] & termios.ECHO:
            sys.exit("echo is on at the key prompt")
        os.write(terminal, steps.pop(0)[1])
sys.stdout.buffer.write(output)
sys.exit(os.waitstatus_to_exitcode(os.waitpid(pid, 0)[1]))
PY
  cat "$tmp/prompt" >>"$seen"
  tr -d '\r' <"$tmp/prompt" >"$tmp/prompted"
}
listed() { # FILE MODEL...: the list as the service gave it, numbered.
  local file=$1 number=0 model; shift
  for model; do number=$((number + 1)); has "$file" "$(printf '%3d  %s' "$number" "$model")"; done
  test "$(grep -cE '^ +[0-9]+  ' "$tmp/$file")" = "$number"
}
secrets=()
# TYPE NAME ANSWER PICKED REQUESTS MODEL...
prompt_case() {
  local type=$1 name=$2 answer=$3 picked=$4 requests=$5; shift 5
  local value=sk-fixture-cli-prompt-$(od -An -N8 -tx1 /dev/urandom | tr -d ' \n')
  secrets+=("$value")
  printf '%s' "$value" >"$tmp/prompt-key"
  prompted "$type" "$name" "$tmp/prompt-key" "$answer"
  grep -Fq 'API key: ' "$tmp/prompted"; listed prompted "$@"
  has prompted "Name: $name"; has prompted "Default model: $picked"
  test "$(model_requests "$value")" = "$requests"
}
prompt_case codex-api-key cli-prompt 3 gpt-6-sol 3 gpt-6.3-astra gpt-6.1-sol gpt-6-sol gpt-6-luna fixture-embedding
prompt_case openrouter-api-key cli-router 'fixture/beta:free' 'fixture/beta:free' 4 fixture/alpha fixture/beta:free fixture/gamma '~fixture/latest' fixture/embedding
prompt_case claude-api-key cli-claude 1 claude-fixture-opus 2 claude-fixture-opus claude-fixture-sonnet claude-fixture-haiku

# A sign-in file without --model: the list is shown and nothing is added.
"$root/scripts/test-host.sh" signin "cli-unpicked-$(od -An -N8 -tx1 /dev/urandom | tr -d ' \n')" >"$tmp/auth.json"
secrets+=("$(jq -r .tokens.access_token "$tmp/auth.json")" "$(jq -r .tokens.refresh_token "$tmp/auth.json")")
rejected 'give one of these with --model' unpicked provider create unpicked --type codex-chatgpt --file "$tmp/auth.json"
listed unpicked gpt-6.3-astra gpt-6-sol gpt-6-luna fixture-hidden
rejected 'provider not found' out provider describe unpicked
# The key on standard input without --model: the same, for a script.
for type in openrouter-api-key claude-api-key; do
  value=sk-fixture-cli-piped-$(od -An -N8 -tx1 /dev/urandom | tr -d ' \n'); secrets+=("$value")
  printf '%s\n' "$value" | rejected 'give one of these with --model' piped provider create piped --type "$type"
  rejected 'provider not found' out provider describe piped
done
for row in 'openrouter-api-key cli-router-piped fixture/gamma' 'claude-api-key cli-claude-piped claude-fixture-haiku'; do
  read -r type name picked <<<"$row"
  value=sk-fixture-cli-model-$(od -An -N8 -tx1 /dev/urandom | tr -d ' \n'); secrets+=("$value")
  printf '%s\n' "$value" | run piped provider create "$name" --type "$type" --model "$picked"
  has piped "Default model: $picked"
done

run list provider get
for line in '^cli-signin codex-chatgpt default-model=gpt-6.3-astra credential-changed=20' \
  '^cli-key codex-api-key default-model=gpt-6-sol credential-changed=20' \
  '^cli-router openrouter-api-key default-model=fixture/beta:free credential-changed=20' \
  '^cli-claude claude-api-key default-model=claude-fixture-opus credential-changed=20'; do
  grep -Eq "$line" "$tmp/list" || { echo "missing: $line" >&2; cat "$tmp/list" >&2; exit 1; }
done
run described provider describe cli-signin
has described 'Description: CLI sign-in'; has described 'Agents: none use this provider'
has described 'Default model: gpt-6.3-astra'

# A rejected credential and a list that cannot be fetched, for every type.
fixture() { jq -nc --arg c "$2" --arg reason "${3:-}" '{credential:$c,reason:$reason}' | curl -fsS -H 'Content-Type: application/json' --data @- "$model/$1"; }
for type in codex-api-key openrouter-api-key claude-api-key; do
  value=sk-fixture-cli-bad-$(od -An -N8 -tx1 /dev/urandom | tr -d ' \n'); secrets+=("$value")
  for given in '' '--model m'; do
    fixture refuse "$value" 'stand-in: this key is revoked'
    printf '%s\n' "$value" | rejected 'this key is revoked' out provider create refused-cli --type "$type" $given
    fixture accept "$value"; fixture unlist "$value" 'stand-in: the list is out'
    printf '%s\n' "$value" | rejected 'stand-in: the list is out' out provider create refused-cli --type "$type" $given
    fixture accept "$value"
  done
done
"$root/scripts/test-host.sh" signin "cli-bad-$(od -An -N8 -tx1 /dev/urandom | tr -d ' \n')" >"$tmp/bad.json"
value=$(jq -r .tokens.access_token "$tmp/bad.json"); secrets+=("$value")
fixture refuse "$value" 'stand-in: signed out'
rejected 'stand-in: signed out' out provider create refused-cli --type codex-chatgpt --file "$tmp/bad.json"
fixture accept "$value"; fixture unlist "$value" 'stand-in: the list is out'
rejected 'stand-in: the list is out' out provider create refused-cli --type codex-chatgpt --model gpt-6-sol --file "$tmp/bad.json"
rejected 'provider not found' out provider describe refused-cli

# The default changes by name, cannot be cleared, and the key is replaced.
run edited provider edit cli-router --model fixture/alpha; has edited 'Default model: fixture/alpha'
rejected '--model requires a value' out provider edit cli-router --model ''
value=sk-fixture-cli-next-$(od -An -N8 -tx1 /dev/urandom | tr -d ' \n'); secrets+=("$value")
printf '%s\n' "$value" | run edited provider edit cli-claude --credential
test "$(model_requests "$value")" = 1
run checked provider check cli-claude; has checked 'Connection: valid'
printf 'cli-router-piped\n' | run removed provider delete cli-router-piped
grep -Fq 'Deleted provider: cli-router-piped' "$tmp/removed"
rejected 'provider not found' out provider describe cli-router-piped

# A name with a format character is printed with it shown, never raw.
printf -v bidi 'cli\xe2\x80\xaegpj'
printed='cli\u202egpj'
printf '%s\n' "$key" | run bidi provider create "$bidi" --type codex-api-key --model gpt-6-sol
has bidi "Name: $printed"
run bidi-list provider get; grep -Fq "$printed codex-api-key " "$tmp/bidi-list"
run bidi-describe provider describe "$bidi"; has bidi-describe "Name: $printed"
# The prompt shows the name escaped, so the escaped form confirms it.
printf '%s\n' "$printed" | run bidi-delete provider delete "$bidi"
grep -Fq "Deleted provider: $printed" "$tmp/bidi-delete"
for file in bidi bidi-list bidi-describe bidi-delete; do
  if grep -Fq -- "$(printf '\xe2\x80\xae')" "$tmp/$file"; then echo "a raw format character was printed: $file" >&2; cat "$tmp/$file" >&2; exit 1; fi
done

# Rejections exit non-zero with the reason and save nothing.
printf '%s\n' "$key" | rejected 'a provider named "cli-key" already exists' out provider create cli-key --type codex-api-key --model gpt-6-sol
rejected 'supported types: codex-chatgpt, codex-api-key, openrouter-api-key, claude-api-key' out provider create other --type claude
rejected 'never from an argument' out provider create other --type codex-api-key --key "$key"
rejected 'never from an argument' out provider create other --type openrouter-api-key "$key"
rejected '--file PATH is required' out provider create other --type codex-chatgpt
rejected '--file is not used' out provider create other --type claude-api-key --file /etc/hostname
rejected 'read sign-in file' out provider create other --type codex-chatgpt --file "$tmp/missing.json"
rejected 'no API key was given' out provider create other --type openrouter-api-key </dev/null
printf '%s\n' "$key" | rejected 'does not list model' out provider create other --type codex-api-key --model gpt-unknown
rejected '--model requires a value' out provider create other --type codex-api-key --model ''
rejected 'provider not found' out provider describe other

# Same result: each provider reads the same over HTTP as from clawctl.
printf '%s\n' "$CLAWRIUM_HOSTOPS_PASSWORD" | jq -Rc '{username:"admin",password:.}' |
  curl -fsS -c "$tmp/cookie" -H 'Content-Type: application/json' --data @- "$CLAWRIUM_HOSTOPS_URL/api/auth/sign-in" >/dev/null
for name in cli-signin cli-key cli-router cli-claude cli-claude-piped; do
  curl -fsS -b "$tmp/cookie" "$CLAWRIUM_HOSTOPS_URL/api/providers/$name" >"$tmp/http"
  run same provider describe "$name"
  jq -r '.provider | "Name: \(.name)", "Type: \(.type)", "Default model: \(.default_model)", "Credential changed: \(.credential_changed_at)",
    "Connection: \(if .check == null then "not tested" else .check.status end)"' "$tmp/http" >"$tmp/expected"
  while IFS= read -r line; do has same "$line"; done <"$tmp/expected"
done

for secret in "$key" "$file_secret" "$file_token" "${secrets[@]}"; do
  if grep -Fq -- "$secret" "$seen"; then echo 'a credential reached clawctl output' >&2; exit 1; fi
  if grep -rFq -- "$secret" "$CLAWRIUM_CONFIG_DIR"; then echo 'clawctl kept a credential' >&2; exit 1; fi
done
printf 'provider CLI acceptance passed\n'
