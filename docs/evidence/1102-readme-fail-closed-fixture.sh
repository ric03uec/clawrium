#!/usr/bin/env bash
# No-Docker checks for the fail-closed setup and checksum patterns in README.
set -euo pipefail

root=$(mktemp -d /tmp/clawrium-1102-fail-closed.XXXXXX)
trap 'find "$root" -depth -delete' EXIT
mkdir "$root/existing"
printf 'sentinel\n' > "$root/sentinel"

set +e
bash -c 'set -euo pipefail; install_dir="$1/existing"; mkdir -m 0700 -- "$install_dir"; cd -- "$install_dir"; : > .env' bash "$root" >/dev/null 2>&1
existing_exit=$?
bash -c 'set -euo pipefail; cd(){ return 1; }; install_dir="$1/new"; mkdir -m 0700 -- "$install_dir"; cd -- "$install_dir"; : > .env' bash "$root" >/dev/null 2>&1
cd_exit=$?
printf '%s  clawctl-linux-amd64\n' '0000000000000000000000000000000000000000000000000000000000000000' > "$root/checksums.txt"
printf 'not-a-client\n' > "$root/clawctl-linux-amd64"
bash -c 'set -euo pipefail; cd "$1"; grep "  clawctl-linux-amd64$" checksums.txt | sha256sum -c -; install -m 0755 clawctl-linux-amd64 installed' bash "$root" >/dev/null 2>&1
checksum_exit=$?
set -e

test "$existing_exit" -ne 0; test "$cd_exit" -ne 0; test "$checksum_exit" -ne 0
test ! -e "$root/existing/.env"; test ! -e "$root/new/.env"; test ! -e "$root/installed"; test -f "$root/sentinel"
printf 'existing_path_exit=%s cd_failure_exit=%s checksum_failure_exit=%s no_unrelated_write=passed\n' "$existing_exit" "$cd_exit" "$checksum_exit"
