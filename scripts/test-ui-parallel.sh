#!/usr/bin/env bash
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
ui_part=${CLAWRIUM_UI_PART:-all}
case "$ui_part" in all|frontend|hosts|hosts-initialize|hosts-update|hosts-delete|hosts-other) ;; *) echo "unknown CLAWRIUM_UI_PART: $ui_part" >&2; exit 2;; esac
frontend_part=0
host_groups=()
case "$ui_part" in
  all) frontend_part=1; host_groups=(initialize agent-hosts update sandbox delete other) ;;
  frontend) frontend_part=1 ;;
  hosts) host_groups=(initialize agent-hosts update sandbox delete other) ;;
  hosts-initialize) host_groups=(initialize agent-hosts) ;;
  hosts-update) host_groups=(update sandbox) ;;
  hosts-delete) host_groups=(delete) ;;
  hosts-other) host_groups=(other) ;;
esac
tmp=$(mktemp -d "${TMPDIR:-/tmp}/clawrium-ui-parallel.XXXXXX")
deps_status="$tmp/frontend-deps.status"
runtime_status="$tmp/runtime-dependencies.status"
postgres_status="$tmp/postgres-pull.status"
ssh_fixture_status="$tmp/ssh-fixture-build.status"
verifier_image_file="$tmp/verifier-image"
ssh_image_file="$tmp/ssh-fixture-image"
ssh_compose_override="$tmp/ssh-fixture-image.yml"
runtime_image="clawrium-ui-runtime-dependencies-$(od -An -N6 -tx1 /dev/urandom | tr -d ' ')"
runtime_context="$tmp/runtime"
postgres_pull=
ssh_fixture_build=
cleanup() {
  local image ssh_image
  if test -f "$verifier_image_file"; then
    image=$(<"$verifier_image_file")
    test "$(docker image inspect -f '{{ index .Config.Labels "com.clawrium.owner" }}' "$image" 2>/dev/null || true)" = ui-verifier && docker image rm -f "$image" >/dev/null 2>&1 || true
  fi
  if test -f "$ssh_image_file"; then
    ssh_image=$(<"$ssh_image_file")
    test "$(docker image inspect -f '{{ index .Config.Labels "com.clawrium.owner" }}' "$ssh_image" 2>/dev/null || true)" = ui-verifier && docker image rm -f "$ssh_image" >/dev/null 2>&1 || true
  fi
  test "$(docker image inspect -f '{{ index .Config.Labels "com.clawrium.owner" }}' "$runtime_image" 2>/dev/null || true)" = ui-verifier && docker image rm -f "$runtime_image" >/dev/null 2>&1 || true
  rm -rf "$tmp"
}
trap cleanup EXIT

# The owned Compose build can run while frontend dependencies are restored.
# The fixture waits for this marker only at its eventual Playwright boundary,
# so npm's dependency work is no longer a serial prelude to image readiness.
fixture_env=("CLAWRIUM_HOSTOPS_BROWSER_READY_FILE=$deps_status")
browser_executable=${PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH:-}
if test -z "$browser_executable" && test -x /usr/bin/google-chrome; then
  browser_executable=/usr/bin/google-chrome
fi
if test -n "$browser_executable"; then
  fixture_env+=("PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH=$browser_executable")
fi
record_failure() {
  local stage=$1 status=$2
  printf 'FAIL: %s (exit %s)\n' "$stage" "$status" >&2
}
wait_stage() {
  local stage=$1 pid=$2 status
  if wait "$pid"; then
    printf 'PASS: %s\n' "$stage"
    return 0
  else
    status=$?
    record_failure "$stage" "$status"
    return "$status"
  fi
}
build_native_verifier() {
  local schema goarch status=0
  schema=$(sed -n 's/^var schemaVersion = "\([0-9]*\)".*/\1/p' "$root/backend/kernel/cmd/clawrium-server/main.go")
  test -n "$schema"
  goarch=${CLAWRIUM_VERIFIER_GOARCH:-$(go env GOARCH)}
  # This final server build follows the fresh export handoff so its embedded
  # web assets cannot come from the warm-up path.
  GOOS=linux GOARCH="$goarch" CGO_ENABLED=0 go build -trimpath -ldflags="-s -w -X main.schemaVersion=$schema" -o "$runtime_context/clawrium-server" ./backend/kernel/cmd/clawrium-server & server_build=$!
  if ! wait_stage 'native verifier server build' "$server_build"; then status=1; fi
  return "$status"
}
build_native_admin_warm() {
  local goarch=${CLAWRIUM_VERIFIER_GOARCH:-$(go env GOARCH)}
  mkdir -p "$runtime_context"
  GOOS=linux GOARCH="$goarch" CGO_ENABLED=0 go build -trimpath -ldflags='-s -w' -o "$runtime_context/clawrium-admin" ./backend/kernel/cmd/clawrium-admin
}
build_verifier_image() {
  local image="clawrium-ui-verifier-$(od -An -N6 -tx1 /dev/urandom | tr -d ' ')"
  if docker build -q -t "$image" "$runtime_context" >/dev/null; then :; else
    return $?
  fi
  printf '%s\n' "$image" >"$verifier_image_file"
  printf '%s\n' "$image"
}
build_ssh_fixture_image() {
  local image="clawrium-ui-ssh-fixture-$(od -An -N6 -tx1 /dev/urandom | tr -d ' ')" context=${CLAWRIUM_TEST_SSH_FIXTURE_CONTEXT:-"$root/tests/ssh-target"}
  if docker build -q --label com.clawrium.owner=ui-verifier -t "$image" "$context" >/dev/null; then :; else
    return $?
  fi
  printf '%s\n' "$image" >"$ssh_image_file"
}
write_ssh_compose_override() {
  local image=$1 service
  {
    printf 'services:\n'
    for service in ssh-target ssh-target-2 ssh-unsupported ssh-failing ssh-identity model-service test-host; do
      printf '  %s:\n    image: %s\n    pull_policy: never\n' "$service" "$image"
    done
  } >"$ssh_compose_override"
}
prepare_runtime_dependencies() {
  if mkdir -p "$runtime_context" && cp "$root/Dockerfile.verifier" "$runtime_context/Dockerfile" && docker build --target runtime-dependencies -q -t "$runtime_image" "$runtime_context" >/dev/null; then :; else
    return $?
  fi
}
publish_deps_status() {
  local value=$1 staged="$deps_status.$$.new"
  printf '%s\n' "$value" >"$staged"
  mv "$staged" "$deps_status"
}
publish_runtime_status() {
  local value=$1 staged="$runtime_status.$$.new"
  printf '%s\n' "$value" >"$staged"
  mv "$staged" "$runtime_status"
}
publish_background_status() {
  local file=$1 value=$2 staged
  staged="$file.$$.new"
  printf '%s\n' "$value" >"$staged"
  mv "$staged" "$file"
}
wait_runtime_dependencies() {
  local status
  until test -f "$runtime_status"; do sleep 0.1; done
  status=$(<"$runtime_status")
  test "$status" -eq 0
}
wait_background_status() {
  local stage=$1 file=$2 pid=$3 status
  until test -f "$file"; do
    if ! kill -0 "$pid" 2>/dev/null; then
      record_failure "$stage" 'missing status from exited child'
      return 1
    fi
    sleep 0.1
  done
  status=$(<"$file")
  if test "$status" -eq 0; then
    printf 'PASS: %s\n' "$stage"
    return 0
  fi
  record_failure "$stage" "$status"
  return "$status"
}
copy_generated_export() {
  if rm -rf "$root/backend/kernel/apps/gui/web"/* && cp -a "$root/out"/. "$root/backend/kernel/apps/gui/web"/; then :; else
    return $?
  fi
}
run_frontend_checks() {
  local status=0
  "$root/scripts/run-test-tier.sh" ui npm run lint & lint=$!
  "$root/scripts/run-test-tier.sh" ui npm run test & dom=$!
  if ! wait_stage 'frontend lint' "$lint"; then status=1; fi
  if ! wait_stage 'frontend DOM tests' "$dom"; then status=1; fi
  return "$status"
}
run_export() {
  "$root/scripts/run-test-tier.sh" ui npm run build
}
run_export_assertions() {
  local status=0
  "$root/scripts/run-test-tier.sh" ui ./scripts/test-docker-context.sh & context=$!
  "$root/scripts/run-test-tier.sh" ui ./scripts/test-verify-gui-integration.sh & ownership=$!
  "$root/scripts/run-test-tier.sh" ui ./scripts/test-browser-export.sh & browser=$!
  if ! wait_stage 'Docker context assertion' "$context"; then status=1; fi
  if ! wait_stage 'verifier ownership assertion' "$ownership"; then status=1; fi
  if ! wait_stage 'exported Chromium assertion' "$browser"; then status=1; fi
  return "$status"
}
browser_selection='follows host history|host queue|@host-initialize|@host-status|@host-update|@host-delete|@catalogue-1144|@sandbox-1145|@sandbox-1148|@provider-1173|@provider-1176|@provider-1177|@agent-1174|@agent-1175|@agent-1178|@agent-1204|@agent-1205|@gui-1179|@gui-1209|@gui-1211|@gui-1212|@gui-1213|updates, repairs, and safely rotates'
browser_initialize_selection='@host-status|@host-initialize'
# These two flows use different enrolled hosts. Run them concurrently in
# separate Compose projects under the same job and share the built images.
# The guided flow from nothing to installed (#1211) and cloning an agent (#1212)
# run here, not beside the other agent flows: theirs is the longest hosted job
# and this one has the most room.
browser_update_selection='@host-update|@gui-1211|@gui-1212'
browser_sandbox_selection='@sandbox-1148'
# Provider update and removal run here, one test at a time: this shard has the
# room in its step budget.
browser_delete_selection='@host-delete|@provider-1176|@provider-1177'
# Agents on hosts take the test host of a fixture of their own, beside the
# initialization fixture, which has the most room in its step budget.
browser_agent_hosts_selection='@agent-1178|@agent-1204|@agent-1205|@gui-1179|@gui-1209'
browser_other_exclusion="$browser_initialize_selection|$browser_update_selection|$browser_sandbox_selection|$browser_delete_selection|$browser_agent_hosts_selection"
list_browser_selection() {
  npx playwright test tests/live-http.browser.spec.ts tests/sandboxes.browser.spec.ts tests/host-routes.browser.spec.ts tests/providers.browser.spec.ts tests/agents.browser.spec.ts tests/agent-hosts.browser.spec.ts tests/gui-pages.browser.spec.ts --list --grep "$1" "${@:2}" | sed -n 's/^  .*› /› /p' | LC_ALL=C sort
}
verify_browser_selection_union() {
  local all initialize update sandbox delete agent_hosts other raw_union all_count union_count
  all=$(list_browser_selection "$browser_selection")
  # Partition the one canonical Playwright list locally.  The fixture groups
  # use these same title expressions, so this avoids two extra Playwright
  # loader/config startups while still proving their exact union.
  initialize=$(printf '%s\n' "$all" | grep -E "$browser_initialize_selection" || true)
  update=$(printf '%s\n' "$all" | grep -E "$browser_update_selection" || true)
  sandbox=$(printf '%s\n' "$all" | grep -E "$browser_sandbox_selection" || true)
  delete=$(printf '%s\n' "$all" | grep -E "$browser_delete_selection" || true)
  agent_hosts=$(printf '%s\n' "$all" | grep -E "$browser_agent_hosts_selection" || true)
  # Filter the canonical list, rather than asking Playwright for every test
  # outside these tags (which would add unrelated browser acceptance cases).
  other=$(printf '%s\n' "$all" | grep -Ev "$browser_other_exclusion" || true)
  raw_union=$(printf '%s\n' "$initialize" "$update" "$sandbox" "$delete" "$agent_hosts" "$other" | sed '/^$/d' | LC_ALL=C sort)
  all_count=$(printf '%s\n' "$all" | sed '/^$/d' | wc -l | tr -d ' ')
  union_count=$(printf '%s\n' "$raw_union" | sed '/^$/d' | wc -l | tr -d ' ')
  test "$all_count" -gt 0
  test -n "$initialize"
  test -n "$update"
  test -n "$sandbox"
  test -n "$delete"
  test -n "$agent_hosts"
  test -n "$other"
  test "$all" = "$raw_union"
  test "$all_count" = "$union_count"
  printf 'PASS: browser selection union (%s cases)\n' "$all_count"
}
run_fixture() {
  local image=$1 group=$2
  local -a group_env
  if test "$group" = initialize; then
    group_env=("CLAWRIUM_HOSTOPS_BROWSER_GREP=$browser_initialize_selection")
  elif test "$group" = update; then
    # The update shard validates completed edits, recovery, and rotation. It
    # does not assert queue/follower timing, so avoid the fixture-only delay
    # reserved for the initialize/history concurrency coverage.
    group_env=("CLAWRIUM_HOSTOPS_BROWSER_GREP=$browser_update_selection" "CLAWRIUM_TEST_OPERATION_DELAY=0" "CLAWRIUM_HOSTOPS_BROWSER_WORKERS=1")
  elif test "$group" = sandbox; then
    group_env=("CLAWRIUM_HOSTOPS_BROWSER_GREP=$browser_sandbox_selection" "CLAWRIUM_SANDBOX_BROWSER_ONLY=1" "CLAWRIUM_TEST_OPERATION_DELAY=0")
  elif test "$group" = delete; then
    group_env=("CLAWRIUM_HOSTOPS_BROWSER_GREP=$browser_delete_selection" "CLAWRIUM_TEST_OPERATION_DELAY=0" "CLAWRIUM_HOSTOPS_BROWSER_WORKERS=1")
  elif test "$group" = agent-hosts; then
    # Flows on one enrolled SSH target and the test host, one at a time.
    group_env=("CLAWRIUM_HOSTOPS_BROWSER_GREP=$browser_agent_hosts_selection" "CLAWRIUM_SANDBOX_BROWSER_ONLY=1" "CLAWRIUM_TEST_OPERATION_DELAY=0" "CLAWRIUM_HOSTOPS_BROWSER_WORKERS=1")
  else
    group_env=("CLAWRIUM_HOSTOPS_BROWSER_GREP=$browser_selection" "CLAWRIUM_HOSTOPS_BROWSER_GREP_INVERT=$browser_other_exclusion" "CLAWRIUM_HOSTOPS_BROWSER_WORKERS=1")
  fi
  env "${fixture_env[@]}" "${group_env[@]}" "CLAWRIUM_VERIFIER_IMAGE=$image" "CLAWRIUM_HOSTOPS_COMPOSE_OVERRIDE=$ssh_compose_override" "CLAWRIUM_HOSTOPS_FIXTURE=browser-$group" "$root/scripts/run-test-tier.sh" ui "$root/scripts/verify-host-operations.sh" browser
}
prepare_frontend() {
  if "$root/scripts/run-test-tier.sh" ui make frontend-deps; then :; else
    return $?
  fi
  if test -z "$browser_executable"; then
    if "$root/scripts/run-test-tier.sh" ui npx playwright install --with-deps chromium; then :; else
      return $?
    fi
  fi
}

# The host shard needs these owned Docker resources; frontend/export coverage
# does not. Avoiding them there keeps the two hosted jobs genuinely independent.
if ((${#host_groups[@]})); then (
  if docker pull pgvector/pgvector:pg17 >/dev/null; then
    publish_background_status "$postgres_status" 0
  else
    pull_failure=$?
    publish_background_status "$postgres_status" "$pull_failure"
    exit "$pull_failure"
  fi
) & postgres_pull=$!
(
  if build_ssh_fixture_image; then
    publish_background_status "$ssh_fixture_status" 0
  else
    image_failure=$?
    publish_background_status "$ssh_fixture_status" "$image_failure"
    exit "$image_failure"
  fi
) & ssh_fixture_build=$!

# The apt layer is independent of Node work and is intentionally started before
# npm ci. Its named stage lets the final verifier build reuse the exact layer.
(
  if prepare_runtime_dependencies; then
    publish_runtime_status 0
  else
    runtime_failure=$?
    publish_runtime_status "$runtime_failure"
    exit "$runtime_failure"
  fi
) & runtime_dependencies=$!
fi
(
  status=0
  frontend_checks=
  native_admin_warm=
  selection_validation=
  reap_frontend_checks() {
    if test -n "$frontend_checks"; then
      if ! wait_stage 'frontend checks' "$frontend_checks"; then status=1; fi
      frontend_checks=
    fi
  }
  reap_native_admin_warm() {
    if test -n "$native_admin_warm"; then
      if ! wait_stage 'native verifier admin warm build' "$native_admin_warm"; then status=1; fi
      native_admin_warm=
    fi
  }
  reap_selection_validation() {
    if test -n "$selection_validation"; then
      if ! wait_stage 'browser selection union' "$selection_validation"; then status=1; fi
      selection_validation=
    fi
  }
  # Keep this child inside the pipeline which owns the runtime context and can
  # reap it on every early-exit path; build_native_verifier is a background
  # grandchild and cannot reliably wait for an outer-shell child.
  if ((${#host_groups[@]})); then build_native_admin_warm & native_admin_warm=$!; fi
  if prepare_frontend; then
    publish_deps_status ready
    verify_browser_selection_union & selection_validation=$!
  else
    frontend_status=$?
    publish_deps_status failed
    record_failure 'frontend dependencies' "$frontend_status"
    reap_native_admin_warm
    exit "$frontend_status"
  fi

  # Lint and DOM tests read the installed tree only; build writes the export.
  if test "$frontend_part" = 1; then run_frontend_checks & frontend_checks=$!; fi
  run_export & export_build=$!
  if wait_stage 'frontend export build' "$export_build"; then
    if copy_generated_export; then
      if ((${#host_groups[@]})); then build_native_verifier & native_verifier=$!; fi
    else
      export_copy_failure=$?
      record_failure 'generated export handoff' "$export_copy_failure"
      status=1
    fi
  else
    status=1
  fi

  if ! test "${native_verifier:-}"; then
    # Keep the sibling checks and dependency branch observable even when the
    # export failed before the native verifier could start.
    native_verifier=''
  fi
  if ((${#host_groups[@]})); then
    if wait_runtime_dependencies; then :; else
      runtime_failure=$?
      record_failure 'verifier runtime dependencies' "$runtime_failure"
      status=1
    fi
    if test -n "$native_verifier"; then
      if ! wait_stage 'native verifier builds' "$native_verifier"; then status=1; fi
    else
      printf 'SKIP: native verifier builds (frontend export unavailable)\n' >&2
      status=1
    fi
  fi
  reap_native_admin_warm
  reap_selection_validation
  if ((${#host_groups[@]})); then
    if ! wait_background_status 'shared SSH fixture image build' "$ssh_fixture_status" "$ssh_fixture_build"; then status=1; fi
    if ! wait_background_status 'Postgres image pull' "$postgres_status" "$postgres_pull"; then status=1; fi
  fi
  if ((${#host_groups[@]})) && test -f "$ssh_image_file"; then
    if write_ssh_compose_override "$(<"$ssh_image_file")"; then :; else
      override_failure=$?
      record_failure 'SSH fixture override' "$override_failure"
      status=1
    fi
  elif ((${#host_groups[@]})); then
    printf 'SKIP: SSH fixture override (fixture image unavailable)\n' >&2
    status=1
  fi
  if test "$status" -ne 0; then
    reap_frontend_checks
    exit "$status"
  fi
  if ((${#host_groups[@]})); then
    if image=$(build_verifier_image); then :; else
      image_failure=$?
      record_failure 'verifier image build' "$image_failure"
      reap_frontend_checks
      exit "$image_failure"
    fi
  fi

  # Initialization retains source order. Update and delete exercise generated
  # enrollments, leaving the legacy queue and history targets in their own stack.
  fixture_pids=()
  for group in "${host_groups[@]}"; do run_fixture "$image" "$group" & fixture_pids+=("$!"); done
  if test "$frontend_part" = 1; then run_export_assertions & export_assertions=$!; fi
  # These checks have no dependency on a running host fixture.  Deliberately
  # wait only after the fixture has begun so a lint or DOM tail cannot delay
  # the real browser surface.
  reap_frontend_checks
  for index in "${!host_groups[@]}"; do
    if ! wait_stage "host operations ${host_groups[$index]} fixture" "${fixture_pids[$index]}"; then status=1; fi
  done
  if test "$frontend_part" = 1; then
    if ! wait_stage 'export assertions' "$export_assertions"; then status=1; fi
  fi
  exit "$status"
) & pipeline=$!

status=0
if ! wait_stage 'UI pipeline' "$pipeline"; then status=1; fi
# A dependency failure before the frontend reaches its wait point must still be
# reported after every independent branch has finished.
if ((${#host_groups[@]})); then
  if ! wait_stage 'verifier runtime dependency branch' "$runtime_dependencies"; then status=1; fi
  if ! wait_stage 'shared SSH fixture image build' "$ssh_fixture_build"; then status=1; fi
  if ! wait_stage 'Postgres image pull' "$postgres_pull"; then status=1; fi
fi
exit "$status"
