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
  hold-operation)
    : "${2:?service is required}"
    "${compose[@]}" exec -T "$2" sh -c ': > /tmp/clawrium-operation-hold'
    ;;
  release-operation)
    : "${2:?service is required}"
    "${compose[@]}" exec -T "$2" sh -c 'rm -f /tmp/clawrium-operation-hold'
    ;;
  add-authorized-key)
    : "${2:?service is required}"
    : "${3:?user is required}"
    # Read the public key from stdin so fixture credentials never become an
    # argv value or a durable compose artifact. This is used only for an
    # independently generated, disposable verifier key.
    "${compose[@]}" exec -T "$2" sh -ceu '
      key=$(cat)
      case "$key" in ssh-ed25519\ *) ;; *) exit 2;; esac
      home=$(getent passwd "$1" | cut -d: -f6)
      grep -qxF "$key" "$home/.ssh/authorized_keys" || printf "%s\\n" "$key" >> "$home/.ssh/authorized_keys"
    ' sh "$3"
    ;;
  set-authorized-keys-mode)
    : "${2:?service is required}"
    : "${3:?user is required}"
    : "${4:?mode is required}"
    case "$4" in 400|600) ;; *) echo 'mode must be 400 or 600' >&2; exit 2;; esac
    "${compose[@]}" exec -T "$2" sh -ceu 'home=$(getent passwd "$1" | cut -d: -f6); chmod "$2" "$home/.ssh/authorized_keys"' sh "$3" "$4"
    ;;
  fail-retire-after-next-key)
    : "${2:?service is required}"
    : "${3:?user is required}"
    # This watches the real target file and changes permissions only after the
    # authorize playbook has added its next key. The retire playbook therefore
    # encounters a genuine remote write failure while both credentials remain
    # usable for recovery testing.
    "${compose[@]}" exec -d "$2" sh -ceu '
      home=$(getent passwd "$1" | cut -d: -f6); file="$home/.ssh/authorized_keys"
      before=$(sha256sum "$file")
      for n in $(seq 1 200); do
        test "$(sha256sum "$file")" != "$before" && { chmod 400 "$file"; exit 0; }
        sleep 0.05
      done
      exit 1
    ' sh "$3"
    ;;
  install-retire-barrier)
    # This wrapper is verifier-only and delegates all non-armed invocations to
    # the real Ansible binary. Its two marker files stay inside the owned
    # kernel container and are removed by remove-retire-barrier.
    "${compose[@]}" exec -T server sh -ceu '
      test ! -e /usr/bin/ansible-playbook.real
      mv /usr/bin/ansible-playbook /usr/bin/ansible-playbook.real
      printf "%s\\n" "#!/bin/sh" "for playbook; do :; done" "if test -f /tmp/clawrium-retire-armed && grep -q \"state: absent\" \"\$playbook\"; then touch /tmp/clawrium-retire-ready; while test ! -f /tmp/clawrium-retire-release; do sleep 0.02; done; fi" "exec /usr/bin/ansible-playbook.real \"\$@\"" > /usr/bin/ansible-playbook
      chmod 755 /usr/bin/ansible-playbook
      : > /tmp/clawrium-retire-armed
    '
    ;;
  wait-retire-barrier)
    for n in $(seq 1 500); do "${compose[@]}" exec -T server test -f /tmp/clawrium-retire-ready && exit 0; sleep 0.02; done
    echo 'retire barrier was not reached' >&2; exit 1
    ;;
  release-retire-barrier)
    "${compose[@]}" exec -T server sh -c ': > /tmp/clawrium-retire-release'
    ;;
  remove-retire-barrier)
    # Do not remove the live binary unless this verifier installed its owned
    # wrapper first. The assertion must run before any destructive cleanup so
    # a missing barrier reports its original failure and leaves Ansible intact.
    "${compose[@]}" exec -T server sh -ceu 'test -e /usr/bin/ansible-playbook.real; rm -f /tmp/clawrium-retire-armed /tmp/clawrium-retire-ready /tmp/clawrium-retire-release /usr/bin/ansible-playbook; mv /usr/bin/ansible-playbook.real /usr/bin/ansible-playbook'
    ;;
  block-authorized-key-writes)
    : "${2:?service is required}"; : "${3:?user is required}"
    "${compose[@]}" exec -T "$2" sh -ceu 'home=$(getent passwd "$1" | cut -d: -f6); chmod 500 "$home/.ssh"' sh "$3"
    ;;
  allow-authorized-key-writes)
    : "${2:?service is required}"; : "${3:?user is required}"
    "${compose[@]}" exec -T "$2" sh -ceu 'home=$(getent passwd "$1" | cut -d: -f6); chmod 700 "$home/.ssh"' sh "$3"
    ;;
  *)
    echo 'usage: host-enrollment-fixture.sh block-prepare SERVICE USER | clear-prepare-block SERVICE USER | set-machine-id SERVICE ID | remove-managed-state SERVICE | hold-operation SERVICE | release-operation SERVICE | add-authorized-key SERVICE USER | set-authorized-keys-mode SERVICE USER MODE | install-retire-barrier | wait-retire-barrier | release-retire-barrier | remove-retire-barrier | block-authorized-key-writes SERVICE USER | allow-authorized-key-writes SERVICE USER' >&2
    exit 2
    ;;
esac
