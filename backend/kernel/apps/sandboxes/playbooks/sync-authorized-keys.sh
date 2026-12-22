# Executed as the sandbox user over its authenticated SSH connection.
set -eu
umask 077
desired=$1
shift
dir=$HOME/.ssh
file=$dir/authorized_keys
test ! -L "$dir"
mkdir -p "$dir"
test "$(stat -c %a "$dir")" = 700 || chmod 700 "$dir"
test ! -L "$file"
if test -e "$file"; then
    test -f "$file"
    test "$(stat -c %a "$file")" = 600 || chmod 600 "$file"
    if grep -qxF -- "$desired" "$file"; then
        obsolete=false
        for key do
            if grep -qxF -- "$key" "$file"; then obsolete=true; break; fi
        done
        if test "$obsolete" = false; then exit 0; fi
    fi
    input=$file
else
    input=/dev/null
fi

tmp=$(mktemp "$dir/.authorized_keys.XXXXXX")
trap 'rm -f "$tmp"' EXIT
awk -v desired="$desired" '
    BEGIN { for (i = 1; i < ARGC; i++) { obsolete[ARGV[i]] = 1; delete ARGV[i] } }
    $0 == desired { if (!found++) print; next }
    !($0 in obsolete) { print }
    END { if (!found) print desired }
' "$@" <"$input" >"$tmp"
mv -f "$tmp" "$file"
