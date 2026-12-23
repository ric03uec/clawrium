#!/usr/bin/env bash
# Keep #1172's record of the five #1153 learnings tied to what applies them.
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
record="$root/docs/evidence/1172-acceptance.md"

for learning in \
  'Batching hosted CI' \
  'Normal enrollment and a clean operating system in acceptance' \
  'Inspecting linked screen captures' \
  'Responding to shared Docker network exhaustion' \
  'Exercising overlapping changes at interruption and confirmation boundaries'; do
  grep -Eq "^\| $learning \| (Applied|Not applicable)" "$record"
done
test "$(sed -n '/^## The five learnings/,/^## Acceptance/p' "$record" | grep -c '^| [A-Z]')" = 6 # header and five

for fixture in scripts/test-host.sh scripts/verify-test-host.sh tests/screen-captures.ts docs/testing.md; do
  test -f "$root/$fixture"
done
grep -Fq 'scripts/verify-test-host.sh' "$root/scripts/verify-host-operations.sh"
printf '%s\n' 'PASS: #1172 learning contract'
