#!/usr/bin/env bash
# Keep #1143's milestone-start contract tied to the real acceptance surfaces.
set -euo pipefail

root=$(cd "$(dirname "$0")/.." && pwd)
record="$root/docs/evidence/1143-acceptance.md"
guidance="$root/AGENTS.md"
browser="$root/tests/live-http.browser.spec.ts"

for phrase in \
  'Compare rendered screens with the approved design' \
  'Follow one operation across clients by its ID' \
  'Plan for an interrupted remote change' \
  'Wait for the state a concurrent test depends on' \
  'Desktop (1440 px or wider)' \
  'Narrow (390 px)' \
  'Dialog state' \
  'one-target protocol'; do
  grep -Fq -- "$phrase" "$record"
done

for phrase in \
  'Compare rendered screens with the approved design' \
  'Follow the same operation across clients' \
  'Plan for an interrupted remote change' \
  'Wait for the state a concurrent test depends on'; do
  grep -Fq -- "$phrase" "$guidance"
done

# These are the literal acceptance hooks, not substitutes for the browser run.
for phrase in \
  'const apiID =' \
  'const cliID =' \
  'const uiID =' \
  'expectOperationAcrossClients' \
  'fixture(["hold-operation", "ssh-target"])' \
  'fixture(["release-operation", "ssh-target"])' \
  'initialize.*interrupted' \
  'initialize.*waiting' \
  'test.describe.configure({ mode: "serial" });'; do
  grep -Fq -- "$phrase" "$browser"
done

printf '%s\n' 'PASS: #1143 learning contract'
