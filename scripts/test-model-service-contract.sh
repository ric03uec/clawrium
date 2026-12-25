#!/usr/bin/env bash
# No automated test calls the real model service: the Compose fixtures answer
# for each of its names with the stand-in, and only the stand-in's own files
# name it. In-process Go tests also run behind a dead HTTPS proxy.
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
overlay="$root/build/docker-compose.host-operations.yml"
stub="$root/backend/kernel/system/modelstub/modelstub.go"

hosts=$(sed -n 's/^var Hosts = \[\]string{\(.*\)}$/\1/p' "$stub" | tr -d '" ')
test -n "$hosts"
# The stand-in also serves the agent packages, as the package registry and as
# the places Pi and Claude Code are published.
grep -Fq "aliases: [${hosts//,/, }, registry.npmjs.org, github.com, downloads.claude.ai]" "$overlay"

# A ChatGPT sign-in file names its claims by URL; that exact key is data in the
# made-up fixture file, not a request.
if grep -rInE "${hosts//,/|}" "$root/tests" "$root/scripts" "$root/.github" "$root/build" "$root/Makefile" \
  "$root/backend" |
  grep -vE "^$root/(backend/kernel/system/modelstub/|scripts/(verify-test-host|test-model-service-contract)\.sh:|build/docker-compose\.host-operations\.yml:)" |
  grep -E "^$root/(tests|scripts|\.github|build|Makefile)|_test\.go:" |
  grep -vE "^$root/scripts/test-host\.sh:.*\"https://api\.openai\.com/auth\": claims"; then
  echo 'a test or fixture names the real model service outside the stand-in' >&2
  exit 1
fi
printf '%s\n' 'PASS: tests reach only the model service stand-in'
