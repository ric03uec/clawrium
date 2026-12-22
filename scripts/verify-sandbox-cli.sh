#!/usr/bin/env bash
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd); : "${CLAWRIUM_HOSTOPS_URL:?}" "${CLAWRIUM_HOSTOPS_PASSWORD:?}"
tmp=$(mktemp -d); trap 'rm -rf "$tmp"' EXIT
bin=$tmp/clawctl; export CLAWRIUM_CONFIG_DIR=$tmp/config
go build -o "$bin" "$root/backend/client/cmd/clawctl"; cli(){ "$bin" "$@"; }
cli server set "$CLAWRIUM_HOSTOPS_URL" >/dev/null; printf '%s\n' "$CLAWRIUM_HOSTOPS_PASSWORD" | cli sign-in --password-stdin >/dev/null
cli settings get >"$tmp/settings-initial"; grep -Fq 'Default max install count: 3' "$tmp/settings-initial"
cli sandbox create cli-explicit --description 'CLI fixture' --label origin=cli --max-install-count 2 >$tmp/create
id=$(sed -n 's/^Identifier: //p' "$tmp/create"); grep -Fq 'Description: CLI fixture' "$tmp/create"; cli sandbox describe "$id" >"$tmp/describe-id"; grep -Fq 'Max install count: 2' "$tmp/describe-id"; cli sandbox get >"$tmp/list"; grep -Fq "cli-explicit $id" "$tmp/list"
cli settings set default-max-install-count 5 >"$tmp/settings-updated"; grep -Fq 'Default max install count: 5' "$tmp/settings-updated"; cli sandbox create cli-default >"$tmp/default"; grep -Fq 'Max install count: 5' "$tmp/default"; cli sandbox describe cli-explicit >"$tmp/describe-explicit"; grep -Fq 'Max install count: 2' "$tmp/describe-explicit"
original_id=$id; original_fp=$(sed -n 's/^Key fingerprint: //p' "$tmp/create")
cli sandbox edit cli-explicit --name cli-renamed --description 'CLI edited' --label origin=edited --max-install-count 3 >"$tmp/edit"
grep -Fq "Identifier: $original_id" "$tmp/edit"; grep -Fq 'Name: cli-renamed' "$tmp/edit"; grep -Fq 'Description: CLI edited' "$tmp/edit"; grep -Fq 'Labels: origin=edited' "$tmp/edit"
cli sandbox edit "$original_id" --replace-keys >"$tmp/rotate"; grep -Fq 'Key replaced at:' "$tmp/rotate"; test "$original_fp" != "$(sed -n 's/^Key fingerprint: //p' "$tmp/rotate")"
if cli sandbox edit cli-renamed --max-install-count 0 >"$tmp/edit-invalid" 2>&1; then exit 1; fi
grep -Fq 'whole number of 1 or more' "$tmp/edit-invalid"
if cli sandbox create cli-explicit >$tmp/duplicate 2>&1; then exit 1; fi
grep -Fq 'already exists' $tmp/duplicate
if cli sandbox create bad --max-install-count 0 >$tmp/invalid 2>&1; then exit 1; fi
grep -Fq 'whole number of 1 or more' $tmp/invalid
# #1147: the compiled client starts one durable operation, follows its exact
# ID, and reads the retained operation under the sandbox afterwards.
cli sandbox create cli-install --max-install-count 1 >"$tmp/install-create"
install_id=$(sed -n 's/^Identifier: //p' "$tmp/install-create")
install_host=ready-host
cli sandbox install "$install_id" --host "$install_host" >"$tmp/install"
install_op=$(sed -n 's/^Operation: //p' "$tmp/install")
test -n "$install_op"; grep -Fq 'sandbox install succeeded' "$tmp/install"
cli sandbox logs "$install_id" --host "$install_host" >"$tmp/install-logs"
grep -Fq "$install_op succeeded" "$tmp/install-logs"; grep -Fq 'sandbox install succeeded' "$tmp/install-logs"
if cli sandbox install "$install_id" --host "$install_host" >"$tmp/install-duplicate" 2>&1; then exit 1; fi
grep -Fq 'already installed' "$tmp/install-duplicate"
# #1148: a CLI-originated generation change is followed by exact operation ID
# and remains available through retained sandbox logs.
install_fp=$(sed -n 's/^Key fingerprint: //p' "$tmp/install-create")
cli sandbox edit "$install_id" --replace-keys >"$tmp/sync-rotate"
sync_fp=$(sed -n 's/^Key fingerprint: //p' "$tmp/sync-rotate")
test -n "$sync_fp"; test "$sync_fp" != "$install_fp"
cli sandbox sync "$install_id" --host "$install_host" >"$tmp/sync"
sync_op=$(sed -n 's/^Operation: //p' "$tmp/sync")
test -n "$sync_op"; grep -Fq 'sandbox sync succeeded' "$tmp/sync"
cli sandbox logs "$install_id" --host "$install_host" >"$tmp/sync-logs"
grep -Fq "$sync_op succeeded" "$tmp/sync-logs"; grep -Fq 'sandbox sync succeeded' "$tmp/sync-logs"
if cli sandbox sync "$install_id" --host missing-host >"$tmp/sync-missing" 2>&1; then exit 1; fi
grep -Fq 'host not found' "$tmp/sync-missing"
# #1149: compiled clawctl follows uninstall by operation ID, frees the slot,
# and submits the exact displayed inventory for destructive sandbox deletion.
cli sandbox create cli-uninstall --max-install-count 1 >"$tmp/uninstall-create"
uninstall_id=$(sed -n 's/^Identifier: //p' "$tmp/uninstall-create")
cli sandbox install "$uninstall_id" --host "$install_host" >"$tmp/uninstall-install"
cli sandbox uninstall "$uninstall_id" --host "$install_host" >"$tmp/uninstall"
uninstall_op=$(sed -n 's/^Operation: //p' "$tmp/uninstall")
test -n "$uninstall_op"; grep -Fq 'sandbox uninstall succeeded' "$tmp/uninstall"
cli sandbox logs "$uninstall_id" --host "$install_host" >"$tmp/uninstall-logs"
grep -Fq "$uninstall_op succeeded" "$tmp/uninstall-logs"
cli sandbox install "$uninstall_id" --host "$install_host" >"$tmp/uninstall-reinstall"
cli sandbox delete "$uninstall_id" --confirm-name cli-uninstall >"$tmp/uninstall-delete"
grep -Fq 'Deleting sandbox cli-uninstall from hosts:' "$tmp/uninstall-delete"; grep -Fq 'Deleted sandbox: cli-uninstall' "$tmp/uninstall-delete"
cli sandbox create cli-zero-delete >"$tmp/zero-delete-create"
zero_id=$(sed -n 's/^Identifier: //p' "$tmp/zero-delete-create")
cli sandbox delete "$zero_id" --confirm-name cli-zero-delete >"$tmp/zero-delete"
grep -Fq 'Deleted sandbox: cli-zero-delete' "$tmp/zero-delete"
# The normal operator path prints the precise inventory then reads the typed
# confirmation. A wrong answer must not issue a destructive request.
cli sandbox create cli-interactive-delete >"$tmp/interactive-create"
interactive_id=$(sed -n 's/^Identifier: //p' "$tmp/interactive-create")
if printf '%s\n' wrong-name | cli sandbox delete "$interactive_id" >"$tmp/interactive-wrong" 2>&1; then exit 1; fi
grep -Fq 'sandbox deletion declined' "$tmp/interactive-wrong"
cli sandbox describe "$interactive_id" >"$tmp/interactive-still-there"
printf '%s\n' cli-interactive-delete | cli sandbox delete "$interactive_id" >"$tmp/interactive-delete"
grep -Fq 'Type the sandbox name "cli-interactive-delete"' "$tmp/interactive-delete"; grep -Fq 'Deleted sandbox: cli-interactive-delete' "$tmp/interactive-delete"
