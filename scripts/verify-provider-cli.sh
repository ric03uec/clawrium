#!/usr/bin/env bash
# #1173 clawctl acceptance with the compiled client, run inside an owned
# host-operations Compose project against the model service stand-in.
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
  grep -Fq -- "$reason" "$tmp/$1"
}
model_requests() { curl -fsS "$model/requests" | jq --arg c "$1" '[.requests[]|select(.credential==$c)]|length'; }

cli server set "$CLAWRIUM_HOSTOPS_URL" >/dev/null
# Signed out, every provider command is refused.
rejected 'not signed in' out provider get
rejected 'not signed in' out provider describe anything
printf '%s\n' "$CLAWRIUM_HOSTOPS_PASSWORD" | cli sign-in --password-stdin >/dev/null

run types provider get --types
grep -Fq 'codex-chatgpt ' "$tmp/types"; grep -Fq 'codex-api-key ' "$tmp/types"
grep -Eq '^  Model: gpt-6.3-astra context-window=[0-9]+ max-output=[0-9]+ thinking=low,.*\(default\)$' "$tmp/types"

file_secret=fixture-cli-refresh-$(od -An -N8 -tx1 /dev/urandom | tr -d ' \n')
printf '{"tokens":{"refresh_token":"%s"}}\n' "$file_secret" >"$tmp/auth.json"
run create-file provider create cli-signin --type codex-chatgpt --file "$tmp/auth.json" --description 'CLI sign-in' --label surface=cli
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
grep -Eq '^Model: gpt-6-sol .*\(default\)$' "$tmp/create-key"
test "$(model_requests "$key")" = 1

# The key from a prompt, on a real terminal that must not echo it.
prompt_key=sk-fixture-cli-prompt-$(od -An -N8 -tx1 /dev/urandom | tr -d ' \n')
printf '%s' "$prompt_key" >"$tmp/prompt-key"
python3 -I - "$bin" "$tmp/prompt-key" >"$tmp/prompt" <<'PY'
import os, pty, sys
binary, key_file = sys.argv[1:]
key = open(key_file, "rb").read()
pid, terminal = pty.fork()
if pid == 0:
    os.execv(binary, [binary, "provider", "create", "cli-prompt", "--type", "codex-api-key"])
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
grep -Fq 'API key: ' "$tmp/prompt"; grep -Fq 'Name: cli-prompt' "$tmp/prompt"
test "$(model_requests "$prompt_key")" = 1

run list provider get
for line in '^cli-signin codex-chatgpt default-model=gpt-6.3-astra credential-changed=20' \
  '^cli-key codex-api-key default-model=gpt-6-sol credential-changed=20'; do
  grep -Eq "$line" "$tmp/list"
done
run described provider describe cli-signin
grep -Fxq 'Description: CLI sign-in' "$tmp/described"; grep -Fxq 'Agents: none use this provider' "$tmp/described"
grep -Eq '^Model: gpt-6.3-astra context-window=[0-9]+ max-output=[0-9]+ thinking=.*\(default\)$' "$tmp/described"

# Rejections exit non-zero with the reason and save nothing.
printf '%s\n' "$key" | rejected 'a provider named "cli-key" already exists' out provider create cli-key --type codex-api-key
rejected 'supported types: codex-chatgpt, codex-api-key' out provider create other --type claude
rejected 'never from an argument' out provider create other --type codex-api-key --key "$key"
rejected 'never from an argument' out provider create other --type codex-api-key "$key"
rejected '--file PATH is required' out provider create other --type codex-chatgpt
rejected '--file is not used' out provider create other --type codex-api-key --file /etc/hostname
rejected 'read sign-in file' out provider create other --type codex-chatgpt --file "$tmp/missing.json"
rejected 'no API key was given' out provider create other --type codex-api-key </dev/null
printf '%s\n' "$key" | rejected 'does not offer model' out provider create other --type codex-api-key --model gpt-unknown
rejected 'provider not found' out provider describe other
bad_key=sk-fixture-cli-bad-$(od -An -N8 -tx1 /dev/urandom | tr -d ' \n')
jq -nc --arg c "$bad_key" '{credential:$c,reason:"fixture: this key is revoked"}' |
  curl -fsS -H 'Content-Type: application/json' --data @- "$model/refuse"
printf '%s\n' "$bad_key" | rejected 'this key is revoked' out provider create refused-cli --type codex-api-key
rejected 'provider not found' out provider describe refused-cli

# Same result: each provider reads the same over HTTP as from clawctl.
printf '%s\n' "$CLAWRIUM_HOSTOPS_PASSWORD" | jq -Rc '{username:"admin",password:.}' |
  curl -fsS -c "$tmp/cookie" -H 'Content-Type: application/json' --data @- "$CLAWRIUM_HOSTOPS_URL/api/auth/sign-in" >/dev/null
for name in cli-signin cli-key; do
  curl -fsS -b "$tmp/cookie" "$CLAWRIUM_HOSTOPS_URL/api/providers/$name" >"$tmp/http"
  run same provider describe "$name"
  jq -r '.provider | "Name: \(.name)", "Type: \(.type)", "Default model: \(.default_model)", "Credential changed: \(.credential_changed_at)",
    (.models[] | "Model: \(.name) context-window=\(.context_window) max-output=\(.max_output_tokens) thinking=\(.thinking_modes|join(",")) input=\(.input|join(","))" + (if .default then " (default)" else "" end))' "$tmp/http" >"$tmp/expected"
  while IFS= read -r line; do grep -Fxq -- "$line" "$tmp/same"; done <"$tmp/expected"
  test "$(grep -c '^Model: ' "$tmp/same")" = "$(jq '.provider.models|length' "$tmp/http")"
done

for secret in "$key" "$prompt_key" "$bad_key" "$file_secret"; do
  if grep -Fq -- "$secret" "$seen"; then echo 'a credential reached clawctl output' >&2; exit 1; fi
  if grep -rFq -- "$secret" "$CLAWRIUM_CONFIG_DIR"; then echo 'clawctl kept a credential' >&2; exit 1; fi
done
printf 'provider CLI acceptance passed\n'
