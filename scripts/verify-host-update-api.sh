#!/usr/bin/env bash
# Disposable signed-in HTTP acceptance for #1123 metadata and reinitialize.
set -euo pipefail
base=${CLAWRIUM_HOSTOPS_URL:?}; cookie=${CLAWRIUM_HOSTOPS_COOKIE:?}; tmp=${CLAWRIUM_HOSTOPS_TMP:?}
auth=(-b "$cookie" -H 'Content-Type: application/json')
echo 'SCENARIO=update-unauthenticated'
test "$(curl -s -o /dev/null -w '%{http_code}' -X PATCH -d '{"name":"nope"}' "$base/api/hosts/ssh-target")" = 401
test "$(curl -s -o /dev/null -w '%{http_code}' -X POST -d '{}' "$base/api/hosts/ssh-target/reinitialize")" = 401
echo 'SCENARIO=rename-labels-history'
curl -fsS "${auth[@]}" -X PATCH -d '{"name":"updated-target","labels":{"site":"west"}}' "$base/api/hosts/ssh-target" >"$tmp/update.json"
jq -e '.host.id=="ssh-target" and .host.name=="updated-target" and .host.labels.site=="west"' "$tmp/update.json" >/dev/null
curl -fsS "${auth[@]}" -X PATCH -d '{"labels":{}}' "$base/api/hosts/updated-target" | jq -e '.host.labels=={}' >/dev/null
echo 'SCENARIO=reinitialize-history'
op=$(curl -fsS "${auth[@]}" -X POST -d '{}' "$base/api/hosts/updated-target/reinitialize" | jq -r .id)
for _ in $(seq 1 30); do s=$(curl -fsS -b "$cookie" "$base/api/hosts/updated-target/logs" | jq -r ".operations[]|select(.id==\"$op\").status"); test "$s" = succeeded && break; sleep 1; done
test "$s" = succeeded
curl -fsS -b "$cookie" "$base/api/hosts/updated-target/logs" | jq -e ".operations[]|select(.id==\"$op\" and .type==\"reinitialize\" and .status==\"succeeded\")" >/dev/null
curl -fsS "${auth[@]}" -X PATCH -d '{"name":"ssh-target"}' "$base/api/hosts/updated-target" >/dev/null
echo 'host update API acceptance passed'
