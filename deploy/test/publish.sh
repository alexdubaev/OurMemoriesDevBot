#!/usr/bin/env bash
# The trusted controller, credentials and evidence are outside this checkout.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
exec node "$HOME/.memoly-test-release/current/deploy/test/release.mjs" "$@"
