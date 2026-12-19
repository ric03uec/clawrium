#!/bin/sh
set -eu

fail() { echo "clawrium HTTPS configuration error: $1" >&2; exit 64; }
bare_dns() {
  value=$1
  case "$value" in ''|*://*|*/*|*:*|*@*|*' '*|*'\t'*|*'\n'*|*'{'*|*'}'*|*,*|*'*'*) return 1;; esac
  printf '%s' "$value" | grep -Eq '^[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?(\.[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$'
}
bare_address() { bare_dns "$1" || printf '%s' "$1" | grep -Eq '^([0-9]{1,3}\.){3}[0-9]{1,3}$'; }

case "${CLAWRIUM_TLS_MODE:-managed}" in
  managed|supplied) bare_dns "${CLAWRIUM_DOMAIN:-}" || fail 'CLAWRIUM_DOMAIN must be one bare DNS name (no scheme, port, path, whitespace, wildcard, or punctuation)' ;;
  internal) bare_address "${CLAWRIUM_ADDRESS:-}" || fail 'CLAWRIUM_ADDRESS must be one bare internal DNS name or IPv4 address' ;;
  *) fail 'unknown TLS mode' ;;
esac
exec caddy run --config /etc/caddy/Caddyfile --adapter caddyfile
