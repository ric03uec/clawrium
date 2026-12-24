package operations

// The script an operator runs once, by hand, on a new host: it creates the
// account Clawrium signs in with, authorizes its public key, and installs the
// two root helpers that add and remove sandbox accounts. Pasting it into a bash
// terminal and running it as a file behave the same.

import "strings"

func setupBlock(user, publicKey string) string {
	// The helpers go in first: nothing after them is replaced inside them.
	return strings.NewReplacer(
		"@@USER@@", shellQuote(user),
		"@@KEY@@", shellQuote(publicKey),
		"@@PROVISIONER@@\n", sandboxProvisioner,
		"@@REMOVER@@\n", sandboxRemover,
	).Replace(setupScript)
}

func shellQuote(v string) string { return "'" + strings.ReplaceAll(v, "'", "'\\''") + "'" }

const setupScript = `#!/usr/bin/env bash
# Clawrium host setup.
#
# Creates the account Clawrium signs in with, authorizes Clawrium's key for it,
# and installs the two root commands that add and remove sandbox accounts.
# Run it yourself, as root or as a user with sudo. It is safe to run again.
# It holds only a public key.

CLAWRIUM_USER=@@USER@@
CLAWRIUM_KEY=@@KEY@@

# Run one command as root.
as_root() {
  if [ "$(id -u)" -eq 0 ]; then
    "$@"
  else
    sudo "$@"
  fi
}

# Say what is happening, and remember it for the failure message.
step() {
  STEP=$1
  echo "==> $STEP"
}

# The account that Clawrium signs in with.
create_account() {
  step "Create the $CLAWRIUM_USER account"
  if id -u "$CLAWRIUM_USER" >/dev/null 2>&1; then
    echo "    It already exists."
  else
    as_root useradd --create-home --shell /bin/bash "$CLAWRIUM_USER"
  fi
}

# Let Clawrium's key sign in to the account, keeping any other keys.
authorize_key() {
  local home group authorized
  step "Authorize Clawrium's key"
  home=$(getent passwd "$CLAWRIUM_USER" | cut -d: -f6)
  group=$(id -gn "$CLAWRIUM_USER")
  authorized="$home/.ssh/authorized_keys"
  as_root install -d -m 700 -o "$CLAWRIUM_USER" -g "$group" "$home/.ssh"
  as_root touch "$authorized"
  if ! as_root grep -qxF "$CLAWRIUM_KEY" "$authorized"; then
    # Start the key on its own line.
    if [ -n "$(as_root tail -c 1 "$authorized")" ]; then
      echo | as_root tee -a "$authorized" >/dev/null
    fi
    printf '%s\n' "$CLAWRIUM_KEY" | as_root tee -a "$authorized" >/dev/null
  fi
  as_root chown "$CLAWRIUM_USER:$group" "$authorized"
  as_root chmod 600 "$authorized"
}

# The two root commands Clawrium uses to add and remove sandbox accounts.
install_sandbox_helpers() {
  step "Install the sandbox helpers"
  as_root install -d -m 755 /usr/local/libexec

  as_root tee /usr/local/libexec/clawrium-provision-sandbox >/dev/null <<'CLAWRIUM_PROVISIONER'
@@PROVISIONER@@
CLAWRIUM_PROVISIONER

  as_root tee /usr/local/libexec/clawrium-remove-sandbox >/dev/null <<'CLAWRIUM_REMOVER'
@@REMOVER@@
CLAWRIUM_REMOVER

  as_root chown root:root /usr/local/libexec/clawrium-provision-sandbox /usr/local/libexec/clawrium-remove-sandbox
  as_root chmod 755 /usr/local/libexec/clawrium-provision-sandbox /usr/local/libexec/clawrium-remove-sandbox
}

# Let the account run those two commands, and nothing else, as root.
allow_sandbox_helpers() {
  local rule
  step "Allow $CLAWRIUM_USER to run the sandbox helpers"
  rule="$CLAWRIUM_USER ALL=(root) NOPASSWD: /usr/local/libexec/clawrium-provision-sandbox, /usr/local/libexec/clawrium-remove-sandbox"
  # Checked first, so that a bad line never lands in /etc/sudoers.d.
  printf '%s\n' "$rule" | as_root visudo -cf - >/dev/null
  printf '%s\n' "$rule" | as_root tee /etc/sudoers.d/clawrium-sandbox-provisioner >/dev/null
  as_root chmod 440 /etc/sudoers.d/clawrium-sandbox-provisioner
}

# A subshell, so that a failure stops the setup without closing your shell.
main() (
  set -Eeuo pipefail
  STEP="Start"
  trap 'echo "Clawrium setup failed at: $STEP" >&2' ERR
  create_account
  authorize_key
  install_sandbox_helpers
  allow_sandbox_helpers
  echo "Clawrium host setup finished. Validate the host in Clawrium."
)

main
`

const sandboxProvisioner = `#!/bin/sh
# Create or reuse one sandbox account and authorize its key.
# Usage: clawrium-provision-sandbox claw-IDENTIFIER IDENTIFIER PUBLIC_KEY
set -eu

fail() {
  echo "$2" >&2
  exit "$1"
}

test "$#" = 3 || fail 64 'invalid sandbox provisioning request'
user=$1
identifier=$2
key=$3

# Accept only a well-formed identifier, its own account name and an ed25519 key.
case "$identifier" in
  ''|*[!a-z0-9-]*) fail 64 'invalid sandbox provisioning request' ;;
esac
test "$user" = "claw-$identifier" || fail 64 'invalid sandbox provisioning request'
case "$key" in
  'ssh-ed25519 '*) ;;
  *) fail 64 'invalid sandbox public key' ;;
esac
case "${key#ssh-ed25519 }" in
  *' '*|*'\t'*|'') fail 64 'invalid sandbox public key' ;;
esac
printf '%s\n' "$key" | ssh-keygen -lf - >/dev/null 2>&1 || fail 64 'invalid sandbox public key'

# An existing account is reused only if Clawrium created it.
install -d -m 700 -o root -g root /var/lib/clawrium/sandbox-owners
owner="/var/lib/clawrium/sandbox-owners/$identifier"
if entry=$(getent passwd "$user"); then
  oldifs=$IFS
  IFS=:
  # shellcheck disable=SC2086 # split the passwd entry into its fields
  set -- $entry
  IFS=$oldifs
  if ! { test "$1" = "$user" && test "$6" = "/home/$user"; }; then
    fail 65 'sandbox account is unsafe'
  fi
  if ! { test -f "$owner" && test ! -L "$owner" && test "$(cat "$owner")" = "$user"; }; then
    fail 65 'sandbox user already exists'
  fi
else
  test "$?" = 2 || fail 65 'sandbox account lookup failed'
  useradd --create-home --shell /bin/bash --comment "clawrium-sandbox-$identifier" --groups '' "$user"
  umask 077
  printf '%s\n' "$user" >"$owner"
fi

home="/home/$user"
if ! { test ! -L "$home" && test -d "$home"; }; then
  fail 65 'sandbox account is unsafe'
fi

# Write the key as the sandbox account itself, never as root.
# shellcheck disable=SC2016 # the inner shell expands these, not this one
exec runuser -u "$user" -- env HOME="$home" SANDBOX_KEY="$key" sh -ceu '
  install -d -m 700 "$HOME/.ssh"
  test ! -L "$HOME/.ssh" && test -d "$HOME/.ssh"
  authorized="$HOME/.ssh/authorized_keys"
  if test -e "$authorized"; then
    test ! -L "$authorized" && test -f "$authorized"
  fi
  grep -qxF "$SANDBOX_KEY" "$authorized" 2>/dev/null && exit 0
  tmp=$(mktemp "$HOME/.ssh/.authorized_keys.XXXXXX")
  trap "rm -f \"$tmp\"" EXIT
  test ! -e "$authorized" || cat "$authorized" >"$tmp"
  printf "%s\\n" "$SANDBOX_KEY" >>"$tmp"
  chmod 600 "$tmp"
  mv -f "$tmp" "$authorized"
'
`

const sandboxRemover = `#!/bin/sh
# Remove one sandbox account that Clawrium created, with its home directory.
# Usage: clawrium-remove-sandbox claw-IDENTIFIER IDENTIFIER
set -eu

fail() {
  echo "$2" >&2
  exit "$1"
}

test "$#" = 2 || fail 64 'invalid sandbox removal request'
user=$1
identifier=$2
case "$identifier" in
  ''|*[!a-z0-9-]*) fail 64 'invalid sandbox removal request' ;;
esac
test "$user" = "claw-$identifier" || fail 64 'invalid sandbox removal request'
owner="/var/lib/clawrium/sandbox-owners/$identifier"

# An account that is already gone only needs its ownership marker cleared.
if entry=$(getent passwd "$user"); then
  :
else
  status=$?
  test "$status" = 2 || fail 65 'sandbox account lookup failed'
  if test -e "$owner"; then
    if ! { test -f "$owner" && test ! -L "$owner" && test "$(cat "$owner")" = "$user"; }; then
      fail 65 'sandbox ownership marker is unsafe'
    fi
    test ! -e "/home/$user" || fail 65 'sandbox account removal is incomplete'
    rm -f "$owner"
  fi
  exit 0
fi

# Remove only an account that carries both of Clawrium's marks.
oldifs=$IFS
IFS=:
# shellcheck disable=SC2086 # split the passwd entry into its fields
set -- $entry
IFS=$oldifs
if ! { test "$1" = "$user" && test "$3" -ge 1000 && test "$5" = "clawrium-sandbox-$identifier" && test "$6" = "/home/$user"; }; then
  fail 65 'sandbox account is unsafe'
fi
if ! { test -f "$owner" && test ! -L "$owner" && test "$(cat "$owner")" = "$user"; }; then
  fail 65 'sandbox ownership marker is missing'
fi
userdel --remove "$user"
rm -f "$owner"
`
