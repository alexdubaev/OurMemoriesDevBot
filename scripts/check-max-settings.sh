#!/usr/bin/env bash
# Run from the repository root on the clean, committed release candidate.
set -euo pipefail
base=${1:?Supply the live backend commit}
[[ "$base" =~ ^[0-9a-f]{40}$ ]]
git merge-base --is-ancestor "$base" HEAD
test -z "$(git status --porcelain)"
paths=$(git diff --no-renames --name-status "$base" HEAD)
[[ "$paths" == $'M\tbackend/src/bot-settings.ts' ]] || { echo 'Outside MAX settings scope' >&2; exit 1; }
source deploy/selectel/redeploy.sh
APP_ROOT=$PWD
wishlist_settings_compatible HEAD || { echo 'Unmeasured product or invalid settings' >&2; exit 1; }
git diff --check "$base" HEAD
(cd backend && bun test src/modules/max/webhook.test.ts)
test -z "$(git status --porcelain)"
printf 'MAX settings verified: %s -> %s\n' "$base" "$(git rev-parse HEAD)"
