import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import test from 'node:test'
import { linuxPath, runLinuxRoot } from './bash-runtime.mjs'

const controller = linuxPath(resolve(import.meta.dirname, '../deploy/selectel/redeploy.sh'))
const run = (script, fault = '') => runLinuxRoot(`set -euo pipefail\n. '${controller}'\nFAULT=${fault}\n${script}`, { timeout: 15_000 })

test('wishlist SQL gate accepts exactly one measured, running schema-68 writer per service', { timeout: 60_000 }, () => {
  const script = `
tag=853204333bbdb0ef2f6728ca4d1f8ccb55b43207
id=sha256:a61c06f772a3c506f45ac79d1a9fffe9d6ca9aee99d5a4ec7ef42e544fed82eb
docker() {
  case "$1" in
    ps)
      case "$*" in
        *service=backend*) echo aaaaaaaaaaaa ;;
        *service=worker*) [ "$FAULT" != missing ] && echo bbbbbbbbbbbb; [ "$FAULT" != duplicate ] || echo bbbbbbbbbbbc ;;
        *service=scheduler*) [ "$FAULT" != enumerate ] || return 1; echo cccccccccccc ;;
        *) return 1 ;;
      esac ;;
    inspect)
      if [[ "$*" == *cccccccccccc* ]]; then
        [ "$FAULT" != drift ] || id=changed
        [ "$FAULT" != tag ] || tag=changed
      fi
      echo "memoly-backend:$tag $id true" ;;
    image) [ "$FAULT" != label ] && echo "$tag" || echo wrong ;;
    *) return 1 ;;
  esac
}
verify_event_release_writers
`
  for (const fault of ['', 'missing', 'duplicate', 'enumerate', 'drift', 'tag', 'label']) {
    const result = run(script, fault)
    assert.equal(result.status, fault ? 1 : 0, fault + ': ' + result.stderr)
  }
})

test('a readable dump index alone cannot authorize SQL if the data stream is damaged', { timeout: 60_000 }, () => {
  const script = `
SERVER_ROOT=$(mktemp -d)
trap 'rm -f -- "$SERVER_ROOT"/backups/postgres-*.dump*; rmdir "$SERVER_ROOT/backups" "$SERVER_ROOT"' EXIT
MEMOLY_PRODUCT_SHA=853204333bbdb0ef2f6728ca4d1f8ccb55b43207
compose() {
  case "$*" in
    *pg_dump*) printf 'PGDMParchive' ;;
    *'pg_restore --list'*) echo toc ;;
    *'pg_restore --exit-on-error --file=/dev/null'*) [ "$FAULT" != truncated ] && [ "$(cat)" = PGDMParchive ] ;;
    *) return 1 ;;
  esac
}
python3() { echo evidence >&3; }
exec 3>&1
backup_database migration
[ "$(stat -c %a "$SERVER_ROOT/backups")" = 700 ]
[ "$(stat -c %a "$SERVER_ROOT"/backups/postgres-*.dump)" = 600 ]
echo READY
`
  const success = run(script)
  assert.equal(success.status, 0, success.stderr)
  assert.match(success.stdout, /evidence[\s\S]*READY/)
  const bad = run(script, 'truncated')
  assert.equal(bad.status, 1)
  assert.doesNotMatch(bad.stdout, /evidence|READY/)
})

test('locked event release checks backup and old writers before SQL, then the final ledger before status', { timeout: 60_000 }, () => {
  const script = `
SERVER_ROOT=$(mktemp -d)
trap 'rm -f -- "$SERVER_ROOT/.selectel-deploy.lock" "$SERVER_ROOT"/backups/selectel-db-deploy.*.log; rmdir "$SERVER_ROOT/backups" "$SERVER_ROOT"' EXIT
mkdir -p "$SERVER_ROOT/backups"
MEMOLY_PRODUCT_SHA=fixture
SELECTEL_CI_RELEASE=true
SELECTEL_DEPLOY_LOCK_FD=9
if [ "$FAULT" != unlocked ]; then exec 9>"$SERVER_ROOT/.selectel-deploy.lock"; flock -n 9; fi
preflight() { :; }
validate_database_target() { :; }
backup_database() { [ "$1" = migration ] || exit 7; echo backup; [ "$FAULT" != backup ] || die 'damaged backup'; }
rollback_source_compatibility_profile() { echo s3-album-month-photos; }
git() { [[ "$*" == *album_month_photos* ]]; }
rollback_migration_catalog_checksums() { printf 'prefix\\n20261228180000_max_introduction:lf:crlf\\n'; }
verify_event_release_writers() { echo writers; [ "$FAULT" != writers ]; }
exec 3>&1
compose() {
  case "$*" in
    *deploy-selectel-database.ts*) echo sql >&3; [ "$FAULT" != sql ] ;;
    *) echo "$MEMOLY_S3_MONTH_PHASE" >&3; [ "$FAULT" != "$MEMOLY_S3_MONTH_PHASE" ] ;;
  esac
}
migration_status() { echo status >&3; }
migrate
`
  const order = ['backup', 'writers', 'pre-sql', 'sql', 'complete', 'status']
  for (const fault of ['', 'unlocked', 'backup', 'writers', 'pre-sql', 'sql', 'complete']) {
    const result = run(script, fault)
    assert.equal(result.status, fault ? 1 : 0, fault + ': ' + result.stderr)
    const last = fault ? order.indexOf(fault === 'unlocked' ? 'backup' : fault) : order.length - 1
    assert.deepEqual(result.stdout.trim().split('\n').filter(line => order.includes(line)), order.slice(0, last + 1), fault)
  }
})
