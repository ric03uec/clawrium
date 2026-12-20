#!/usr/bin/env bash
# Sanitized, no-Docker regression fixture for the README's interactive groups.
set -euo pipefail

root=$(mktemp -d /tmp/clawrium-1102-pty.XXXXXX)
trap 'find "$root" -depth -delete' EXIT
home="$root/home"; unrelated="$root/unrelated"; stubs="$root/stubs"; log="$root/commands.log"
mkdir -p "$home" "$unrelated" "$stubs"

cat > "$stubs/curl" <<'STUB'
#!/usr/bin/env bash
set -euo pipefail
out=''; last=''
while (($#)); do case "$1" in -fLo) out=$2; shift 2;; *) last=$1; shift;; esac; done
dest=${out:-${last##*/}}
case "$last" in
  *compose.install.yaml) printf 'services: {}\n' > "$dest" ;;
  *clawctl-linux-*) cat > "$dest" <<'CLIENT'
#!/usr/bin/env bash
set -euo pipefail
case "${1:-}" in
version) printf '%s\n' 26.12.2;; server|status|sign-out) :;; sign-in) test -t 0; read -r -s ignored;; password) test "${2:-}" = change; test -t 0; read -r -s ignored; read -r -s ignored;; esac
CLIENT
    chmod 0755 "$dest" ;;
  *checksums.txt) /usr/bin/sha256sum clawctl-linux-amd64 > "$dest" ;;
  *) : ;;
esac
STUB
cat > "$stubs/docker" <<'STUB'
#!/usr/bin/env bash
set -euo pipefail
printf '%s|%s\n' "$PWD" "$*" >> "$README_FIXTURE_LOG"
STUB
cat > "$stubs/od" <<'STUB'
#!/usr/bin/env bash
set -euo pipefail
n=0; test -f "$README_FIXTURE_ROOT/od-count" && n=$(cat "$README_FIXTURE_ROOT/od-count")
n=$((n+1)); printf '%s' "$n" > "$README_FIXTURE_ROOT/od-count"
if [ "$n" = 1 ]; then printf '%040d\n' 1; else printf '%040d\n' 2; fi
STUB
chmod 0755 "$stubs/curl" "$stubs/docker" "$stubs/od"

cat > "$root/walkthrough.sh" <<'WALK'
#!/usr/bin/env bash
set -euo pipefail
cd -- "$README_UNRELATED"
(
set -euo pipefail
install_dir="$HOME/clawrium-26.12.2"; server_port=8080; mkdir -m 0700 -- "$install_dir"; cd -- "$install_dir"
curl -fLO https://raw.githubusercontent.com/ric03uec/clawrium/v26.12.2/compose.install.yaml
umask 077; db_password=$(od -An -N20 -tx1 /dev/urandom | tr -d ' \n'); admin_password=$(od -An -N20 -tx1 /dev/urandom | tr -d ' \n')
test "${#db_password}" -eq 40; test "${#admin_password}" -eq 40; test "$db_password" != "$admin_password"
{ printf '%s\n' 'CLAWRIUM_IMAGE=ghcr.io/ric03uec/clawrium'; printf '%s\n' 'CLAWRIUM_VERSION=26.12.2'; printf 'CLAWRIUM_PORT=%s\n' "$server_port"; printf 'CLAWRIUM_DB_PASSWORD=%s\n' "$db_password"; printf 'CLAWRIUM_ADMIN_PASSWORD=%s\n' "$admin_password"; } > .env
unset db_password admin_password; docker compose -f compose.install.yaml --env-file .env up -d --wait; curl -fsS "http://127.0.0.1:$server_port/healthz"
)
test "$PWD" = "$README_UNRELATED"
(
set -euo pipefail
cd -- "$HOME/clawrium-26.12.2"; pw=''; trap 'unset pw' EXIT; read -rsp 'New admin password: ' pw; printf '\n'; printf '%s' "$pw" | docker compose -f compose.install.yaml --env-file .env exec -T server clawrium-admin reset-password --password-stdin
)
test "$PWD" = "$README_UNRELATED"
(
set -euo pipefail
cd -- "$HOME/clawrium-26.12.2"; clawctl_asset=clawctl-linux-amd64; curl -fLO "https://github.com/ric03uec/clawrium/releases/download/v26.12.2/$clawctl_asset"; curl -fLO https://github.com/ric03uec/clawrium/releases/download/v26.12.2/checksums.txt; grep "  $clawctl_asset$" checksums.txt | sha256sum -c -; install -d -m 0755 "$HOME/.local/bin"; install -m 0755 "$clawctl_asset" "$HOME/.local/bin/clawctl"; "$HOME/.local/bin/clawctl" version
)
test "$PWD" = "$README_UNRELATED"
(
set -euo pipefail
server_port=8080; cd -- "$HOME/clawrium-26.12.2"; install -d -m 0700 .clawctl-config; export CLAWRIUM_CONFIG_DIR="$PWD/.clawctl-config"; clawctl_bin="$HOME/.local/bin/clawctl"; test -x "$clawctl_bin"; "$clawctl_bin" server set "http://127.0.0.1:$server_port"; "$clawctl_bin" sign-in; "$clawctl_bin" status; "$clawctl_bin" password change; "$clawctl_bin" sign-out
)
test "$PWD" = "$README_UNRELATED"
(
set -euo pipefail
cd -- "$HOME/clawrium-26.12.2"; curl -fLO https://raw.githubusercontent.com/ric03uec/clawrium/v26.12.2/compose.https.yaml; mkdir -p deploy/https; curl -fLo deploy/https/Caddyfile.managed https://raw.githubusercontent.com/ric03uec/clawrium/v26.12.2/deploy/https/Caddyfile.managed
)
test "$PWD" = "$README_UNRELATED"
(
set -euo pipefail
cd -- "$HOME/clawrium-26.12.2"; docker compose -f compose.install.yaml --env-file .env down
)
test "$PWD" = "$README_UNRELATED"
WALK
chmod 0755 "$root/walkthrough.sh"
test ! -e "$home/.local/bin/clawctl"
printf 'recovery-password\nclient-password\ncurrent-password\nnew-password\n' | script -qefc "env PATH='$stubs:/usr/bin:/bin' HOME='$home' README_UNRELATED='$unrelated' README_FIXTURE_LOG='$log' README_FIXTURE_ROOT='$root' '$root/walkthrough.sh'" /dev/null >/dev/null
test -x "$home/.local/bin/clawctl"
test "$(wc -l < "$log")" -eq 3
grep -F "$home/clawrium-26.12.2|compose -f compose.install.yaml --env-file .env up -d --wait" "$log" >/dev/null
grep -F "$home/clawrium-26.12.2|compose -f compose.install.yaml --env-file .env exec -T server clawrium-admin reset-password --password-stdin" "$log" >/dev/null
grep -F "$home/clawrium-26.12.2|compose -f compose.install.yaml --env-file .env down" "$log" >/dev/null
printf 'README PTY walkthrough fixture passed\n'
