#!/bin/sh
set -eu
key=/etc/outer/secret-store-wrap-key
if [ ! -e "$key" ]; then
  (
    umask 077
    secret=$(od -An -vtx1 -N32 /dev/urandom | tr -d ' \n')
    [ -n "$secret" ]
    tmp="$key.partial.$$"
    printf '%s\n' "$secret" >"$tmp"
    ln "$tmp" "$key" 2>/dev/null || :
    rm -f "$tmp"
  )
fi
chown 0:outer "$key"
chmod 0440 "$key"
