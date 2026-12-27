#!/usr/bin/env bash
# Run in a clean TEST checkout with frozen dependencies installed.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
test -z "$(git status --porcelain)" || { echo "Commit the preview first"; exit 1; }
sha=$(git rev-parse HEAD)
out=$(mktemp -d)
trap 'rm -rf -- "$out"' EXIT
cd webapp
if compgen -G '.env*' | grep -Ev '^\.env\.example$'; then echo 'Use a clean checkout without local env files'; exit 1; fi
env -i HOME="$HOME" PATH="$PATH" VITE_API_URL='' VITE_MEMOLY_UI_VERSION=v2 VITE_MAX_BOT_USERNAME=OurMemoriesMaxBot bunx --no-install vite build --outDir "$out" >/dev/null
test -s "$out/index.html"
test -z "$(git status --porcelain)"
echo "$sha" > "$out/preview-version.txt"
tar -C "$out" -cf - . | ssh -o BatchMode=yes -o StrictHostKeyChecking=yes root@app.memoly.ru "bash /opt/memoly-test/receive.sh $sha"
