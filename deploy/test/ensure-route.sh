#!/usr/bin/env bash
# Run after a successful release, never during recovery. Refuse any unknown config.
set -euo pipefail
cd /opt/memoly-test
exec 9>/opt/memoly/.selectel-deploy.lock
flock -n 9
gateway=memoly-webapp-1
file=/opt/memoly/gateway/Caddyfile
helper=/opt/memoly/app/deploy/selectel/in-place-file.sh
test -f "$file" && test ! -L "$file" || exit 1
test "$(docker network inspect memoly-test_ingress -f '{{.Internal}}')" = true
for name in "$gateway" memoly-test-preview-1; do
  docker network inspect memoly-test_ingress -f '{{range .Containers}}{{println .Name}}{{end}}' | grep -Fxq "$name"
done
test "$(docker inspect memoly-test-preview-1 -f '{{len .NetworkSettings.Networks}}')" = 2
docker inspect memoly-test-preview-1 -f '{{range $k,$v := .NetworkSettings.Networks}}{{println $k}}{{end}}' | grep -Fxq memoly-test_private
check_prod() {
  for path in / /health/live /health/ready; do
    curl -fsS --max-time 10 --resolve app.memoly.ru:443:127.0.0.1 "https://app.memoly.ru$path" -o /dev/null
  done
}
check_test() {
  test "$(curl -sS --max-time 10 --resolve test.memoly.ru:443:127.0.0.1 https://test.memoly.ru/api/v1/auth/preview -o /dev/null -w '%{http_code}')" = 401
}
check_prod
# Root-owned snapshots from first approved installation, never copy over new routes.
cmp -s candidate.caddy <(cat before.caddy; printf '\ntest.memoly.ru {\n\treverse_proxy memoly-test-preview-1:80\n}\n')
if cmp -s "$file" candidate.caddy; then check_test; exit; fi
cmp "$file" before.caddy
docker exec -i "$gateway" caddy validate --config - --adapter caddyfile < candidate.caddy
reload() { docker exec "$gateway" caddy reload --config /etc/caddy/Caddyfile --adapter caddyfile </dev/null; }
rollback() {
  trap - ERR
  bash "$helper" restore before.caddy "$file"
  reload
  check_prod
  exit 1
}
trap rollback ERR
bash "$helper" activate candidate.caddy "$file"
reload
check_prod
check_test
trap - ERR
