#!/bin/sh
set -eu
key=/etc/outer/secret-store-wrap-key
if [ ! -e "$key" ]; then
  (
    umask 077
    secret=$(od -An -vtx1 -N32 /dev/urandom | tr -d ' \n')
    [ -n "$secret" ]
    printf '%s\n' "$secret" >"$key.partial"
    mv "$key.partial" "$key"
  )
fi
chown outer:outer "$key"
