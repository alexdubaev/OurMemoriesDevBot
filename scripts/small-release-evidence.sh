#!/usr/bin/env bash
# Read-only evidence for a small release. Never authorizes deployment.
set -euo pipefail
live=${1:?Supply the live backend SHA}
web=${2:?Supply the live webapp SHA}
cd "$(git rev-parse --show-toplevel)"
test -z "$(git status --porcelain)" || { echo 'Commit the candidate first' >&2; exit 1; }
for base in "$live" "$web"; do
  [[ $base =~ ^[0-9a-f]{40}$ ]] && git merge-base --is-ancestor "$base" HEAD || exit 1
done
printf 'Candidate %s tree %s\n' "$(git rev-parse HEAD)" "$(git rev-parse 'HEAD^{tree}')"
printf 'Live backend %s webapp %s\n' "$live" "$web"
git diff --check "$live" HEAD
git diff --no-renames --name-status "$live" HEAD
if [[ $web != "$live" ]]; then
  git diff --check "$web" HEAD
  git diff --no-renames --name-status "$web" HEAD
fi
# Use the existing fingerprint function from the trusted, deployed revision.
APP_ROOT=$PWD
definition=$(git show "$live:deploy/selectel/redeploy.sh" | sed -n '/^rollback_compatibility_fingerprint() {$/,/^}$/p')
[[ -n $definition ]] || exit 1
source <(printf '%s\n' "$definition")
for rev in "$live" HEAD; do
  digest=$(rollback_compatibility_fingerprint "$rev")
  [[ $digest =~ ^[0-9a-f]{64}$ ]] || exit 1
  printf '%s executable %s\n' "$rev" "$digest"
done
echo 'Evidence only. Review cumulative risk, affected tests and recovery compatibility before release.'
