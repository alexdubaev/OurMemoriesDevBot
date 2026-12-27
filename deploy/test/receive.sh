#!/usr/bin/env bash
set -euo pipefail
cd /opt/memoly-test/releases
[[ $1 =~ ^[0-9a-f]{40}$ ]]
exec 8>../.publish.lock
flock -n 8
dest=$(mktemp -d "$1.XXXXXX")
trap 'if [[ -d "$dest" && "$(readlink current || true)" != "$dest" ]]; then rm -rf -- "$dest"; fi' EXIT
python3 - "$dest" 3<&0 <<'PY'
import os, pathlib, tarfile, shutil, sys, tempfile, resource
resource.setrlimit(resource.RLIMIT_AS,(192*1024**2,192*1024**2))
root = pathlib.Path(sys.argv[1])
budget = 128 * 1024 * 1024
stream = tempfile.TemporaryFile(dir=root)
with os.fdopen(3,'rb') as src:
    while chunk := src.read(65536):
        if stream.tell()+len(chunk) > 136*1024**2:
            raise SystemExit('Oversized archive')
        stream.write(chunk)
stream.seek(0)
with tarfile.open(fileobj=stream,mode='r|') as archive:
    for count, item in enumerate(archive):
        p = pathlib.PurePosixPath(item.name)
        budget -= item.size
        if (count >= 5000 or budget < 0 or item.size < 0 or p.is_absolute()
                or '..' in p.parts or not (item.isdir() or item.isreg())):
            raise SystemExit('Invalid preview archive')
        target = root / p
        if item.isdir():
            target.mkdir(parents=True,exist_ok=True)
        else:
            target.parent.mkdir(parents=True,exist_ok=True)
            with target.open('xb') as f:
                shutil.copyfileobj(archive.extractfile(item),f)
PY
test -z "$(find "$dest" ! -type f ! -type d -print -quit)"
test -s "$dest/index.html"
test "$(cat "$dest/preview-version.txt")" = "$1"
chmod -R a+rX "$dest"
if [ -L current ]; then ln -sfn "$(readlink current)" previous; fi
ln -s "$dest" ".next-$$"
mv -Tf ".next-$$" current
echo "TEST $1"
