#!/usr/bin/env bash
set -euo pipefail
cd /opt/memoly-test
[[ $# == 1 && "$1" == publish ]] || { echo "Use the signed TEST publisher" >&2; exit 64; }
exec /usr/bin/python3 -I /opt/memoly-test/receiver.py
