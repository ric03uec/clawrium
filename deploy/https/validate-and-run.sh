#!/bin/sh
set -eu

fail() { echo "clawrium HTTPS configuration error: $1" >&2; exit 64; }
bare_dns() {
  value=$1
	# This character gate deliberately precedes grep: grep is line-oriented,
	# so it must never be the only check for embedded newlines or tabs.
  case "$value" in ''|*[!A-Za-z0-9.-]*) return 1;; esac
	# Numeric dotted input is an address, never a public DNS name.
	case "$value" in [0-9]*.[0-9]*.[0-9]*.[0-9]*) return 1;; esac
  printf '%s' "$value" | grep -Eq '^[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?(\.[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$'
}
managed_dns() {
  bare_dns "$1" || return 1
  # These are deliberately local names in Caddy and would otherwise select
  # Caddy's internal issuer. Managed mode means public ACME, never a fallback
  # private CA.
  lower=$(printf '%s' "$1" | tr '[:upper:]' '[:lower:]')
  case "$lower" in *.localhost|*.local|*.internal|*.home.arpa) return 1;; esac
}
bare_ipv4() {
  value=$1
  case "$value" in *[!0-9.]*|*..*|.*|*.) return 1;; esac
  oldifs=$IFS; IFS=.; set -- $value; IFS=$oldifs
  test $# = 4 || return 1
  for octet; do test "$octet" -ge 0 2>/dev/null && test "$octet" -le 255 2>/dev/null || return 1; done
}
bare_address() {
  test "$1" = localhost && return 0
  case "$1" in
    [0-9]*.[0-9]*.[0-9]*.[0-9]*) bare_ipv4 "$1";;
    *)
      bare_dns "$1" && return 0
      # A single-label internal name is safe in Caddy syntax, but is never
      # valid for managed public ACME mode.
      case "$1" in ''|*[!A-Za-z0-9-]*|-*|*-) return 1;; esac
      test "${#1}" -le 63
      ;;
  esac
}
acme_email() {
  value=$1
  # Caddyfile substitution is syntax, not data serialization. Keep this
  # intentionally conservative so an ACME contact cannot add directives,
  # listeners, or a second site block.
  case "$value" in ''|*[!A-Za-z0-9._+@-]*|*'{'*|*'}'*|*'"'*|*"'"*) return 1;; esac
  printf '%s' "$value" | grep -Eq '^[A-Za-z0-9][A-Za-z0-9._+-]*@[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?(\.[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$'
}

case "${CLAWRIUM_TLS_MODE:-managed}" in
  managed) managed_dns "${CLAWRIUM_DOMAIN:-}" || fail 'CLAWRIUM_DOMAIN must be one public bare DNS name (local Caddy names are internal mode only)'; acme_email "${CLAWRIUM_ACME_EMAIL:-}" || fail 'CLAWRIUM_ACME_EMAIL must be one conservative addr-spec token (no whitespace, quotes, or Caddy syntax)' ;;
  supplied) bare_dns "${CLAWRIUM_DOMAIN:-}" || fail 'CLAWRIUM_DOMAIN must be one bare DNS name (no scheme, port, path, whitespace, wildcard, or punctuation)' ;;
  internal) bare_address "${CLAWRIUM_ADDRESS:-}" || fail 'CLAWRIUM_ADDRESS must be one bare internal DNS name or IPv4 address' ;;
  *) fail 'unknown TLS mode' ;;
esac
exec caddy run --config /etc/caddy/Caddyfile --adapter caddyfile
