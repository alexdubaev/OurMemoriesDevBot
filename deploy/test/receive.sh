#!/usr/bin/env bash
set -euo pipefail
cd /opt/memoly-test/releases
[[ $1 =~ ^[0-9a-f]{40}$ ]]
exec 8>../.publish.lock
flock -n 8
dest=$(mktemp -d "$1.XXXXXX")
tar --no-same-owner --no-same-permissions -xf - -C "$dest"
test -z "$(find "$dest" ! -type f ! -type d -print -quit)"
test -s "$dest/index.html"
test "$(cat "$dest/preview-version.txt")" = "$1"
chmod -R a+rX "$dest"
if [ -L current ]; then ln -sfn "$(readlink current)" previous; fi
ln -s "$dest" ".next-$$"
mv -Tf ".next-$$" current
echo "TEST $1"
