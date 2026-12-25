#!/usr/bin/env bash
# Disposable signed-in HTTP acceptance for #1123 metadata and reinitialize.
set -euo pipefail
stage=bootstrap
trap 'rc=$?; printf "STAGE=%s line=%s\n" "$stage" "${BASH_LINENO[0]:-$LINENO}" >&2; exit "$rc"' ERR
base=${CLAWRIUM_HOSTOPS_URL:?}; cookie=${CLAWRIUM_HOSTOPS_COOKIE:?}; tmp=${CLAWRIUM_HOSTOPS_TMP:?}; project=${CLAWRIUM_HOSTOPS_PROJECT:?}; root=$(cd "$(dirname "$0")/.." && pwd)
auth=(-b "$cookie" -H 'Content-Type: application/json')
stage=update-unauthenticated; echo 'SCENARIO=update-unauthenticated'
test "$(curl -s -o /dev/null -w '%{http_code}' -X PATCH -d '{"name":"nope"}' "$base/api/hosts/http-ready")" = 401
test "$(curl -s -o /dev/null -w '%{http_code}' -X POST -d '{}' "$base/api/hosts/http-ready/reinitialize")" = 401
stage=rename-labels-history; echo 'SCENARIO=rename-labels-history'
curl -fsS "${auth[@]}" -X PATCH -d '{"name":"updated-target","labels":{"site":"west"}}' "$base/api/hosts/http-ready" >"$tmp/update.json"
jq -e '.host.id=="http-ready" and .host.name=="updated-target" and .host.labels.site=="west"' "$tmp/update.json" >/dev/null
curl -fsS "${auth[@]}" -X PATCH -d '{"labels":{}}' "$base/api/hosts/updated-target" | jq -e '.host.labels=={}' >/dev/null
stage=alias-move-no-prompt; echo 'SCENARIO=alias-move-no-prompt'
alias_code=$(curl -sS "${auth[@]}" -X PATCH -d '{"address":"ssh-target-alias:2222"}' "$base/api/hosts/updated-target" -o "$tmp/alias.json" -w '%{http_code}')
test "$alias_code" = 200 || { jq . "$tmp/alias.json" >&2; exit 1; }
jq -e '.host.address=="ssh-target-alias:2222"' "$tmp/alias.json" >/dev/null
stage=foreign-identity-rejected-confirmed; echo 'SCENARIO=foreign-identity-rejected-confirmed'
curl -sS "${auth[@]}" -X PATCH -d '{"address":"ssh-target-2:2222"}' "$base/api/hosts/updated-target" -o "$tmp/rejected.json" -w '%{http_code}' >"$tmp/rejected-code"
test "$(cat "$tmp/rejected-code")" = 409
printf 'STAGE=%s status=%s\n' "$stage" "$(cat "$tmp/rejected-code")"
token=$(jq -r .confirmationToken "$tmp/rejected.json"); test -n "$token" -a "$token" != null
curl -fsS -b "$cookie" "$base/api/hosts/updated-target" | jq -e '.host.address=="ssh-target-alias:2222"' >/dev/null
wrong_name=$(curl -sS "${auth[@]}" -X PATCH -d "{\"address\":\"ssh-target-2:2222\",\"confirmIdentity\":\"wrong\",\"confirmationToken\":\"$token\"}" -o "$tmp/wrong-name.json" -w '%{http_code}' "$base/api/hosts/updated-target"); printf 'STAGE=%s status=%s\n' "$stage" "$wrong_name"; test "$wrong_name" = 409
wrong_token=$(curl -sS "${auth[@]}" -X PATCH -d '{"address":"ssh-target-2:2222","confirmIdentity":"updated-target","confirmationToken":"wrong"}' -o "$tmp/wrong-token.json" -w '%{http_code}' "$base/api/hosts/updated-target"); printf 'STAGE=%s status=%s\n' "$stage" "$wrong_token"; test "$wrong_token" = 409
curl -fsS -b "$cookie" "$base/api/hosts/updated-target" | jq -e '.host.address=="ssh-target-alias:2222"' >/dev/null
curl -fsS "${auth[@]}" -X PATCH -d "{\"address\":\"ssh-target-2:2222\",\"confirmIdentity\":\"updated-target\",\"confirmationToken\":\"$token\"}" "$base/api/hosts/updated-target" | jq -e '.host.address=="ssh-target-2:2222"' >/dev/null
echo 'SCENARIO=reinitialize-history'
op=$(curl -fsS "${auth[@]}" -X POST -d '{}' "$base/api/hosts/updated-target/reinitialize" | jq -r .id)
for _ in $(seq 1 30); do s=$(curl -fsS -b "$cookie" "$base/api/hosts/updated-target/logs" | jq -r ".operations[]|select(.id==\"$op\").status"); test "$s" = succeeded && break; sleep 1; done
test "$s" = succeeded
curl -fsS -b "$cookie" "$base/api/hosts/updated-target/logs" | jq -e ".operations[]|select(.id==\"$op\" and .type==\"reinitialize\" and .status==\"succeeded\")" >/dev/null
echo 'SCENARIO=reinitialize-repairs-managed-file'
docker compose -p "$project" -f "$root/build/docker-compose.yml" -f "$root/build/docker-compose.test.yml" -f "$root/build/docker-compose.host-operations.yml" --env-file /dev/null exec -T ssh-target-2 sh -ceu 'printf "{}\n" >/home/clawrium/.config/clawrium/host-state.json; chmod 777 /home/clawrium/.config/clawrium /home/clawrium/.config/clawrium/host-state.json'
repair=$(curl -fsS "${auth[@]}" -X POST -d '{}' "$base/api/hosts/updated-target/reinitialize" | jq -r .id)
for _ in $(seq 1 30); do s=$(curl -fsS -b "$cookie" "$base/api/hosts/updated-target/logs" | jq -r ".operations[]|select(.id==\"$repair\").status"); test "$s" = succeeded && break; sleep 1; done; test "$s" = succeeded
docker compose -p "$project" -f "$root/build/docker-compose.yml" -f "$root/build/docker-compose.test.yml" -f "$root/build/docker-compose.host-operations.yml" --env-file /dev/null exec -T ssh-target-2 sh -ceu 'test "$(stat -c %a /home/clawrium/.config/clawrium)" = 700; test "$(stat -c %a /home/clawrium/.config/clawrium/host-state.json)" = 600; test "$(cat /home/clawrium/.config/clawrium/host-state.json)" = "{\"managed_by\":\"clawrium\",\"state\":\"initialized\"}"; rm -f /home/clawrium/.config/clawrium/host-state.json'
deleted=$(curl -fsS "${auth[@]}" -X POST -d '{}' "$base/api/hosts/updated-target/reinitialize" | jq -r .id); for _ in $(seq 1 30); do s=$(curl -fsS -b "$cookie" "$base/api/hosts/updated-target/logs" | jq -r ".operations[]|select(.id==\"$deleted\").status"); test "$s" = succeeded && break; sleep 1; done; test "$s" = succeeded
docker compose -p "$project" -f "$root/build/docker-compose.yml" -f "$root/build/docker-compose.test.yml" -f "$root/build/docker-compose.host-operations.yml" --env-file /dev/null exec -T ssh-target-2 sh -ceu 'test "$(stat -c %a /home/clawrium/.config/clawrium)" = 700; test "$(stat -c %a /home/clawrium/.config/clawrium/host-state.json)" = 600; test "$(cat /home/clawrium/.config/clawrium/host-state.json)" = "{\"managed_by\":\"clawrium\",\"state\":\"initialized\"}"'
curl -sS "${auth[@]}" -X PATCH -d '{"address":"ssh-target:2222"}' "$base/api/hosts/updated-target" -o "$tmp/restore.json" -w '%{http_code}' >"$tmp/restore-code"
test "$(cat "$tmp/restore-code")" = 409
restore_token=$(jq -r .confirmationToken "$tmp/restore.json")
curl -fsS "${auth[@]}" -X PATCH -d "{\"address\":\"ssh-target:2222\",\"confirmIdentity\":\"updated-target\",\"confirmationToken\":\"$restore_token\"}" "$base/api/hosts/updated-target" >/dev/null
curl -fsS "${auth[@]}" -X PATCH -d '{"name":"http-ready"}' "$base/api/hosts/updated-target" >/dev/null
stage=synchronous-action-history
echo 'SCENARIO=synchronous-action-history'
curl -fsS -b "$cookie" "$base/api/hosts/http-ready/logs" >"$tmp/updated-host-history.json"
jq -e '
  def recorded($action; $status):
    any(.operations[];
      .type == $action and .status == $status and
      (.started_at | type == "string") and (.finished_at | type == "string") and
      (.duration_ms | type == "number" and . >= 0) and
      (.lines | index("host " + $action + " started") != null) and
      (.lines | index("workflow " + $action + " " + $status) != null));
  recorded("check"; "succeeded") and
  recorded("update"; "succeeded") and
  recorded("edit-labels"; "succeeded") and
  recorded("change-address"; "failed") and
  recorded("change-address"; "succeeded") and
  recorded("rename"; "succeeded")
' "$tmp/updated-host-history.json" >/dev/null
stage=recorded-activity
echo 'SCENARIO=recorded-activity'
curl -fsS -b "$cookie" "$base/api/activity?size=50" >"$tmp/activity.json"
jq -e '
  def recorded($name; $what): any(.activity[]; .type == "host" and .name == $name and .summary == $what and .result == "succeeded" and .exists);
  recorded("updated-target"; "Renamed from http-ready, labels changed") and
  recorded("updated-target"; "Labels changed") and
  recorded("updated-target"; "Address changed") and
  recorded("http-ready"; "Renamed from updated-target") and
  any(.activity[]; .type == "host" and .summary == "Reinitialized" and .result == "succeeded" and .log and .operation_id != "")
' "$tmp/activity.json" >/dev/null || { jq -c '[.activity[]|[.type,.name,.summary,.result]]' "$tmp/activity.json" >&2; exit 1; }
echo 'host update API acceptance passed'
