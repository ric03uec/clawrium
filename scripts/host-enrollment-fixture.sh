#!/usr/bin/env bash
# Test-only controls for the disposable SSH targets used by #1121 acceptance.
# They change state inside the named Compose project and never touch a host.
set -euo pipefail

root=$(cd "$(dirname "$0")/.." && pwd)
: "${CLAWRIUM_HOSTOPS_PROJECT:?CLAWRIUM_HOSTOPS_PROJECT is required}"
compose=(docker compose -p "$CLAWRIUM_HOSTOPS_PROJECT" -f "$root/build/docker-compose.yml" -f "$root/build/docker-compose.test.yml" -f "$root/build/docker-compose.host-operations.yml" --env-file /dev/null)
if test -n "${CLAWRIUM_HOSTOPS_COMPOSE_OVERRIDE:-}"; then
  test -f "$CLAWRIUM_HOSTOPS_COMPOSE_OVERRIDE"
  compose=(docker compose -p "$CLAWRIUM_HOSTOPS_PROJECT" -f "$root/build/docker-compose.yml" -f "$root/build/docker-compose.test.yml" -f "$root/build/docker-compose.host-operations.yml" -f "$CLAWRIUM_HOSTOPS_COMPOSE_OVERRIDE" --env-file /dev/null)
fi

case "${1:-}" in
  block-prepare)
    : "${2:?service is required}"
    : "${3:?user is required}"
    # A regular file where the real workflow requires a directory makes the
    # actual preparation fail; no runner, response, or playbook is faked.
    "${compose[@]}" exec -T "$2" sh -c 'rm -rf "/home/$1/.config/clawrium"; mkdir -p "/home/$1/.config"; : > "/home/$1/.config/clawrium"; chown -R "$1:$1" "/home/$1/.config"' sh "$3"
    ;;
  clear-prepare-block)
    : "${2:?service is required}"
    : "${3:?user is required}"
    "${compose[@]}" exec -T "$2" sh -c 'rm -f "/home/$1/.config/clawrium"; rmdir "/home/$1/.config" 2>/dev/null || true' sh "$3"
    ;;
  set-machine-id)
    : "${2:?service is required}"
    : "${3:?machine id is required}"
    case "$3" in *[!a-zA-Z0-9-]*|'') echo 'machine id must be alphanumeric or hyphen' >&2; exit 2;; esac
    "${compose[@]}" exec -T "$2" sh -c 'printf "%s\\n" "$1" > /etc/machine-id' sh "$3"
    ;;
  remove-managed-state)
    : "${2:?service is required}"
    "${compose[@]}" exec -T "$2" sh -c 'rm -f /home/clawrium/.config/clawrium/host-state.json'
    ;;
  *)
    echo 'usage: host-enrollment-fixture.sh block-prepare SERVICE USER | clear-prepare-block SERVICE USER | set-machine-id SERVICE ID | remove-managed-state SERVICE' >&2
    exit 2
    ;;
esac
