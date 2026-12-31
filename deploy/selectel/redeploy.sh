#!/usr/bin/env bash
set -Eeuo pipefail

# This script owns only the internal Compose project. The host-port gateway is
# an existing manually managed Caddy container and must remain outside Compose.

SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "${BASH_SOURCE[0]:-$0}")" && pwd)
SERVER_ROOT=${SERVER_ROOT:-/opt/memoly}
APP_ROOT=${APP_ROOT:-$SERVER_ROOT/app}
B2_RUNTIME_SHA=79d85d6456fd46c56d15ff2b6fccba9cedfd4c6c
MM0_RUNTIME_SHA=0074d04c8e7f88b2327b56cea10ca38647d36190
MM0_FORWARD_MARKER=${MM0_FORWARD_MARKER:-$SERVER_ROOT/.selectel-mm0-forward-only}
MM0_SPIKE_CONTAINER=memoly-spike-max-video-backend-1
MAX_VIDEO_RECOVERY_BACKEND_SHA=d2999cca6e4e5980cc2277de7453440353f5b392
MAX_VIDEO_RECOVERY_WEBAPP_SHA=d2999cca6e4e5980cc2277de7453440353f5b392
MAX_VIDEO_RECOVERY_BACKEND_IMAGE_ID=sha256:cb1f1e3aca79452701d7410e5bccef7e93a1eda08de5c36cfab19202f0632309
MAX_VIDEO_RECOVERY_WEBAPP_IMAGE_ID=sha256:6d77034ed1be4f8fea0d86ee7f0fb8fdfebb5706c5c4358d8b608d7e32f1e62d
MAX_VIDEO_RECOVERY_RUNTIME_FINGERPRINT=b3afd175383307713f5a86470db755b621c9eec0ff93fcfff4e97e1150d41dc9
S3_RECOVERY_SHA=26cfab9ce35fd1a42279fc0d9dd3637c340eec6a
S3_RECOVERY_BACKEND_IMAGE_ID=sha256:0c20d3089050a00214bb51dac3ac6961622ef5d90f38a8212143851769b6662d
S3_RECOVERY_WEBAPP_IMAGE_ID=sha256:a53f4c8b54e723d518ff70ec7051045e99708804f541c78d163984f9a43b673e
S3_RECOVERY_RUNTIME_FINGERPRINT=d16c128505122bae2ca7536f7557dc72f45aafee15907e2419f231259272c2d2
# Measured source, images and installer for the accepted S3 month-photo release.
MONTH_PHOTO_RECOVERY_SHA=95496ef26b677529ee9b1ac10fc12f6075dd912b
MONTH_PHOTO_RECOVERY_BACKEND_IMAGE_ID=sha256:1d9779f3549db0a890df68f9ffa83c39cda70c5453339bad4964fc2da60adfe0
MONTH_PHOTO_RECOVERY_WEBAPP_IMAGE_ID=sha256:518b45471faee399850827f1223058902ce15d35f183fd355f06b4d3c34049f7
MONTH_PHOTO_RECOVERY_RUNTIME_FINGERPRINT=c813c065f3c08c2ad4bbbba3f6e00e7bda210ecbe607f8c977f7e0c58e7126c4
MONTH_PHOTO_EXECUTABLE_FINGERPRINT=24e9a6d2112a4c115904513010977c41ec6d2898e8e4f5eda48e7a2c7287ab3f
MONTH_PHOTO_RELEASE_INSTALLER_BLOB=9e8e7f0cb47d8784447951f2eb28129093e15247
PHOTO_BOOK_RECOVERY_SHA=a83bdbe198de423f54ac517470dcc365a9d5d237
PHOTO_BOOK_RECOVERY_BACKEND_IMAGE_ID=sha256:090ba13f1db4a16a0751e20286e18ca0cdadabbd7d71e5aea33938982f922cd8
PHOTO_BOOK_RECOVERY_WEBAPP_IMAGE_ID=sha256:4ee97cc97f345abe07e03af74b73352781eb8937184db22b3c5bd221ad1c3c02
PHOTO_BOOK_RECOVERY_RUNTIME_FINGERPRINT=4c6f590f2d88928f77b29b12c0ef20f54b7acc18a24c75ac185b06f18990ebfb
PHOTO_BOOK_EXECUTABLE_FINGERPRINT=10b063c2114667d677a4b1f2f74cb959681361189689ce265d2d82c51673674f
PHOTO_BOOK_RELEASE_INSTALLER_BLOB=53698f0013e8234b7a1835b978f9ae41adc916cc
MAX_VIDEO_COMPATIBILITY_FINGERPRINT=ff5758a7a3adb23b028a96e56c6deda68e83bd2f7cad6b2e54c0bd8b5cfa5ca4
MAX_INVITE_ENTRY_COMPATIBILITY_FINGERPRINT=cda103e46f3e415d92ddcf1b7dcbe44269ccac991bc6d52534a05e8e242d1179
MAX_VIDEO_PIN_INSTALLER_BLOB=d34a87ec84df49987dc01339481750320f10f203
MAX_VIDEO_PIN_INSTALLER_BLOB_CURRENT=cab916ae9d2e9144f1918ffe07987c35900cb502
FORWARD_MARKER=${FORWARD_MARKER:-$SERVER_ROOT/.selectel-b2-forward-only}
COMPOSE_FILE=${COMPOSE_FILE:-"$SERVER_ROOT/compose.yml"}
ROLLBACK_ENV=${ROLLBACK_ENV:-"$SERVER_ROOT/rollback.env"}
COMPOSE_PROJECT=${COMPOSE_PROJECT:-memoly}
GATEWAY_CONTAINER=${GATEWAY_CONTAINER:-memoly-webapp-1}
EDGE_NETWORK=${MEMOLY_EDGE_NETWORK:-memoly_default}
PUBLIC_URL=${PUBLIC_URL:-https://app.memoly.ru}
SERVER_EDGE_CADDYFILE=${SERVER_EDGE_CADDYFILE:-"$SERVER_ROOT/gateway/Caddyfile"}
SERVER_STATIC_CADDYFILE=${SERVER_STATIC_CADDYFILE:-"$SERVER_ROOT/Caddyfile.static"}
CONFIG_BACKUP_MARKER=${CONFIG_BACKUP_MARKER:-"$SERVER_ROOT/.selectel-config-backup"}
GATEWAY_CADDYFILE=${GATEWAY_CADDYFILE:-/etc/caddy/Caddyfile}
GATEWAY_CADDY_CONFIG=${GATEWAY_CADDY_CONFIG:-/tmp/memoly-edge-candidate.Caddyfile}
CONTROL_PIN_SAMPLER_BLOB=fbbc06bc8b62d86f0fe7685ee6651adf7da48898
CONTROL_PIN_SERVICE_BLOB=7b4b900ce078e47e1fedd59d9e6928ec8efc31a6
CONTROL_PIN_TIMER_BLOB=5399165d2e405d443bffdc5c76c519a189707f90
CONTROL_PIN_COMPOSE_BLOB=977ed58350e849f52e530dde5976acb7b0ac6051
CONTROL_PIN_CADDY_BLOB=b97f014fa6882141f8d8d6038afb50f9757d9d83
CONTROL_PIN_INSTALLER_BLOB=f11f9b7f0b8ec0b381ab0508b15a4e58cd539cad
MEMOLY_PUBLIC_HOST=${MEMOLY_PUBLIC_HOST:-}
MEMOLY_PRODUCT_SHA=${MEMOLY_PRODUCT_SHA:-}
MEMOLY_BACKEND_IMAGE_TAG=${MEMOLY_BACKEND_IMAGE_TAG:-$MEMOLY_PRODUCT_SHA}
MEMOLY_WEBAPP_IMAGE_TAG=${MEMOLY_WEBAPP_IMAGE_TAG:-$MEMOLY_PRODUCT_SHA}
export MEMOLY_PRODUCT_SHA
export MEMOLY_BACKEND_IMAGE_TAG MEMOLY_WEBAPP_IMAGE_TAG
BACKUP_DIR=
EDGE_CANDIDATE=
GATEWAY_BACKUP_FILE=

die() {
	printf 'ERROR: %s\n' "$*" >&2
	exit 1
}

require_command() {
	command -v "$1" >/dev/null 2>&1 || die "required command is missing: $1"
}

acquire_deploy_lock() {
	if [[ "${SELECTEL_DEPLOY_LOCK_FD:-}" =~ ^[0-9]+$ ]]; then
		local inherited_fd_target expected_lock
		expected_lock=$(readlink -f -- "$SERVER_ROOT/.selectel-deploy.lock") || die "deployment lock path is unavailable"
		inherited_fd_target=$(readlink "/proc/self/fd/$SELECTEL_DEPLOY_LOCK_FD" 2>/dev/null || true)
		[ "$inherited_fd_target" = "$expected_lock" ] || die "inherited deployment lock does not reference the expected lock file"
		{ true >&"$SELECTEL_DEPLOY_LOCK_FD"; } 2>/dev/null || die "inherited deployment lock is not open"
		flock -n "$SELECTEL_DEPLOY_LOCK_FD" || die "inherited deployment lock is not held"
		return 0
	fi
	local lock_file="$SERVER_ROOT/.selectel-deploy.lock"
	exec 9>"$lock_file" || die "cannot open deployment lock: $lock_file"
	flock -n 9 || die "another Selectel deployment is already running"
}

compose() {
	docker compose -f "$COMPOSE_FILE" -p "$COMPOSE_PROJECT" "$@"
}

load_secret() {
	local variable=$1 path=$2 value
	[ -r "$path" ] || die "required secret file is missing: $path"
	value=$(<"$path")
	[ -n "$value" ] || die "required secret file is empty: $path"
	export "$variable=$value"
}

load_runtime_secrets() {
	load_secret MAX_BOT_TOKEN "$SERVER_ROOT/secrets/max_bot_token"
	load_secret MAX_WEBHOOK_SECRET "$SERVER_ROOT/secrets/max_webhook_secret"
	load_secret MAX_INBOX_ENCRYPTION_KEY "$SERVER_ROOT/secrets/max_inbox_encryption_key"
}

cleanup_candidate() {
	if [ -n "$EDGE_CANDIDATE" ]; then
		rm -f -- "$EDGE_CANDIDATE"
		EDGE_CANDIDATE=
	fi
}

backup_server_state() {
	local container_ids
	[ -n "$BACKUP_DIR" ] && return 0
	BACKUP_DIR="$SERVER_ROOT/backups/compose.pre-selectel-$(date -u +%Y%m%dT%H%M%SZ)"
	mkdir -p "$BACKUP_DIR"
	for path in "$COMPOSE_FILE" "$SERVER_EDGE_CADDYFILE" "$SERVER_STATIC_CADDYFILE"; do
		[ -f "$path" ] && cp -p "$path" "$BACKUP_DIR/$(basename "$path")"
	done
	for path in compose.yml Caddyfile Caddyfile.static; do
		[ -f "$BACKUP_DIR/$path" ] || die "deployment backup is missing: $path"
	done
	local marker_tmp="$CONFIG_BACKUP_MARKER.tmp.$$"
	install -m 0600 /dev/null "$marker_tmp"
	printf '%s\n' "$BACKUP_DIR" > "$marker_tmp"
	mv -f -- "$marker_tmp" "$CONFIG_BACKUP_MARKER"
	[ -f "$SERVER_EDGE_CADDYFILE" ] && GATEWAY_BACKUP_FILE="$BACKUP_DIR/$(basename "$SERVER_EDGE_CADDYFILE")"
	docker ps -a --format '{{.ID}} {{.Names}} {{.Image}} {{.Status}} {{.Ports}}' > "$BACKUP_DIR/container-inventory.txt"
	container_ids=$(docker ps -aq)
	if [ -n "$container_ids" ]; then
		docker inspect --format '{{.Name}} image={{.Config.Image}} restart={{json .HostConfig.RestartPolicy}} networks={{json .NetworkSettings.Networks}} mounts={{range .Mounts}}{{.Source}}:{{.Destination}};{{end}}' $container_ids > "$BACKUP_DIR/container-runtime-inventory.txt"
	else
		: > "$BACKUP_DIR/container-runtime-inventory.txt"
	fi
	printf 'Saved non-secret deployment backup in %s\n' "$BACKUP_DIR"
}

validate_rollback_file() {
	[ -f "$ROLLBACK_ENV" ] || die "rollback env is missing: $ROLLBACK_ENV"
	[ ! -L "$ROLLBACK_ENV" ] || die "rollback env must be a regular file: $ROLLBACK_ENV"
	[ "$(stat -c '%u' "$ROLLBACK_ENV")" = 0 ] || die 'rollback env must be owned by root'
	[ "$(stat -c '%a' "$ROLLBACK_ENV")" = 600 ] || die 'rollback env must have mode 0600'
}

configuration_backup_dir() {
	local backup_dir marker_mode
	[ -f "$CONFIG_BACKUP_MARKER" ] || die "configuration backup marker is missing: $CONFIG_BACKUP_MARKER"
	[ ! -L "$CONFIG_BACKUP_MARKER" ] || die 'configuration backup marker must be a regular file'
	[ "$(stat -c '%u' "$CONFIG_BACKUP_MARKER")" = 0 ] || die 'configuration backup marker must be owned by root'
	marker_mode=$(stat -c '%a' "$CONFIG_BACKUP_MARKER")
	[ "$marker_mode" = 600 ] || die 'configuration backup marker must have mode 0600'
	backup_dir=$(<"$CONFIG_BACKUP_MARKER")
	case "$backup_dir" in
		"$SERVER_ROOT/backups/compose.pre-selectel-"*) ;;
		*) die 'configuration backup marker points outside the Selectel backup directory' ;;
	esac
	[ -f "$backup_dir/compose.yml" ] || die 'configuration backup is missing: compose.yml'
	[ -f "$backup_dir/Caddyfile" ] || die 'configuration backup is missing: Caddyfile'
	[ -f "$backup_dir/Caddyfile.static" ] || die 'configuration backup is missing: Caddyfile.static'
	printf '%s\n' "$backup_dir"
}

restore_configuration_backup() {
	local backup_dir
	backup_dir=$(configuration_backup_dir) || die 'configuration backup is unavailable'
	cp -p -- "$backup_dir/compose.yml" "$COMPOSE_FILE"
	cp -p -- "$backup_dir/Caddyfile" "$SERVER_EDGE_CADDYFILE"
	cp -p -- "$backup_dir/Caddyfile.static" "$SERVER_STATIC_CADDYFILE"
	printf 'Restored release-owned Compose and Caddy configuration from %s.\n' "$(basename "$backup_dir")"
}

backup_gateway_caddyfile() {
	[ -f "$SERVER_EDGE_CADDYFILE" ] || die "active gateway Caddyfile is missing: $SERVER_EDGE_CADDYFILE"
	[ ! -L "$SERVER_EDGE_CADDYFILE" ] || die "active gateway Caddyfile must be a regular file: $SERVER_EDGE_CADDYFILE"
	[ -n "$BACKUP_DIR" ] || backup_server_state
	GATEWAY_BACKUP_FILE="$BACKUP_DIR/$(basename "$SERVER_EDGE_CADDYFILE")"
	cp -p -- "$SERVER_EDGE_CADDYFILE" "$GATEWAY_BACKUP_FILE"
	[ -f "$GATEWAY_BACKUP_FILE" ] || die "gateway Caddyfile backup is missing"
}

render_edge_candidate() {
	local edge_pattern='\${MEMOLY_PUBLIC_HOST:?set MEMOLY_PUBLIC_HOST}'
	[ -n "$MEMOLY_PUBLIC_HOST" ] || die "MEMOLY_PUBLIC_HOST is not set"
	case "$MEMOLY_PUBLIC_HOST" in
		*[!A-Za-z0-9.-]*) die "MEMOLY_PUBLIC_HOST must be a hostname" ;;
	esac
	cleanup_candidate
	EDGE_CANDIDATE=$(mktemp)
	sed "s|$edge_pattern|$MEMOLY_PUBLIC_HOST|g" "$SCRIPT_DIR/Caddyfile.edge.template" > "$EDGE_CANDIDATE"
	if [ "${ROLLBACK_AUTH_GATE:-false}" = true ]; then
		local gated
		gated=$(mktemp)
		awk '
			/^[[:space:]]*handle \/api\/\* \{/ {
				print "\t# rollback_auth_maintenance: old runtime must not reintroduce F12."
				print "\thandle /api/v1/auth/* {"
				print "\t\t@rollback_safe_auth path /api/v1/auth/me /api/v1/auth/logout"
				print "\t\thandle @rollback_safe_auth {"
				print "\t\t\treverse_proxy memoly-backend-1:3000"
				print "\t\t}"
				print "\t\thandle {"
				print "\t\t\trespond \"Authentication temporarily unavailable during safe recovery\" 503"
				print "\t\t}"
				print "\t}"
				inserted=1
			}
			{ print }
			END { if (!inserted) exit 1 }
		' "$EDGE_CANDIDATE" > "$gated" || { rm -f -- "$gated"; die 'cannot render rollback authentication gate'; }
		mv -- "$gated" "$EDGE_CANDIDATE"
	fi
}

validate_candidate_caddy() {
	[ -n "$EDGE_CANDIDATE" ] || die "edge candidate has not been rendered"
	docker cp "$EDGE_CANDIDATE" "$GATEWAY_CONTAINER:$GATEWAY_CADDY_CONFIG"
	docker exec "$GATEWAY_CONTAINER" caddy validate --config "$GATEWAY_CADDY_CONFIG" --adapter caddyfile
}

install_internal_config() {
	local compose_tmp static_tmp
	[ -f "$SCRIPT_DIR/compose.yml.template" ] || die "tracked Compose template is missing"
	[ -f "$SCRIPT_DIR/Caddyfile.static.template" ] || die "tracked static Caddy template is missing"
	compose_tmp="$COMPOSE_FILE.tmp.$$"
	static_tmp="$SERVER_STATIC_CADDYFILE.tmp.$$"
	install -m 0644 "$SCRIPT_DIR/compose.yml.template" "$compose_tmp"
	install -m 0644 "$SCRIPT_DIR/Caddyfile.static.template" "$static_tmp"
	docker compose -f "$compose_tmp" -p "$COMPOSE_PROJECT" config >/dev/null
	mv -f "$compose_tmp" "$COMPOSE_FILE"
	mv -f "$static_tmp" "$SERVER_STATIC_CADDYFILE"
	compose config >/dev/null
}

activate_gateway() {
	local active_inode_before active_inode_after candidate_sha host_sha container_sha
	[ -n "$EDGE_CANDIDATE" ] || die "edge candidate has not been rendered"
	[ -f "$SERVER_EDGE_CADDYFILE" ] || die "active gateway Caddyfile is missing: $SERVER_EDGE_CADDYFILE"
	[ ! -L "$SERVER_EDGE_CADDYFILE" ] || die "active gateway Caddyfile must be a regular file: $SERVER_EDGE_CADDYFILE"
	validate_candidate_caddy
	backup_gateway_caddyfile
	active_inode_before=$(stat -c '%i' -- "$SERVER_EDGE_CADDYFILE")
	candidate_sha=$(sha256sum "$EDGE_CANDIDATE" | awk '{print $1}')

	if ! bash "$SCRIPT_DIR/in-place-file.sh" activate "$EDGE_CANDIDATE" "$SERVER_EDGE_CADDYFILE"; then
		gateway_activation_failure "in-place Caddyfile activation failed"
		return 1
	fi
	if ! active_inode_after=$(stat -c '%i' -- "$SERVER_EDGE_CADDYFILE"); then
		gateway_activation_failure "cannot inspect active Caddyfile inode after activation"
		return 1
	fi
	if [ "$active_inode_before" != "$active_inode_after" ]; then
		gateway_activation_failure "active Caddyfile inode changed during activation"
		return 1
	fi
	if ! host_sha=$(sha256sum "$SERVER_EDGE_CADDYFILE" | awk '{print $1}'); then
		gateway_activation_failure "cannot checksum active Caddyfile after activation"
		return 1
	fi
	if [ "$host_sha" != "$candidate_sha" ]; then
		gateway_activation_failure "active Caddyfile checksum does not match candidate"
		return 1
	fi
	if ! container_sha=$(docker exec "$GATEWAY_CONTAINER" sha256sum "$GATEWAY_CADDYFILE" | awk '{print $1}'); then
		gateway_activation_failure "cannot checksum mounted Caddyfile inside gateway"
		return 1
	fi
	if [ "$container_sha" != "$host_sha" ]; then
		gateway_activation_failure "gateway-mounted Caddyfile checksum does not match host"
		return 1
	fi
	if ! docker exec "$GATEWAY_CONTAINER" caddy reload --config "$GATEWAY_CADDYFILE" --adapter caddyfile; then
		gateway_activation_failure "Caddy reload failed after activation"
		return 1
	fi
	printf 'Activated gateway Caddyfile in place (inode %s; checksum %s); reload passed.\n' "$active_inode_after" "$host_sha"
}

gateway_public_health() {
	local path
	for path in / /health/live /health/ready; do
		curl --fail --silent --show-error --max-time 5 "${PUBLIC_URL%/}${path}" >/dev/null || return 1
	done
}

gateway_container_matches_host() {
	local host_sha container_sha
	host_sha=$(sha256sum "$SERVER_EDGE_CADDYFILE" | awk '{print $1}')
	container_sha=$(docker exec "$GATEWAY_CONTAINER" sha256sum "$GATEWAY_CADDYFILE" | awk '{print $1}')
	[ "$container_sha" = "$host_sha" ]
}

gateway_activation_failure() {
	local reason=$1 rollback_ok=1
	printf 'ERROR: %s\n' "$reason" >&2
	if [ -z "$GATEWAY_BACKUP_FILE" ] || [ ! -f "$GATEWAY_BACKUP_FILE" ]; then
		printf 'ERROR: gateway rollback backup is unavailable\n' >&2
		rollback_ok=0
	elif ! bash "$SCRIPT_DIR/in-place-file.sh" restore "$GATEWAY_BACKUP_FILE" "$SERVER_EDGE_CADDYFILE"; then
		printf 'ERROR: in-place gateway Caddyfile rollback failed\n' >&2
		rollback_ok=0
	elif ! gateway_container_matches_host; then
		printf 'ERROR: gateway-mounted Caddyfile checksum does not match restored host content\n' >&2
		rollback_ok=0
	elif ! docker exec "$GATEWAY_CONTAINER" caddy validate --config "$GATEWAY_CADDYFILE" --adapter caddyfile; then
		printf 'ERROR: rolled-back gateway Caddyfile validation failed\n' >&2
		rollback_ok=0
	elif ! docker exec "$GATEWAY_CONTAINER" caddy reload --config "$GATEWAY_CADDYFILE" --adapter caddyfile; then
		printf 'ERROR: rolled-back gateway Caddyfile reload failed\n' >&2
		rollback_ok=0
	elif ! gateway_public_health; then
		printf 'ERROR: public health failed after gateway Caddyfile rollback\n' >&2
		rollback_ok=0
	fi
	if [ "$rollback_ok" -eq 1 ]; then
		printf 'ROLLED_BACK_AFTER_CADDY_ACTIVATION_FAILURE\n' >&2
	else
		printf 'CADDY_ROLLBACK_FAILED_AFTER_ACTIVATION_FAILURE\n' >&2
	fi
}

gateway_preflight() {
	local status labels networks gateway_mount
	status=$(docker inspect --format '{{.State.Status}}' "$GATEWAY_CONTAINER" 2>/dev/null) || die "configured gateway is missing: $GATEWAY_CONTAINER"
	[ "$status" = running ] || die "configured gateway is not running: $GATEWAY_CONTAINER ($status)"
	[ -f "$SERVER_EDGE_CADDYFILE" ] || die "active gateway Caddyfile is missing: $SERVER_EDGE_CADDYFILE"
	[ ! -L "$SERVER_EDGE_CADDYFILE" ] || die "active gateway Caddyfile must be a regular file: $SERVER_EDGE_CADDYFILE"

	labels=$(docker inspect --format '{{json .Config.Labels}}' "$GATEWAY_CONTAINER")
	case "$labels" in
		*com.docker.compose.project*|*com.docker.compose.service*)
			die "gateway has Compose ownership labels; refuse deployment until ownership is unambiguous"
			;;
	esac

	docker network inspect "$EDGE_NETWORK" >/dev/null 2>&1 || die "configured edge network is missing: $EDGE_NETWORK"
	networks=$(docker inspect --format '{{json .NetworkSettings.Networks}}' "$GATEWAY_CONTAINER")
	case "$networks" in
		*"\"$EDGE_NETWORK\""*) ;;
		*) die "gateway is not attached to edge network: $EDGE_NETWORK" ;;
	esac
	gateway_mount=$(docker inspect --format '{{range .Mounts}}{{if eq .Destination "/etc/caddy"}}{{.Type}}|{{.Source}}|{{.RW}}{{end}}{{end}}' "$GATEWAY_CONTAINER")
	[ "$gateway_mount" = "bind|$SERVER_ROOT/gateway|false" ] || die "gateway must use the read-only directory bind $SERVER_ROOT/gateway:/etc/caddy:ro"
}

validate_inputs() {
	local mode=${1:-current}
	[ -f "$COMPOSE_FILE" ] || die "Compose template is missing: $COMPOSE_FILE"
	[ -n "${MEMOLY_BACKEND_IMAGE_TAG:-}" ] || die "MEMOLY_BACKEND_IMAGE_TAG is not set"
	[ -n "${MEMOLY_WEBAPP_IMAGE_TAG:-}" ] || die "MEMOLY_WEBAPP_IMAGE_TAG is not set"
	for tag_name in MEMOLY_BACKEND_IMAGE_TAG MEMOLY_WEBAPP_IMAGE_TAG; do
		local tag=${!tag_name}
		[ "${#tag}" -eq 40 ] || die "$tag_name must be a 40-character lowercase Git SHA"
		case "$tag" in
			*[!a-f0-9]*) die "$tag_name must be a 40-character lowercase Git SHA" ;;
		esac
	done
	if [ "$mode" = current ]; then
		[ -n "$MEMOLY_PRODUCT_SHA" ] || die "MEMOLY_PRODUCT_SHA is not set"
		[ "${#MEMOLY_PRODUCT_SHA}" -eq 40 ] || die "MEMOLY_PRODUCT_SHA must be a 40-character lowercase Git SHA"
		case "$MEMOLY_PRODUCT_SHA" in
			*[!a-f0-9]*) die "MEMOLY_PRODUCT_SHA must be a 40-character lowercase Git SHA" ;;
		esac
		[ "$MEMOLY_BACKEND_IMAGE_TAG" = "$MEMOLY_PRODUCT_SHA" ] || die "backend image tag must equal MEMOLY_PRODUCT_SHA"
		[ "$MEMOLY_WEBAPP_IMAGE_TAG" = "$MEMOLY_PRODUCT_SHA" ] || die "webapp image tag must equal MEMOLY_PRODUCT_SHA"
	fi
	docker image inspect "memoly-backend:$MEMOLY_BACKEND_IMAGE_TAG" >/dev/null 2>&1 || die "immutable backend image is not present locally: memoly-backend:$MEMOLY_BACKEND_IMAGE_TAG"
	docker image inspect "memoly-webapp:$MEMOLY_WEBAPP_IMAGE_TAG" >/dev/null 2>&1 || die "immutable webapp image is not present locally: memoly-webapp:$MEMOLY_WEBAPP_IMAGE_TAG"
}

preflight() {
	require_command docker
	load_runtime_secrets
	validate_inputs
	gateway_preflight
	[ -f "$SCRIPT_DIR/Caddyfile.edge.template" ] || die "edge Caddy template is missing"
	[ -f "$SCRIPT_DIR/Caddyfile.static.template" ] || die "static Caddy template is missing"
	render_edge_candidate
	validate_candidate_caddy
	cleanup_candidate
	compose config >/dev/null
	printf 'Preflight passed: gateway is unmanaged, edge network is shared, candidate Caddy is valid.\n'
}

prepare_configuration() {
	render_edge_candidate
	validate_candidate_caddy
	backup_server_state
	install_internal_config
	printf 'Installed tracked Compose and static Caddy configuration after backup; live edge Caddy remains unchanged.\n'
}

migration_status() {
	compose run --rm --no-deps backend bunx prisma migrate status
}

validate_forward_marker() {
	[ -f "$FORWARD_MARKER" ] && [ ! -L "$FORWARD_MARKER" ] || die 'forward-only marker is missing or invalid'
	[ "$(stat -c '%u' "$FORWARD_MARKER")" = 0 ] || die 'forward-only marker must be root-owned'
	[ "$(stat -c '%a' "$FORWARD_MARKER")" = 600 ] || die 'forward-only marker must have mode 0600'
	local -a lines
	mapfile -t lines < "$FORWARD_MARKER"
	[ "${#lines[@]}" -eq 3 ] || die 'forward-only marker has an invalid format'
	if [ "$FORWARD_MARKER" = "$MM0_FORWARD_MARKER" ]; then
		[[ "${lines[0]}" =~ ^MM0_FORWARD_ONLY_TARGET=([0-9a-f]{40})$ ]] || die 'MM0 forward-only target is invalid'
	else
		[[ "${lines[0]}" =~ ^B2_FORWARD_ONLY_TARGET=([0-9a-f]{40})$ ]] || die 'B2 forward-only target is invalid'
	fi
	local marker_target=${BASH_REMATCH[1]}
	[[ "${lines[1]}" =~ ^PREVIOUS_BACKEND_IMAGE_TAG=([0-9a-f]{40})$ ]] || die 'B2 previous backend tag is invalid'
	local previous_backend=${BASH_REMATCH[1]}
	[[ "${lines[2]}" =~ ^PREVIOUS_WEBAPP_IMAGE_TAG=([0-9a-f]{40})$ ]] || die 'B2 previous webapp tag is invalid'
	git -c "safe.directory=$APP_ROOT" -C "$APP_ROOT" merge-base --is-ancestor "$marker_target" "$MEMOLY_PRODUCT_SHA" ||
		die 'B2 forward-only marker does not match this release lineage'
	local boundary_sha=$B2_RUNTIME_SHA
	[ "$FORWARD_MARKER" = "$MM0_FORWARD_MARKER" ] && boundary_sha=$MM0_RUNTIME_SHA
	if git -c "safe.directory=$APP_ROOT" -C "$APP_ROOT" merge-base --is-ancestor "$boundary_sha" "$previous_backend"; then
		die 'forward-only marker does not record a legacy backend'
	fi
}

verify_no_legacy_writers() {
	local service running container image
	for service in backend worker scheduler; do
		running=$(docker ps -q --filter "label=com.docker.compose.project=$COMPOSE_PROJECT" \
			--filter "label=com.docker.compose.service=$service")
		for container in $running; do
			image=$(docker inspect --format '{{.Config.Image}}' "$container") || die "cannot verify $service image"
			[ "$image" = "memoly-backend:$MEMOLY_PRODUCT_SHA" ] || die "legacy $service is still running; migration is forbidden"
		done
	done
	if [ "${MM0_BOUNDARY:-false}" = true ] || [ "$FORWARD_MARKER" = "$MM0_FORWARD_MARKER" ]; then
		verify_mm0_spike_stopped
	fi
}

mm0_spike_id() {
	local ids
	ids=$(docker ps -q --filter "name=^/${MM0_SPIKE_CONTAINER}$") || die 'cannot enumerate MAX video spike writer'
	[ "$(printf '%s\n' "$ids" | awk 'NF { count += 1 } END { print count + 0 }')" -le 1 ] ||
		die 'MAX video spike writer identity is ambiguous'
	printf '%s\n' "$ids"
}

mm0_spike_relation() {
	local spike_id=$1 postgres_ids postgres_database spike_target database_script
	# Return only a normalized host/port/database tuple. Credentials never leave either container.
	database_script='const raw = process.env.DATABASE_URL ?? ""; let url; try { url = new URL(raw) } catch { process.exit(2) }; if (!["postgres:", "postgresql:"].includes(url.protocol) || url.hash) process.exit(2); const params = [...url.searchParams.entries()]; if (params.length > 1 || (params.length === 1 && (params[0][0] !== "schema" || params[0][1] !== "public"))) process.exit(2); let database; try { database = decodeURIComponent(url.pathname.slice(1)) } catch { process.exit(2) }; if (!/^[A-Za-z_][A-Za-z0-9_]{0,62}$/.test(database)) process.exit(2); process.stdout.write(`${url.hostname}|${url.port || "5432"}|${database}`)'
	postgres_ids=$(docker ps -q --filter "label=com.docker.compose.project=$COMPOSE_PROJECT" \
		--filter 'label=com.docker.compose.service=postgres') || die 'cannot enumerate production PostgreSQL service'
	[ "$(printf '%s\n' "$postgres_ids" | awk 'NF { count += 1 } END { print count + 0 }')" -eq 1 ] ||
		die 'production PostgreSQL service identity is ambiguous'
	postgres_database=$(docker exec "$postgres_ids" sh -c 'printf "%s" "$POSTGRES_DB"' 2>/dev/null) ||
		die 'cannot determine production PostgreSQL database name'
	[[ "$postgres_database" =~ ^[A-Za-z_][A-Za-z0-9_]{0,62}$ ]] ||
		die 'production PostgreSQL database name is invalid'
	spike_target=$(docker exec "$spike_id" bun -e "$database_script" 2>/dev/null) ||
		die 'cannot determine MAX video spike database target; MM0 migration is forbidden'
	if [ "$spike_target" = "postgres|5432|$postgres_database" ]; then
		printf 'same\n'
	elif [[ "$spike_target" == postgres\|5432\|* ]]; then
		printf 'different\n'
	else
		die 'MAX video spike database relation is ambiguous; MM0 migration is forbidden'
	fi
}

verify_mm0_spike_stopped() {
	local spike_id relation
	spike_id=$(mm0_spike_id) || die 'cannot inspect MAX video spike writer'
	[ -n "$spike_id" ] || return 0
	relation=$(mm0_spike_relation "$spike_id") || die 'cannot classify MAX video spike database target'
	[ "$relation" = different ] || die 'MAX video spike writer still targets the production database; MM0 migration is forbidden'
}

precheck_mm0_spike_relation() {
	local spike_id
	spike_id=$(mm0_spike_id) || die 'cannot inspect MAX video spike writer before MM0 backup'
	[ -n "$spike_id" ] || return 0
	mm0_spike_relation "$spike_id" >/dev/null || die 'cannot classify MAX video spike database target before MM0 migration'
}

quiesce_mm0_spike() {
	local spike_id relation
	spike_id=$(mm0_spike_id) || die 'cannot inspect MAX video spike writer'
	[ -n "$spike_id" ] || return 0
	if relation=$(mm0_spike_relation "$spike_id"); then
		[ "$relation" = different ] && return 0
	elif [ "${1:-}" != emergency ]; then
		die 'cannot classify MAX video spike database target; MM0 migration is forbidden'
	fi
	docker update --restart=no "$spike_id" >/dev/null || die 'cannot disable MAX video spike restart policy'
	docker stop --time 30 "$spike_id" >/dev/null || die 'cannot stop MAX video spike writer'
	spike_id=$(mm0_spike_id) || die 'cannot verify MAX video spike writer is stopped'
	[ -z "$spike_id" ] || die 'MAX video spike writer is still running'
}

guard_membership_transition() {
	local context=${1:-migration}
	[ "${SELECTEL_CI_RELEASE:-false}" = true ] && [[ "${SELECTEL_DEPLOY_LOCK_FD:-}" =~ ^[0-9]+$ ]] ||
		die 'migration and promotion require the guarded ci-release entry point and inherited release lock'
	[[ "$MEMOLY_PRODUCT_SHA" =~ ^[0-9a-f]{40}$ ]] || die 'B2 release guard requires an immutable release SHA'
	[ "$(git -c "safe.directory=$APP_ROOT" -C "$APP_ROOT" rev-parse refs/remotes/origin/main)" = "$MEMOLY_PRODUCT_SHA" ] ||
		die 'migration and promotion require the accepted origin/main SHA'
	[ "$(git -c "safe.directory=$APP_ROOT" -C "$APP_ROOT" rev-parse HEAD)" = "$MEMOLY_PRODUCT_SHA" ] ||
		die 'migration and promotion require the checked-out release SHA'
	git -c "safe.directory=$APP_ROOT" -C "$APP_ROOT" cat-file -e "$MEMOLY_PRODUCT_SHA^{commit}" ||
		die 'B2 release guard cannot verify the target commit'
	git -c "safe.directory=$APP_ROOT" -C "$APP_ROOT" cat-file -e "$B2_RUNTIME_SHA^{commit}" ||
		die 'B2 release guard cannot verify the accepted B2 commit'
	if ! git -c "safe.directory=$APP_ROOT" -C "$APP_ROOT" merge-base --is-ancestor "$B2_RUNTIME_SHA" "$MEMOLY_PRODUCT_SHA"; then
		die 'target predates the accepted B2 runtime; use a reviewed compatible release'
	fi
	[ "${1:-}" = backup ] && return 0
	if [ -e "$FORWARD_MARKER" ]; then
		validate_forward_marker
		verify_no_legacy_writers
		return 0
	fi
	[ ! -e "$MM0_FORWARD_MARKER" ] || die 'MM0 forward-only release requires guarded forward recovery'
	local service running image tag count max_video_profile stopped_count=0
	if [ "$context" = promotion ]; then
		for service in backend worker scheduler; do
			running=$(docker ps -q --filter "label=com.docker.compose.project=$COMPOSE_PROJECT" \
				--filter "label=com.docker.compose.service=$service") || die "cannot enumerate running $service service"
			count=$(printf '%s\n' "$running" | awk 'NF { count += 1 } END { print count + 0 }')
			[ "$count" -eq 0 ] && stopped_count=$((stopped_count + 1))
		done
		if [ "$stopped_count" -eq 3 ]; then
			MEMOLY_BACKEND_IMAGE_TAG=$MEMOLY_PRODUCT_SHA
			MEMOLY_WEBAPP_IMAGE_TAG=$MEMOLY_PRODUCT_SHA
			export MEMOLY_BACKEND_IMAGE_TAG MEMOLY_WEBAPP_IMAGE_TAG
			load_runtime_secrets
			max_video_profile=$(rollback_source_compatibility_profile "$MEMOLY_PRODUCT_SHA" "$MAX_VIDEO_RECOVERY_BACKEND_SHA") ||
				die 'stopped-writer promotion requires the exact MAX video recovery profile'
			[ "$max_video_profile" = max-video ] || [ "$max_video_profile" = max-video-retirement ] ||
				die 'stopped-writer promotion requires the exact MAX video recovery profile'
			validate_rollback_file
			set -a
			. "$ROLLBACK_ENV"
			set +a
			[ "${PREVIOUS_BACKEND_IMAGE_TAG:-}" = "$MAX_VIDEO_RECOVERY_BACKEND_SHA" ] &&
				[ "${PREVIOUS_WEBAPP_IMAGE_TAG:-}" = "$MAX_VIDEO_RECOVERY_WEBAPP_SHA" ] ||
				die 'stopped-writer promotion requires the exact pinned MAX recovery pair'
			verify_application_rollback complete ||
				die 'stopped-writer promotion requires exact completed MAX migration history and recovery readiness'
			printf 'Exact MAX migration and recovery readiness verified for stopped-writer promotion.\n'
			return 0
		fi
	elif [ "$context" != migration ]; then
		die 'unknown membership transition context'
	fi
	for service in backend worker scheduler; do
		running=$(docker ps -q --filter "label=com.docker.compose.project=$COMPOSE_PROJECT" \
			--filter "label=com.docker.compose.service=$service")
		[ "$(printf '%s\n' "$running" | awk 'NF { count += 1 } END { print count + 0 }')" -eq 1 ] ||
			die "B2 release without a forward-only marker requires one running compatible $service"
		image=$(docker inspect --format '{{.Config.Image}}' "$running") || die "cannot inspect $service image"
		case "$image" in
			memoly-backend:*) tag=${image#memoly-backend:} ;;
			*) die "running $service does not use an immutable backend image" ;;
		esac
		[[ "$tag" =~ ^[0-9a-f]{40}$ ]] || die "running $service image tag is invalid"
		git -c "safe.directory=$APP_ROOT" -C "$APP_ROOT" merge-base --is-ancestor "$B2_RUNTIME_SHA" "$tag" ||
			die "running $service predates B2; use the guarded ci-release entry point"
		git -c "safe.directory=$APP_ROOT" -C "$APP_ROOT" merge-base --is-ancestor "$tag" "$MEMOLY_PRODUCT_SHA" ||
			die "running $service is not an ancestor of this release; downgrade is forbidden"
	done
}

quiesce_legacy_runtime() {
	[[ "$MEMOLY_PRODUCT_SHA" =~ ^[0-9a-f]{40}$ ]] || die 'quiescence requires the accepted immutable release SHA'
	validate_forward_marker
	local service running container image
	for service in backend worker scheduler; do
		running=$(docker ps -q --filter "label=com.docker.compose.project=$COMPOSE_PROJECT" \
			--filter "label=com.docker.compose.service=$service")
		for container in $running; do
			image=$(docker inspect --format '{{.Config.Image}}' "$container") || die "cannot inspect $service image"
			if [ "$image" != "memoly-backend:$MEMOLY_PRODUCT_SHA" ]; then
				docker stop --time 30 "$container" >/dev/null || die "cannot stop legacy $service"
			fi
		done
		running=$(docker ps -q --filter "label=com.docker.compose.project=$COMPOSE_PROJECT" \
			--filter "label=com.docker.compose.service=$service")
		for container in $running; do
			image=$(docker inspect --format '{{.Config.Image}}' "$container") || die "cannot verify $service image"
			[ "$image" = "memoly-backend:$MEMOLY_PRODUCT_SHA" ] || die "legacy $service is still running; migration is forbidden"
		done
	done
	if [ "${MM0_BOUNDARY:-false}" = true ] || [ "$FORWARD_MARKER" = "$MM0_FORWARD_MARKER" ]; then
		quiesce_mm0_spike
	fi
	printf 'Pre-B2 backend, worker, and scheduler are stopped; compatible target containers, if any, remain running.\n'
}

quiesce_all_writers() {
	[ "${SELECTEL_CI_RELEASE:-false}" = true ] && [[ "${SELECTEL_DEPLOY_LOCK_FD:-}" =~ ^[0-9]+$ ]] ||
		die 'quiesce-all requires the guarded ci-release entry point and inherited release lock'
	stop_all_application_writers
	if [ "${MM0_BOUNDARY:-false}" = true ] || [ "$FORWARD_MARKER" = "$MM0_FORWARD_MARKER" ]; then
		quiesce_mm0_spike emergency
	fi
	printf 'All backend, worker, and scheduler writers are stopped under the guarded release lock.\n'
}

stop_all_application_writers() {
	local service running container
	for service in backend worker scheduler; do
		running=$(docker ps -q --filter "label=com.docker.compose.project=$COMPOSE_PROJECT" \
			--filter "label=com.docker.compose.service=$service") || die "cannot enumerate $service writers"
		for container in $running; do
			docker stop --time 30 "$container" >/dev/null || die "cannot stop $service writer"
		done
		running=$(docker ps -q --filter "label=com.docker.compose.project=$COMPOSE_PROJECT" \
			--filter "label=com.docker.compose.service=$service") || die "cannot verify $service writers are stopped"
		[ -z "$running" ] || die "$service writer is still running"
	done
}

validate_database_target() {
	local backend_target postgres_database postgres_user
	backend_target=$(compose run --rm --no-deps backend bun -e 'const raw = process.env.DATABASE_URL ?? ""; let url; try { url = new URL(raw) } catch { process.exit(2) }; const fail = () => process.exit(2); if (!(["postgres:", "postgresql:"].includes(url.protocol) && url.hostname === "postgres" && (url.port || "5432") === "5432" && url.hash === "")) fail(); const params = [...url.searchParams.entries()]; if (params.length > 1 || (params.length === 1 && (params[0][0] !== "schema" || params[0][1] !== "public"))) fail(); let database; let username; try { database = decodeURIComponent(url.pathname.replace(/^\//, "")); username = decodeURIComponent(url.username) } catch { fail() }; if (!/^[A-Za-z_][A-Za-z0-9_]{0,62}$/.test(database) || !/^[A-Za-z_][A-Za-z0-9_]{0,62}$/.test(username)) fail(); process.stdout.write(`${url.hostname}|${url.port || "5432"}|${database}|${username}`)' 2>/dev/null) || die "cannot inspect backend database target"
	postgres_database=$(compose exec -T postgres sh -c 'printf "%s" "$POSTGRES_DB"' 2>/dev/null) || die "cannot inspect Compose PostgreSQL target"
	postgres_user=$(compose exec -T postgres sh -c 'printf "%s" "$POSTGRES_USER"' 2>/dev/null) || die "cannot inspect Compose PostgreSQL user"
	[ "$backend_target" = "postgres|5432|$postgres_database|$postgres_user" ] || die "backend DATABASE_URL does not target the Compose postgres database; migration was not attempted"
}

verify_event_release_writers() {
	# Only the measured 68 runtime can stay online through the four additive
	# migrations. It cannot populate the new tables before promotion.
	local tag=853204333bbdb0ef2f6728ca4d1f8ccb55b43207
	local image=sha256:a61c06f772a3c506f45ac79d1a9fffe9d6ca9aee99d5a4ec7ef42e544fed82eb
	verify_release_writers "$tag" "$image"
}

verify_photo_book_release_writers() {
	# Only this 72 runtime may stay online while the additive book tables are created.
	verify_release_writers f826daf3bf1ce594cae86d95a7f48e609addc50c \
		sha256:5721744bcbc5fc1f52279cf0ff8ca1ebb44efaa6c8e3586278fcb64d4aa2c5c6
}

verify_release_writers() {
	local expected_tag=$1 image=$2 service running actual label
	label=$(docker image inspect --format '{{index .Config.Labels "org.opencontainers.image.revision"}}' "$image") || return 1
	[ "$label" = "$expected_tag" ] || return 1
	for service in backend worker scheduler; do
		running=$(docker ps -q --filter "label=com.docker.compose.project=$COMPOSE_PROJECT" \
			--filter "label=com.docker.compose.service=$service") || return 1
		[[ "$running" =~ ^[0-9a-f]{12,64}$ ]] || return 1
		actual=$(docker inspect --format '{{.Config.Image}} {{.Image}} {{.State.Running}}' "$running") || return 1
		[ "$actual" = "memoly-backend:$expected_tag $image true" ] || return 1
	done
}

backup_database() {
	local timestamp dump_file temp_file toc_file magic
	require_command python3
	install -d -m 0700 "$SERVER_ROOT/backups" || die "cannot create database backup directory"
	chmod 0700 "$SERVER_ROOT/backups" || die "cannot secure database backup directory"
	timestamp=$(date -u +%Y%m%dT%H%M%SZ)
	dump_file="$SERVER_ROOT/backups/postgres-${MEMOLY_PRODUCT_SHA}-${timestamp}.dump"
	temp_file="${dump_file}.tmp.$$"
	[ ! -e "$dump_file" ] && [ ! -L "$dump_file" ] || die "database backup already exists: $(basename "$dump_file")"
	install -m 0600 /dev/null "$temp_file" || die "cannot create database backup file"
	if ! compose exec -T postgres sh -c 'PGPASSWORD="$POSTGRES_PASSWORD" pg_dump --host=127.0.0.1 --username="$POSTGRES_USER" --format=custom --dbname="$POSTGRES_DB"' >"$temp_file" 2>/dev/null; then
		rm -f -- "$temp_file"
		die "database backup failed; migration was not attempted"
	fi
	chmod 0600 "$temp_file" || {
		rm -f -- "$temp_file"
		die "cannot secure database backup file"
	}
	if [ ! -s "$temp_file" ]; then
		rm -f -- "$temp_file"
		die "database backup validation failed; migration was not attempted"
	fi
	magic=$(dd if="$temp_file" bs=1 count=5 2>/dev/null) || {
		rm -f -- "$temp_file"
		die "database backup validation failed; migration was not attempted"
	}
	if [ "$magic" != PGDMP ]; then
		rm -f -- "$temp_file"
		die "database backup validation failed; migration was not attempted"
	fi
	toc_file="${temp_file}.toc"
	install -m 0600 /dev/null "$toc_file"
	if ! compose exec -T postgres pg_restore --list >"$toc_file" <"$temp_file" 2>/dev/null || [ ! -s "$toc_file" ]; then
		rm -f -- "$temp_file"
		rm -f -- "$toc_file"
		die "database backup validation failed; migration was not attempted"
	fi
	rm -f -- "$toc_file"
	if [ "${1:-}" = migration ] &&
		! compose exec -T postgres pg_restore --exit-on-error --file=/dev/null <"$temp_file" 2>/dev/null; then
		rm -f -- "$temp_file"
		die "database backup data validation failed; migration was not attempted"
	fi
	mv -- "$temp_file" "$dump_file" || {
		rm -f -- "$temp_file"
		die "cannot finalize database backup file; migration was not attempted"
	}
	local artifact_at
	artifact_at=$(date -u +%Y-%m-%dT%H:%M:%SZ)
	if ! python3 /opt/memoly/control/sampler.py --write-backup-evidence "$artifact_at" >/dev/null 2>&1; then
		die "database backup evidence could not be updated; the validated archive is preserved and migration was not attempted"
	fi
	printf 'Database backup created and validated: %s\n' "$(basename "$dump_file")"
}

migrate() {
	local job_log stage max_video_profile
	preflight
	validate_database_target
	if [ "${MM0_BACKUP_PREPARED:-false}" = true ]; then
		validate_forward_marker
		verify_no_legacy_writers
	else
		backup_database migration
	fi
	if [ "$(rollback_source_compatibility_profile "$MEMOLY_PRODUCT_SHA" "$S3_RECOVERY_SHA" || true)" = s3-album-social ]; then
		# This exact completed baseline already contains the historical MAX migration.
		rollback_verify_s3_album_social_migration_history pre-sql ||
			die 'S3 album social migration requires the exact reviewed pre-SQL migration prefix'
	elif git -c "safe.directory=$APP_ROOT" -C "$APP_ROOT" cat-file -e \
		"$MEMOLY_PRODUCT_SHA:backend/prisma/migrations/20261105110000_album_month_photos/migration.sql" 2>/dev/null; then
		[ -n "$MONTH_PHOTO_RECOVERY_SHA" ] && [ -n "$MONTH_PHOTO_RECOVERY_RUNTIME_FINGERPRINT" ] &&
			[ -n "$MONTH_PHOTO_EXECUTABLE_FINGERPRINT" ] ||
			die 'month-photo recovery pins have not been measured; refusing database migration'
		local recovery_sha=$MONTH_PHOTO_RECOVERY_SHA
		if git -c "safe.directory=$APP_ROOT" -C "$APP_ROOT" cat-file -e \
			"$MEMOLY_PRODUCT_SHA:backend/prisma/migrations/20261230121500_photo_books/migration.sql" 2>/dev/null; then
			recovery_sha=$PHOTO_BOOK_RECOVERY_SHA
		fi
		profile=$(rollback_source_compatibility_profile "$MEMOLY_PRODUCT_SHA" "$recovery_sha") ||
			die 'month-photo migration requires the exact reviewed S3 recovery profile'
		[ "$profile" = s3-album-month-photos ] || die 'month-photo migration has an unexpected recovery profile'
		rollback_verify_s3_album_month_photos_migration_history pre-sql ||
			die 'month-photo migration requires the reviewed pre-SQL ledger, schema and writer state'
	elif git -c "safe.directory=$APP_ROOT" -C "$APP_ROOT" cat-file -e \
		"$MEMOLY_PRODUCT_SHA:backend/prisma/migrations/20261025120000_max_video_legacy_retention/migration.sql" 2>/dev/null; then
		max_video_profile=$(rollback_source_compatibility_profile "$MEMOLY_PRODUCT_SHA" "$MAX_VIDEO_RECOVERY_BACKEND_SHA") ||
			die 'MAX video migration requires the exact reviewed source compatibility profile'
		[ "$max_video_profile" = max-video ] || [ "$max_video_profile" = max-video-retirement ] ||
			die 'MAX video migration requires the exact MAX-only video compatibility profile'
		rollback_verify_max_video_migration_history pre-sql >/dev/null ||
			die 'MAX video release requires the exact reviewed pre-SQL migration prefix'
		quiesce_all_writers
	fi
	install -d -m 0700 "$SERVER_ROOT/backups" || die 'cannot create database job log directory'
	chmod 0700 "$SERVER_ROOT/backups" || die 'cannot secure database job log directory'
	job_log=$(mktemp "$SERVER_ROOT/backups/selectel-db-deploy.XXXXXXXX.log") || die 'cannot create database job log'
	chmod 0600 "$job_log" || {
		rm -f -- "$job_log"
		die 'cannot secure database job log'
	}
	if ! compose run --rm --no-deps backend bun scripts/deploy-selectel-database.ts >"$job_log" 2>&1; then
		stage='database job failed'
		if grep -Fxq 'Database ownership preflight failed; inspect the documented ownership inventory before retrying.' "$job_log"; then
			stage='database ownership preflight failed'
		elif grep -Fxq 'Database migration failed; schema may already have advanced; inspect migration status before retrying.' "$job_log"; then
			stage='database migration failed'
		elif grep -Fxq 'Database migration was applied, but runtime grants or postconditions failed; inspect the database before retrying.' "$job_log"; then
			stage='post-migration runtime grants or postconditions failed'
		fi
		die "$stage; schema may already have advanced; inspect migration status before retrying; private job log: $(basename "$job_log"); application services were not promoted"
	fi
	if git -c "safe.directory=$APP_ROOT" -C "$APP_ROOT" cat-file -e \
		"$MEMOLY_PRODUCT_SHA:backend/prisma/migrations/20261105110000_album_month_photos/migration.sql" 2>/dev/null; then
		rollback_verify_s3_album_month_photos_migration_history complete ||
			die 'month-photo migration completed without the exact candidate schema and ledger state; application services were not promoted'
	fi
	if ! migration_status >/dev/null 2>&1; then
		die "database migration applied or status is unavailable; inspect migration status before retrying; application services were not promoted"
	fi
	printf 'Database migration complete. Application services were not promoted.\n'
}

backup_migration() {
	preflight
	validate_database_target
	if [ "${MM0_BOUNDARY:-false}" = true ]; then precheck_mm0_spike_relation; fi
	backup_database
}

promote_backend() {
	compose up -d --no-deps --force-recreate backend
}

promote_jobs() {
	compose up -d --no-deps --force-recreate worker scheduler
}

promote_static() {
	compose up -d --no-deps --force-recreate static
}

wait_backend_internal() {
	local endpoint attempts
	for endpoint in /health/live /health/ready; do
		attempts=${1:-30}
		while [ "$attempts" -gt 0 ]; do
			if compose exec -T backend bun -e "const r = await fetch('http://127.0.0.1:3000${endpoint}'); process.exit(r.ok ? 0 : 1)" >/dev/null 2>&1; then
				break
			fi
			attempts=$((attempts - 1))
			sleep 2
		done
		[ "$attempts" -gt 0 ] || die "backend internal readiness check failed: $endpoint"
	done
}

verify_static_internal() {
	compose exec -T backend bun -e "const r = await fetch('http://static:80/'); process.exit(r.ok ? 0 : 1)" >/dev/null 2>&1 || die "static internal readiness check failed"
}

wait_public() {
	local path=$1 attempts=${2:-30} url
	url="${PUBLIC_URL%/}${path}"
	while [ "$attempts" -gt 0 ]; do
		if curl --fail --silent --show-error --max-time 5 "$url" >/dev/null; then
			return 0
		fi
		attempts=$((attempts - 1))
		sleep 2
	done
	die "public readiness check failed: $url"
}

readiness() {
	local running service
	running=$(compose ps --status running --services)
	for service in backend worker scheduler static; do
		case $'\n'"$running"$'\n' in
			*$'\n'"$service"$'\n'*) ;;
			*) die "required Compose service is not running: $service" ;;
		esac
	done
	wait_public /health/live
	wait_public /health/ready
	wait_public /
}

rollback_runtime_fingerprint() {
	local revision=$1
	git -c "safe.directory=$APP_ROOT" -C "$APP_ROOT" \
		ls-tree -rz --full-tree --format='%(objectmode) %(objecttype) %(objectname)%x09%(path)' "$revision" -- \
		backend webapp packages package.json bun.lock bunfig.toml |
		grep -zEv $'\tbackend/scripts/([^/]+\\.test\\.ts$|test-support/|test-integration\\.mjs$)' |
		sha256sum | awk '{print $1}'
}

# Runtime compatibility follows executable production inputs. Frozen artifact/source
# attestations continue to use rollback_runtime_fingerprint above.
rollback_compatibility_fingerprint() {
	local revision=$1
	git -c "safe.directory=$APP_ROOT" -C "$APP_ROOT" \
		ls-tree -rz --full-tree --format='%(objectmode) %(objecttype) %(objectname)%x09%(path)' "$revision" -- \
		backend webapp packages package.json bun.lock bunfig.toml |
		grep -zEv $'\t([^/]+/)*[^/]+\\.(test|spec)\\.[^/]+$|\t([^/]+/)*(tests?|e2e|visualtests|test-support)/|\t(webapp|website)/playwright[^/]*$|\tbackend/scripts/(test-integration|test-files|test-unit|test-live)\\.mjs$|\tbackend/src/(race-regression-fixtures|zod-compile\\.probe)\\.ts$|\tbackend/src/modules/memories/infrastructure/comment-test-fixtures\\.ts$|\tbackend/src/outbox/fake-outbox-prisma\\.ts$|\tbackend/src/modules/media/fixtures/|\twebapp/src/dev/(FamilyMaxChannelFixturePage|FamilyHubFixturePage|DesignSystemFixturePage)\\.tsx$|\twebapp/tsconfig\\.e2e\\.json$' |
		sha256sum | awk '{print $1}'
}

# Schema 68: only four literal values may vary in this otherwise frozen product.
# Never evaluate candidate code. Compare the complete bytes, including final LF.
wishlist_settings_compatible() {
	local revision=$1 path=backend/src/bot-settings.ts entry oid bytes digest
	local LC_ALL=C.UTF-8
	local -a repo=(git -c "safe.directory=$APP_ROOT" -C "$APP_ROOT")
	entry=$("${repo[@]}" ls-tree "$revision" -- "$path") || return 1
	[[ "$entry" == "100644 blob "*$'\t'"$path" ]] || return 1
	oid=$("${repo[@]}" rev-parse --verify "$revision:$path") || return 1
	bytes=$("${repo[@]}" cat-file -s "$oid") || return 1
	[[ "$bytes" -gt 0 && "$bytes" -le 1024 ]] || return 1
	local -a lines=()
	mapfile -t lines < <("${repo[@]}" cat-file blob "$oid")
	[ "${#lines[@]}" = 4 ] || return 1
	[ "$(printf '%s\n' "${lines[@]}" | "${repo[@]}" hash-object --stdin)" = "$oid" ] || return 1
	local words='^export const ozonMinWords = [3-5]$'
	local choice="^export const giftChoiceText = '[[:alpha:] ,!?—-]{5,90}[?] Выбор доступен 15 минут[.]'$"
	local hint="^export const giftPhotoHint = '[[:alpha:] ,!?—-]{5,90}[.]'$"
	local command="^export const giftCommand = '/(gift|wish|wishlist)'$"
	[[ ${lines[0]} =~ $words && ${lines[1]} =~ $choice && ${lines[2]} =~ $hint && ${lines[3]} =~ $command ]] || return 1
	digest=$(set -o pipefail
		"${repo[@]}" ls-tree -rz --full-tree "$revision" -- backend webapp packages package.json bun.lock bunfig.toml |
			grep -zFvx -- "$entry" | sha256sum | awk '{print $1}') || return 1
	[ "$digest" = 96364062db93f876562a8dd68d4a5d6f88e955443bf3b9b646641610b102c69a ]
}

rollback_source_compatibility_profile() {
	local revision=$1 target=$2 candidate_hash reference full_hash profile
	local -a attestations=()
	local -a exact_compatibility_attestations=()
	candidate_hash=$(rollback_compatibility_fingerprint "$revision") || return 1
	case "$target" in
		26cfab9ce35fd1a42279fc0d9dd3637c340eec6a)
			# Independent S3-safe baseline. Never grant the old d299 pair S3 access.
			exact_compatibility_attestations=("$S3_RECOVERY_SHA:$S3_RECOVERY_RUNTIME_FINGERPRINT:1540dbfda304a7bc05c96930702ef585adc0bae167a8dfbb7d85e9d64e67ed59:s3"
				"$S3_RECOVERY_SHA:$S3_RECOVERY_RUNTIME_FINGERPRINT:852e88d542cd38550bcf8b0fab48701a6691be7a20469f9ed807fed4853fe7db:s3"
				"$S3_RECOVERY_SHA:$S3_RECOVERY_RUNTIME_FINGERPRINT:3d939c75a4a6ec1ac6582ac7bcec70edb015c694267bad966aa096f4813df8d2:s3-album-social"
				"$S3_RECOVERY_SHA:$S3_RECOVERY_RUNTIME_FINGERPRINT:2cd72b36e5fb2ccd01b9533d353419931ccf8d62d919c63a79e29c283b59a63f:s3-album-social"
				"$S3_RECOVERY_SHA:$S3_RECOVERY_RUNTIME_FINGERPRINT:6432b47cca29849707ee916f7fcdf442d687b67e4c44c33e47e73e6ed8a5b027:s3-album-social") ;;
		"$PHOTO_BOOK_RECOVERY_SHA")
			[ "$(rollback_runtime_fingerprint "$target")" = "$PHOTO_BOOK_RECOVERY_RUNTIME_FINGERPRINT" ] || return 1
			[ "$candidate_hash" = "$PHOTO_BOOK_EXECUTABLE_FINGERPRINT" ] || return 1
			rollback_s3_host_inputs_match "$revision" "$PHOTO_BOOK_RELEASE_INSTALLER_BLOB" || return 1
			printf '%s\n' s3-album-month-photos
			return 0 ;;
		"$MONTH_PHOTO_RECOVERY_SHA")
			[ -n "$MONTH_PHOTO_RECOVERY_SHA" ] &&
			[ -n "$MONTH_PHOTO_RECOVERY_RUNTIME_FINGERPRINT" ] &&
			[ -n "$MONTH_PHOTO_EXECUTABLE_FINGERPRINT" ] || return 1
			if wishlist_settings_compatible "$revision"; then
				[ "$(rollback_runtime_fingerprint "$target")" = "$MONTH_PHOTO_RECOVERY_RUNTIME_FINGERPRINT" ] || return 1
				rollback_s3_host_inputs_match "$revision" "$MONTH_PHOTO_RELEASE_INSTALLER_BLOB" || return 1
				printf '%s\n' s3-album-month-photos
				return 0
			fi
			# Exact schema-67 sources with the same pinned recovery pair.
			exact_compatibility_attestations=("$MONTH_PHOTO_RECOVERY_SHA:$MONTH_PHOTO_RECOVERY_RUNTIME_FINGERPRINT:$MONTH_PHOTO_EXECUTABLE_FINGERPRINT:s3-album-month-photos"
				"$MONTH_PHOTO_RECOVERY_SHA:$MONTH_PHOTO_RECOVERY_RUNTIME_FINGERPRINT:3dd11b4d2626337a2a9405d51043662ba84aae476f1b479cbe29f84ef11dfc8d:s3-album-month-photos"
				"$MONTH_PHOTO_RECOVERY_SHA:$MONTH_PHOTO_RECOVERY_RUNTIME_FINGERPRINT:9f15e2509459cdf4cc8ddb3d2496686674d7f127b0ce76926665a1b216c89e20:s3-album-month-photos"
				"$MONTH_PHOTO_RECOVERY_SHA:$MONTH_PHOTO_RECOVERY_RUNTIME_FINGERPRINT:f82fcbd0c75bf18881e0c92fb51833306933a41aa081ba9f3bf7ca886889f104:s3-album-month-photos"
				"$MONTH_PHOTO_RECOVERY_SHA:$MONTH_PHOTO_RECOVERY_RUNTIME_FINGERPRINT:8c79be7dbcf7836ed838a5d2cc4dfb0bf2669114331a3a12cfb2f22c3cfbffa9:s3-album-month-photos"
				"$MONTH_PHOTO_RECOVERY_SHA:$MONTH_PHOTO_RECOVERY_RUNTIME_FINGERPRINT:7eb3514063199bb81f80dde625985f6680d843baa37895acb820d649ed9fc0d3:s3-album-month-photos"
				"$MONTH_PHOTO_RECOVERY_SHA:$MONTH_PHOTO_RECOVERY_RUNTIME_FINGERPRINT:0fbe124eed42fcdaf5cdf103bbf5d03992f82dcc3ada995ec2250097ce25a81e:s3-album-month-photos"
				"$MONTH_PHOTO_RECOVERY_SHA:$MONTH_PHOTO_RECOVERY_RUNTIME_FINGERPRINT:8520b8ad89bc53897afac1110710e508a3f3823303c8d6bd088858668c79652a:s3-album-month-photos"
				# Carousel/private-image cache UI plus the effect 3.22.5 Prisma CLI override;
				# backend source, schema and the 67-migration catalog match 8520b8ad.
				"$MONTH_PHOTO_RECOVERY_SHA:$MONTH_PHOTO_RECOVERY_RUNTIME_FINGERPRINT:a6fd6fd6267b67b946db3b000e78cc3722ef3979eb127e4db4b7e5fa04db1d3d:s3-album-month-photos"
				# Idle photo pools, launch ETag index and chunked cache reads (webapp only);
				# backend source, schema, lockfile and the 67-migration catalog match a6fd6fd6.
				"$MONTH_PHOTO_RECOVERY_SHA:$MONTH_PHOTO_RECOVERY_RUNTIME_FINGERPRINT:b82986b5dd08765daad51076d3d1710f904f0498688b78a1f5a53386cb21c7b2:s3-album-month-photos"
				# Add sheet presentation only; backend, lockfile and the schema-67 catalog match b82986b5.
				"$MONTH_PHOTO_RECOVERY_SHA:$MONTH_PHOTO_RECOVERY_RUNTIME_FINGERPRINT:2fd83c752bb65cc491a6ebab6f1ff68121af0f9d58539b0d79f53121784a69e5:s3-album-month-photos"
				# Feed date bounds; schema-67 roundtrip preserved legacy cursors and writes across this recovery pair.
				"$MONTH_PHOTO_RECOVERY_SHA:$MONTH_PHOTO_RECOVERY_RUNTIME_FINGERPRINT:dba4a948588aae96b750d9215e89b0ffc67524d9485a3fa02934349e571e43a8:s3-album-month-photos"
				# Schema 68 adds isolated wishlist grants. The SQL fence rejects conflicting legacy bookings.
				"$MONTH_PHOTO_RECOVERY_SHA:$MONTH_PHOTO_RECOVERY_RUNTIME_FINGERPRINT:c84429471a47c5f28c3a4d5b8a51f20b95c118dfac30713db66e37b72cd44374:s3-album-month-photos"
				"$MONTH_PHOTO_RECOVERY_SHA:$MONTH_PHOTO_RECOVERY_RUNTIME_FINGERPRINT:851e50734cc30b849ef93e4f06ab4d0b5b310c11907f5ac08beb2b2a8b6995ff:s3-album-month-photos"
				"$MONTH_PHOTO_RECOVERY_SHA:$MONTH_PHOTO_RECOVERY_RUNTIME_FINGERPRINT:d1eb47bcf9b1ddb262560bbc01ecaa64b2ad43e93522c21cbebeed9183af0bb0:s3-album-month-photos"
				"$MONTH_PHOTO_RECOVERY_SHA:$MONTH_PHOTO_RECOVERY_RUNTIME_FINGERPRINT:b9944d26219e1b046e020599666c999f2ae45917cf8a683ca1cde5c616684464:s3-album-month-photos"
				"$MONTH_PHOTO_RECOVERY_SHA:$MONTH_PHOTO_RECOVERY_RUNTIME_FINGERPRINT:b1204059bc9fc6f8782f85df9091bf4e7544d428e2f454694c9866c18d925e4a:s3-album-month-photos"
				"$MONTH_PHOTO_RECOVERY_SHA:$MONTH_PHOTO_RECOVERY_RUNTIME_FINGERPRINT:755153521ac81a98f87de33a37f8df5f53f0083dfb3e2d68a05393d0df546232:s3-album-month-photos"
				# Schema 72, gift events and MAX introduction, with the frozen 95496ef2 pair.
				"$MONTH_PHOTO_RECOVERY_SHA:$MONTH_PHOTO_RECOVERY_RUNTIME_FINGERPRINT:c449802a8391ba1b0ef7a51bdb09e22ecd4a2004094468249ab1a16ecc1127c2:s3-album-month-photos") ;;
		e383d79269a3595f4c6cabedf167335aea042cf3)
			attestations=("3fce2739205da927b95eb3379b1d066b61282965:3d021aa1eb5160c8022ad5da3189ee30d6738bcb967f752458bef38145509857:candidate") ;;
		3fce2739205da927b95eb3379b1d066b61282965)
			attestations=("39e8af7bb9e9a5949ada3c32dad31d38f9439505:5555b4b9419d29b4366f5a70fbdd9537a3ccde3230a0497c41fa392de9038107:candidate"
				"a353f01a8354e42f71473b1917f99c9a97181680:5a8c7cfe1839c8ed44434f80ddf7a83e1e9f6c43154a249f3b214ca3d25b5e02:comments"
			"91f48719309e20456b1659092a1bf209c3aa3653:9afbb1656016effbac74a367b23a7608494b7834e8091f375d20fea858e4c468:comments") ;;
		4b4edc0992803b84c919aadb835e8d2e21095c51)
			attestations=("91f48719309e20456b1659092a1bf209c3aa3653:9afbb1656016effbac74a367b23a7608494b7834e8091f375d20fea858e4c468:comments"
				"33a0054c3c71372aa5509ee8ebfa4578ad512ea1:ae2c05a046080f4ea72c2ca70db131eaa866c05bf5444e50070f92273f7b0f87:comments") ;;
		33a0054c3c71372aa5509ee8ebfa4578ad512ea1)
			attestations=("dc3201096998f366a88a296d13914abf6047604b:9c848684f56ce26f57af81136d1dfc351d4a1c52776dcfc41d1291e8e46a6fda:comments")
			# The timer callback fix and the exact Storybook security-toolchain
			# upgrade preserve this recovery profile. This content hash is anchored
			# to the same full-attested dc320 source and applies only to target 33a.
			# The diagnostic source pin is separately bound to an exact runtime and
			# executable compatibility fingerprint.
			# The exact Welcome CTA 6 production inputs have their own measured
			# executable fingerprint; this binding remains limited to recovery to 33a.
			# The once-zoom correction also freezes the accepted mixed-media viewer
			# behavior and app-wide zoom guard; it remains limited to recovery to 33a.
			exact_compatibility_attestations=("dc3201096998f366a88a296d13914abf6047604b:9c848684f56ce26f57af81136d1dfc351d4a1c52776dcfc41d1291e8e46a6fda:81b25c411661d27367a817ad8aaacebb1a777dca599867321c9480a5e4771b51:comments"
				"dc26ad9bb5ebcfe64643414fad90d53fcb3b1c92:2be6fc2b96f4731c4ea3821b50f112c01d8e9a62da57eeb6675f8513fd26b088:18d7cd0be088612c52c39ac101c97a81292d4da759bb92e679036b9604be65d5:comments"
				"dc26ad9bb5ebcfe64643414fad90d53fcb3b1c92:2be6fc2b96f4731c4ea3821b50f112c01d8e9a62da57eeb6675f8513fd26b088:98ec68669e8a64cac59ca55bd34e3585cc5fbf24d3c48d6976196118ae1a762a:comments"
				"dc26ad9bb5ebcfe64643414fad90d53fcb3b1c92:2be6fc2b96f4731c4ea3821b50f112c01d8e9a62da57eeb6675f8513fd26b088:a208551a5f5925445d71bedc322d669d04bf76196d90332cc0816e7c7c3a70c6:comments"
				"dc26ad9bb5ebcfe64643414fad90d53fcb3b1c92:2be6fc2b96f4731c4ea3821b50f112c01d8e9a62da57eeb6675f8513fd26b088:b3efa841bf22d2703c462d3fcf58f039c55784a3dc0dd695f3e81ce14dcece04:comments"
				"dc26ad9bb5ebcfe64643414fad90d53fcb3b1c92:2be6fc2b96f4731c4ea3821b50f112c01d8e9a62da57eeb6675f8513fd26b088:7509b439a678bba9bb7b74bfb9edd620623b8f238c2a9c256e1f1da187f9997e:comments"
				"dc26ad9bb5ebcfe64643414fad90d53fcb3b1c92:2be6fc2b96f4731c4ea3821b50f112c01d8e9a62da57eeb6675f8513fd26b088:0236c2944f1e4c978b4da387dbc6758b330cd1f6d36fe54cf84b65eefab3ace0:comments"
				"dc26ad9bb5ebcfe64643414fad90d53fcb3b1c92:2be6fc2b96f4731c4ea3821b50f112c01d8e9a62da57eeb6675f8513fd26b088:b9d96400efdfebbfb0dffe3db83ee813b05012a42c3d15cd8f17d88f88ebfddc:comments"
				"dc26ad9bb5ebcfe64643414fad90d53fcb3b1c92:2be6fc2b96f4731c4ea3821b50f112c01d8e9a62da57eeb6675f8513fd26b088:66c95074db67e743e0a96e9db65c758e13e7ae89de4cbc8cd5a64b67cca17d65:comments"
				"dc26ad9bb5ebcfe64643414fad90d53fcb3b1c92:2be6fc2b96f4731c4ea3821b50f112c01d8e9a62da57eeb6675f8513fd26b088:5ba8daeb5a1d8a3f538f9f24adff103f440afbd7de9fbe0e5b1eee1d772bd8b1:albums"
				"dc26ad9bb5ebcfe64643414fad90d53fcb3b1c92:2be6fc2b96f4731c4ea3821b50f112c01d8e9a62da57eeb6675f8513fd26b088:f4b2ef2d6df8ab0135c24102d56b7facbed4fc09eaf467eb93fef6b55781749f:albums"
				# Exact final wishlist production inputs from 5f0f854e; this permits only
				# the established dc26 baseline paired with the measured executable tree.
				"dc26ad9bb5ebcfe64643414fad90d53fcb3b1c92:2be6fc2b96f4731c4ea3821b50f112c01d8e9a62da57eeb6675f8513fd26b088:9bc6fdc22b85fe68e04ab387c1d9ce3c4f8a01471c177f1b61d9ae07bbde13c8:wishlist"
				# Exact gift URL metadata production inputs from ad7dabc; retains the same
				# dc26 baseline, migration ledger and wishlist recovery profile.
				"dc26ad9bb5ebcfe64643414fad90d53fcb3b1c92:2be6fc2b96f4731c4ea3821b50f112c01d8e9a62da57eeb6675f8513fd26b088:fbffd1ed775d360a0308b39dad80feb903d865c8588b41a5a03bddb4b9c4efc4:wishlist"
				# Exact album portal layering input from a33d220; retains the same
				# dc26 baseline, migration ledger and wishlist recovery profile.
				"dc26ad9bb5ebcfe64643414fad90d53fcb3b1c92:2be6fc2b96f4731c4ea3821b50f112c01d8e9a62da57eeb6675f8513fd26b088:e0654e5c48ee35800754e7d784ad3b0af1bd5ff5cb7a860e4f3a063ee8609b67:wishlist"
				# Exact frozen linked-family production inputs; this remains
				# limited to the measured dc26 runtime, migration ledger and wishlist profile.
				"dc26ad9bb5ebcfe64643414fad90d53fcb3b1c92:2be6fc2b96f4731c4ea3821b50f112c01d8e9a62da57eeb6675f8513fd26b088:cb65bc32b8265b0dc431b1a115ff1e192299f41812232773a2194f8fc894bc05:wishlist"
				# Control recovery is limited to the exact measured candidate executable tree.
				# keep the pinned Control profile; no MAX profile is bound to 33a.
				"dc26ad9bb5ebcfe64643414fad90d53fcb3b1c92:2be6fc2b96f4731c4ea3821b50f112c01d8e9a62da57eeb6675f8513fd26b088:b975c2a1a84bffe4a431408ac10da4cdabfbe343135d237abc2f5a6e4f0ec538:control") ;;
		d2999cca6e4e5980cc2277de7453440353f5b392)
			# The exact accepted runtime supports the schema-59 composite key.
			exact_compatibility_attestations=("d2999cca6e4e5980cc2277de7453440353f5b392:$MAX_VIDEO_RECOVERY_RUNTIME_FINGERPRINT:$MAX_VIDEO_COMPATIBILITY_FINGERPRINT:max-video"
				"d2999cca6e4e5980cc2277de7453440353f5b392:$MAX_VIDEO_RECOVERY_RUNTIME_FINGERPRINT:a4d194873593bc2c0770e8ee491e295075cf9f60a39550f3f7bbaaebb55b17f9:max-video"
				"d2999cca6e4e5980cc2277de7453440353f5b392:$MAX_VIDEO_RECOVERY_RUNTIME_FINGERPRINT:$MAX_INVITE_ENTRY_COMPATIBILITY_FINGERPRINT:max-video"
				# Control user-deletion recovery: only the measured filesystem-retirement
				# executable tree can return to d299; the retirement profile also pins
				# its effective storage driver through loadEnv below.
				"d2999cca6e4e5980cc2277de7453440353f5b392:$MAX_VIDEO_RECOVERY_RUNTIME_FINGERPRINT:1a4ecd291b67f1f173db203370f1cdd270f0eb6f96365806658f6034dbf452b6:max-video-retirement"
				"d2999cca6e4e5980cc2277de7453440353f5b392:$MAX_VIDEO_RECOVERY_RUNTIME_FINGERPRINT:4e1ba54ea6c8f0df481d8adfc5d75378c0545d21922170cb3184551b96d4c02d:max-video-retirement"
				"d2999cca6e4e5980cc2277de7453440353f5b392:$MAX_VIDEO_RECOVERY_RUNTIME_FINGERPRINT:e2375eecbdd2f4942dd996ae88b31a15da95ea9007b32f112c8772c96a38200c:max-video-retirement"
				"d2999cca6e4e5980cc2277de7453440353f5b392:$MAX_VIDEO_RECOVERY_RUNTIME_FINGERPRINT:ca18410eb5ba4bfaf124251863c4167e68b44549cd013bf39cd73ff5a3daabcc:max-video-retirement"
				"d2999cca6e4e5980cc2277de7453440353f5b392:$MAX_VIDEO_RECOVERY_RUNTIME_FINGERPRINT:5fa0ba3bc8d6a3c6d1a67b8b2b557300a3a6487fd0e0649e92e44f515cef9d00:max-video-retirement"
				# Exact owner-only notification pilot; retains d299 images, filesystem,
				# Control/legacy-media guards and the measured 62-to-63 enum ledger.
				"d2999cca6e4e5980cc2277de7453440353f5b392:$MAX_VIDEO_RECOVERY_RUNTIME_FINGERPRINT:5ba0f03f8a30fee1a4e25d6531b52c3d6fac46f0b363bd317cd07430f01bb07d:max-video-retirement"
				"d2999cca6e4e5980cc2277de7453440353f5b392:$MAX_VIDEO_RECOVERY_RUNTIME_FINGERPRINT:ab7b198170fdbc5a62fdc45946bf97760fbf1f0178540883020dd4e5d4900646:max-video-retirement"
				# Verified S3 migration tools retain filesystem-only d299 application
				# recovery. Current S3 bytes must first be restored to filesystem.
				"d2999cca6e4e5980cc2277de7453440353f5b392:$MAX_VIDEO_RECOVERY_RUNTIME_FINGERPRINT:9ebdb17ce7dad5bc3571c4ba5b5ebd9376c6e70d14fffdb82e7d059c57b79923:max-video-retirement"
				# Exact connected-channel forward import and single-source repair inputs.
				# Retains filesystem-only recovery, retirement fences and the same ledger.
				"d2999cca6e4e5980cc2277de7453440353f5b392:$MAX_VIDEO_RECOVERY_RUNTIME_FINGERPRINT:1540dbfda304a7bc05c96930702ef585adc0bae167a8dfbb7d85e9d64e67ed59:max-video-retirement") ;;
		*) return 1 ;;
	esac
	for attestation in "${attestations[@]}"; do
		IFS=: read -r reference full_hash profile <<< "$attestation"
		[ "$(rollback_runtime_fingerprint "$reference")" = "$full_hash" ] || continue
		if [ "$(rollback_compatibility_fingerprint "$reference")" = "$candidate_hash" ]; then
			printf '%s\n' "$profile"
			return 0
		fi
	done
	for attestation in "${exact_compatibility_attestations[@]}"; do
		IFS=: read -r reference full_hash expected_hash profile <<< "$attestation"
		[ "$(rollback_runtime_fingerprint "$reference")" = "$full_hash" ] || continue
		if [ "$candidate_hash" = "$expected_hash" ]; then
		case "$profile" in
			control) rollback_control_host_inputs_match "$revision" || continue ;;
			max-video) rollback_max_video_host_inputs_match "$revision" || continue ;;
			max-video-retirement) rollback_max_video_retirement_host_inputs_match "$revision" || continue ;;
			s3|s3-album-social) rollback_s3_host_inputs_match "$revision" || continue ;;
			s3-album-month-photos) rollback_s3_host_inputs_match "$revision" "$MONTH_PHOTO_RELEASE_INSTALLER_BLOB" || continue ;;
		esac
			printf '%s\n' "$profile"
			return 0
		fi
	done
	return 1
}

rollback_control_host_inputs_match() {
	local revision=$1 path expected
	local -a pins=(
		"deploy/selectel/control/sampler.py:$CONTROL_PIN_SAMPLER_BLOB"
		"deploy/selectel/control/memoly-control-sampler.service:$CONTROL_PIN_SERVICE_BLOB"
		"deploy/selectel/control/memoly-control-sampler.timer:$CONTROL_PIN_TIMER_BLOB"
		"deploy/selectel/compose.yml.template:$CONTROL_PIN_COMPOSE_BLOB"
		"deploy/selectel/Caddyfile.static.template:$CONTROL_PIN_CADDY_BLOB"
		"deploy/selectel/ci-release.sh:$CONTROL_PIN_INSTALLER_BLOB"
	)
	for pin in "${pins[@]}"; do
		IFS=: read -r path expected <<< "$pin"
		[[ "$expected" =~ ^[0-9a-f]{40}$ ]] || return 1
		[ "$(git -c "safe.directory=$APP_ROOT" -C "$APP_ROOT" rev-parse "$revision:$path" 2>/dev/null || true)" = "$expected" ] || return 1
	done
}

rollback_max_video_host_inputs_match() {
	local revision=$1 path expected expected_installer_blob= installer_override=false
	if [ "$#" -ge 2 ]; then expected_installer_blob=$2; installer_override=true; fi
	local -a pins=(
		"deploy/selectel/control/sampler.py:$CONTROL_PIN_SAMPLER_BLOB"
		"deploy/selectel/control/memoly-control-sampler.service:$CONTROL_PIN_SERVICE_BLOB"
		"deploy/selectel/control/memoly-control-sampler.timer:$CONTROL_PIN_TIMER_BLOB"
		"deploy/selectel/compose.yml.template:$CONTROL_PIN_COMPOSE_BLOB"
		"deploy/selectel/Caddyfile.static.template:$CONTROL_PIN_CADDY_BLOB"
	)
	for pin in "${pins[@]}"; do
		IFS=: read -r path expected <<< "$pin"
		[[ "$expected" =~ ^[0-9a-f]{40}$ ]] || return 1
		[ "$(git -c "safe.directory=$APP_ROOT" -C "$APP_ROOT" rev-parse "$revision:$path" 2>/dev/null || true)" = "$expected" ] || return 1
	done
	local installer_blob
	installer_blob=$(git -c "safe.directory=$APP_ROOT" -C "$APP_ROOT" rev-parse \
		"$revision:deploy/selectel/ci-release.sh" 2>/dev/null || true)
	if [ "$installer_override" = true ]; then
		[[ "$expected_installer_blob" =~ ^[0-9a-f]{40}$ ]] || return 1
		[ "$installer_blob" = "$expected_installer_blob" ] || return 1
	else
		[ "$installer_blob" = "$MAX_VIDEO_PIN_INSTALLER_BLOB" ] ||
			[ "$installer_blob" = "$MAX_VIDEO_PIN_INSTALLER_BLOB_CURRENT" ] || return 1
	fi
}

rollback_max_video_retirement_host_inputs_match() {
	local revision=$1
	rollback_max_video_host_inputs_match "$revision" || return 1
	compose run --rm --no-deps backend bun -e 'const { loadEnv } = await import("./src/env.ts"); const env = loadEnv(process.env); if (env.PRIVATE_STORAGE_DRIVER !== "filesystem") process.exit(1)' >/dev/null 2>&1
}

rollback_s3_host_inputs_match() {
	local revision=$1 expected_installer_blob
	if [ "$#" -ge 2 ]; then
		expected_installer_blob=$2
		rollback_max_video_host_inputs_match "$revision" "$expected_installer_blob" || return 1
	else
		rollback_max_video_host_inputs_match "$revision" || return 1
	fi
	compose run --rm --no-deps backend bun -e 'const { loadEnv } = await import("./src/env.ts"); const env = loadEnv(process.env); if (env.PRIVATE_STORAGE_DRIVER !== "s3") process.exit(1)' >/dev/null 2>&1
}

rollback_verify_s3_storage_readiness() {
	# Read-only in the exact target image: no copy, migration, PUT, DELETE or sleep.
	compose run --rm --no-deps backend bun -e "$(cat <<'MEMOLY_S3_READINESS_JS'
import { S3Client, GetBucketVersioningCommand } from '@aws-sdk/client-s3';
import { Client } from 'pg';
import { loadEnv } from './src/env.ts';
import { privateStorageConfigFromEnv } from './src/storage/config.ts';
import { S3PrivateStorage } from './src/storage/s3-storage.ts';
const env = loadEnv(process.env), config = privateStorageConfigFromEnv(env);
if (config.driver !== 's3') process.exit(1);
const s3 = new S3Client({ endpoint: config.endpoint, region: config.region, forcePathStyle: config.forcePathStyle,
  credentials: { accessKeyId: config.accessKeyId, secretAccessKey: config.secretAccessKey }, requestChecksumCalculation: 'WHEN_REQUIRED' });
const db = new Client({ connectionString: env.DATABASE_URL });
try {
  const versioning = await s3.send(new GetBucketVersioningCommand({ Bucket: config.bucket }));
  if (versioning.Status !== undefined) throw Error('unsupported_versioning');
  await db.connect();
  await db.query('BEGIN READ ONLY');
  const result = await db.query("SELECT a.original_key AS key, a.byte_size::text AS bytes FROM media_assets a JOIN families f ON f.id=a.family_id WHERE f.status='active' AND a.deleted_at IS NULL AND a.original_status='stored' AND a.storage_deleted_at IS NULL AND a.legacy_video_retained_at IS NULL ORDER BY a.created_at LIMIT 1");
  await db.query('COMMIT');
  if (result.rows.length) {
    const row = result.rows[0], storage = new S3PrivateStorage(config, s3);
    const head = await storage.headObject(row.key), bytes = await storage.readRange(row.key, { start: 0, end: Math.min(Number(row.bytes) - 1, 31) });
    if (!head || String(head.contentLength) !== row.bytes || !bytes?.length) throw Error('stored_media_unavailable');
  }
} catch { process.exitCode = 1; }
finally { await db.end().catch(() => {}); s3.destroy(); }
MEMOLY_S3_READINESS_JS
)" >/dev/null 2>&1 || die 'S3 recovery storage is unavailable, versioned or inconsistent'
}

rollback_assert_root_owned_path() {
	local path=$1 kind=$2 expected_mode=${3:-} current=/ part mode write_bits index=0 count
	local -a components=()
	[[ "$path" = /* ]] || return 1
	IFS='/' read -r -a components <<< "${path#/}"
	count=${#components[@]}
	for part in "${components[@]}"; do
		[ -n "$part" ] || continue
		current=${current%/}/$part
		index=$((index + 1))
		[ ! -L "$current" ] && [ -e "$current" ] || return 1
		[ "$(stat -c '%u:%g' -- "$current" 2>/dev/null || true)" = 0:0 ] || return 1
		mode=$(stat -c '%a' -- "$current" 2>/dev/null || true)
		[[ "$mode" =~ ^[0-7]{3,4}$ ]] || return 1
		write_bits=$((8#$mode & 022))
		[ "$write_bits" -eq 0 ] || return 1
		if [ "$index" -lt "$count" ]; then
			[ -d "$current" ] || return 1
		elif [ "$kind" = directory ]; then
			[ -d "$current" ] || return 1
		else
			[ -f "$current" ] || return 1
		fi
		if [ -n "$expected_mode" ] && [ "$index" -eq "$count" ]; then
			[ "$((8#$mode))" -eq "$((8#$expected_mode))" ] || return 1
		fi
	done
}

rollback_control_installed_inputs_match() {
	local control_root=${1:-/opt/memoly/control} systemd_dir=${2:-/etc/systemd/system}
	local path expected actual
	local -a directories=("$control_root:0755" "$control_root/metrics:0755" "$systemd_dir:")
	local -a files=(
		"$control_root/sampler.py:$CONTROL_PIN_SAMPLER_BLOB"
		"$systemd_dir/memoly-control-sampler.service:$CONTROL_PIN_SERVICE_BLOB"
		"$systemd_dir/memoly-control-sampler.timer:$CONTROL_PIN_TIMER_BLOB"
	)
	for path in "${directories[@]}"; do
		IFS=: read -r path expected <<< "$path"
		rollback_assert_root_owned_path "$path" directory "$expected" || return 1
	done
	for path in "${files[@]}"; do
		IFS=: read -r path expected <<< "$path"
		[[ "$expected" =~ ^[0-9a-f]{40}$ ]] || return 1
		rollback_assert_root_owned_path "$path" file 0644 || return 1
		actual=$(git -c "safe.directory=$APP_ROOT" -C "$APP_ROOT" hash-object -- "$path" 2>/dev/null || true)
		[ "$actual" = "$expected" ] || return 1
	done
	rollback_assert_root_owned_path "$control_root/metrics/snapshot.json" file 0644 || return 1
}

rollback_verify_s3_album_social_migration_history() {
	local phase=$1 baseline_catalog candidate_catalog lock_path fd_target
	case "$phase" in
		complete) ;;
		pre-sql)
			[ "${SELECTEL_CI_RELEASE:-false}" = true ] || return 1
			[[ "${SELECTEL_DEPLOY_LOCK_FD:-}" =~ ^[0-9]+$ ]] || return 1
			lock_path=$(readlink -f -- "$SERVER_ROOT/.selectel-deploy.lock") || return 1
			fd_target=$(readlink "/proc/self/fd/$SELECTEL_DEPLOY_LOCK_FD" 2>/dev/null || true)
			[ "$fd_target" = "$lock_path" ] || return 1
			{ true >&"$SELECTEL_DEPLOY_LOCK_FD"; } 2>/dev/null || return 1
			flock -n "$SELECTEL_DEPLOY_LOCK_FD" || return 1 ;;
		*) return 1 ;;
	esac
	baseline_catalog=$(rollback_migration_catalog_checksums 6de3da8eb4588b3fe3ebe14016ea0c8ae35c69ab) || return 1
	candidate_catalog=$(rollback_migration_catalog_checksums "$MEMOLY_PRODUCT_SHA") || return 1
	MEMOLY_S3_SOCIAL_BASELINE="$baseline_catalog" MEMOLY_S3_SOCIAL_CANDIDATE="$candidate_catalog" MEMOLY_S3_SOCIAL_PHASE="$phase" \
	compose run --rm --no-deps -e "MEMOLY_S3_SOCIAL_BASELINE=$baseline_catalog" \
		-e "MEMOLY_S3_SOCIAL_CANDIDATE=$candidate_catalog" -e "MEMOLY_S3_SOCIAL_PHASE=$phase" \
		backend bun -e "$(cat <<'MEMOLY_S3_SOCIAL_HISTORY_JS'
import { Client } from 'pg';
function parse(value) {
  const result = [];
  for (const line of (value ?? '').trim().split('\n')) {
    const [name, lf, crlf, ...extra] = line.split(':');
    if (extra.length || !/^\d+_[a-z0-9_]+$/.test(name ?? '') ||
        !/^[0-9a-f]{64}$/.test(lf ?? '') || !/^[0-9a-f]{64}$/.test(crlf ?? '') ||
        result.some(row => row.name === name)) throw Error('invalid catalog');
    result.push({ name, lf, crlf });
  }
  return result;
}
const db = new Client({ connectionString: process.env.DATABASE_URL });
try {
  const baseline = parse(process.env.MEMOLY_S3_SOCIAL_BASELINE);
  const candidate = parse(process.env.MEMOLY_S3_SOCIAL_CANDIDATE);
  const phase = process.env.MEMOLY_S3_SOCIAL_PHASE;
  const suffix = [{"name":"20261104110000_album_entry_social","lf":"8c8f1c1fc399a7872a65e33a3aafd48b03e8353d12fe7860c3e96c4ea0b3134e","crlf":"726fe5d5cbb21e9c9270c9d621ca7f52170eb337c7e3c565f48e0c6436750ebe"},{"name":"20261104113000_album_social_recovery_clear","lf":"d028ff8bdb7baf997056bdb4f4d7cc11ee9011327c9c63101c357de34c694ee2","crlf":"57b98f0a23945315cf619ca1bc5fd4916c46fc3a55db2f9585391c8ce1774f0f"}];
  if (!['pre-sql', 'complete'].includes(phase) || baseline.length !== 63 || candidate.length !== 65 ||
      baseline.some((row, i) => JSON.stringify(row) !== JSON.stringify(candidate[i])) ||
      suffix.some((row, i) => JSON.stringify(row) !== JSON.stringify(candidate[63 + i]))) throw Error('unmeasured catalog');
  await db.connect();
  await db.query('BEGIN READ ONLY');
  const { rows } = await db.query('SELECT migration_name,checksum,finished_at,rolled_back_at FROM _prisma_migrations ORDER BY migration_name');
  if (![63, 64, 65].includes(rows.length) || (phase === 'complete' && rows.length !== 65) ||
      rows.some((row, i) => !row.finished_at || row.rolled_back_at || row.migration_name !== candidate[i].name ||
        ![candidate[i].lf, candidate[i].crlf].includes(row.checksum))) throw Error('invalid exact prefix ledger');
  const { rows: states } = await db.query(`SELECT
    to_regclass('public.album_entry_comments') IS NOT NULL AS comments,
    to_regclass('public.album_entry_reactions') IS NOT NULL AS reactions,
    EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='album_entries' AND column_name='discussion_generation' AND data_type='integer' AND is_nullable='NO' AND column_default='1') AS generation,
    EXISTS (SELECT 1 FROM pg_trigger t JOIN pg_proc p ON p.oid=t.tgfoid WHERE t.tgrelid='public.album_entries'::regclass AND t.tgname='album_entries_legacy_clear_discussion' AND NOT t.tgisinternal AND t.tgenabled='O' AND p.proname='protect_album_discussion_on_legacy_month_clear') AS trigger,
    to_regprocedure('public.protect_album_discussion_on_legacy_month_clear()') IS NOT NULL AS function`);
  const state = states[0], social = rows.length >= 64, recovery = rows.length === 65;
  if (!state || state.comments !== social || state.reactions !== social || state.generation !== social ||
      state.trigger !== recovery || state.function !== recovery) throw Error('schema and ledger disagree');
  await db.query('COMMIT');
} catch { process.exitCode = 1; }
finally { await db.end().catch(() => {}); }
MEMOLY_S3_SOCIAL_HISTORY_JS
)" >/dev/null 2>&1
}

rollback_verify_s3_album_month_photos_migration_history() {
	local phase=$1 baseline_catalog candidate_catalog lock_path fd_target
	case "$phase" in
		complete) ;;
		pre-sql)
			[ "${SELECTEL_CI_RELEASE:-false}" = true ] || return 1
			[[ "${SELECTEL_DEPLOY_LOCK_FD:-}" =~ ^[0-9]+$ ]] || return 1
			lock_path=$(readlink -f -- "$SERVER_ROOT/.selectel-deploy.lock") || return 1
			fd_target=$(readlink "/proc/self/fd/$SELECTEL_DEPLOY_LOCK_FD" 2>/dev/null || true)
			[ "$fd_target" = "$lock_path" ] || return 1
			{ true >&"$SELECTEL_DEPLOY_LOCK_FD"; } 2>/dev/null || return 1
			flock -n "$SELECTEL_DEPLOY_LOCK_FD" || return 1 ;;
		*) return 1 ;;
	esac
	baseline_catalog=$(rollback_migration_catalog_checksums a18469ab8a54464d491659d849fcf286973fa9e4) || return 1
	candidate_catalog=$(rollback_migration_catalog_checksums "$MEMOLY_PRODUCT_SHA") || return 1
	if [ "$phase" = pre-sql ] && [[ "$candidate_catalog" == *$'\n20261228180000_max_introduction:'* ]]; then
		[ "${MM0_BACKUP_PREPARED:-false}" != true ] || return 1
		if [[ "$candidate_catalog" == *$'\n20261230121500_photo_books:'* ]]; then
			verify_photo_book_release_writers || return 1
		else
			verify_event_release_writers || return 1
		fi
	fi
	MEMOLY_S3_MONTH_BASELINE="$baseline_catalog" MEMOLY_S3_MONTH_CANDIDATE="$candidate_catalog" MEMOLY_S3_MONTH_PHASE="$phase" \
	compose run --rm --no-deps -e "MEMOLY_S3_MONTH_BASELINE=$baseline_catalog" \
		-e "MEMOLY_S3_MONTH_CANDIDATE=$candidate_catalog" -e "MEMOLY_S3_MONTH_PHASE=$phase" \
		backend bun -e "$(cat <<'MEMOLY_S3_MONTH_HISTORY_JS'
import { Client } from 'pg';
function parse(value) {
  const out=[];
  for (const line of (value??'').trim().split('\n')) {
    const [name,lf,crlf,...extra]=line.split(':');
    if(extra.length||!/^[0-9]+_[a-z0-9_]+$/.test(name??'')||!/^[a-f0-9]{64}$/.test(lf??'')||!/^[a-f0-9]{64}$/.test(crlf??'')||out.some(x=>x.name===name)) throw Error('catalog');
    out.push({name,lf,crlf});
  }
  return out;
}
const db=new Client({connectionString:process.env.DATABASE_URL});
try {
 const base=parse(process.env.MEMOLY_S3_MONTH_BASELINE),candidate=parse(process.env.MEMOLY_S3_MONTH_CANDIDATE),phase=process.env.MEMOLY_S3_MONTH_PHASE;
	 const suffix={name:'20261105110000_album_month_photos',lf:'9d7e49ece81feb98cffd937c8b98475e28ca07dcd58b73e7aa2775711f86c87d',crlf:'64dfcc65f5c88ef1268b22e339e7ef934c077012da29df3fe37e6fdc08bd7340'};
 const collectionSuffix={name:'20261107100000_all_album_photo_collections',lf:'d0213506ff9bd58684d0f1a5703c4a2b563e3eceaeedb525150da896ac046e5d',crlf:'b39ace95a6500768fe9f7fabea5f9f7d7174bce6c7e25d216e520816c76786e2'};
 const guestSuffix={name:'20261212120000_gift_shares',lf:'2b83e112b7c1bc6c30c08dfa8307d059e2761d0595ee8d107758318c6b43bc6d',crlf:'9cb4b356db88d7e5eece55a98a6dd321e62094ef03e6cd4cc11d2133e09c26ca'};
 const wishSuffix={name:'20261227235500_wishlists_questions',lf:'cb874d020486a73bbda7cf5ddd9157d23be7a849a04dc37a54d7a5ac5a7a192a',crlf:'25a7d513c1e23b710cc5a01a6fbdbe9eb43e3fc99266464c3e4ef14a26691651'};
 const historySuffix={name:'20261228094000_question_history',lf:'94d8cf73c07c50877623934704272b9ea780a8ea9bd4e638528a145d80ae25e0',crlf:'c541f74ab5263d160138102ed1557e1c49ee3d8aee25a3b6ab803e23f66024bc'};
 const events={name:'20261228120000_gift_events',lf:'c11e0bffb13e3b2b842589e8673a7f3bef31ed1a9cdc45e867d59902b6dc0d75',crlf:'4cb54e86ffb91b1cd61ab3e2608e7a7ddc38d18ae74cef121071cd5f068bcc00'};
 const introduction={name:'20261228180000_max_introduction',lf:'ecb39139e0629a4d72f2b6c9dbada31b9cbcfb18810636206c3f7e927b2fe9d1',crlf:'a4fcfd71b5bbb88e95e97f6d69edcb8534731f8274245f9b0297c654156b5c10'};
 const books={name:'20261230121500_photo_books',lf:'b308d75a43ea014c2458562ef4764a119bea7fa21c46da1ba3551aa1937185a5',crlf:'cd8fd99b77c81af8b88f32c2f3e9cf2c54ed86952ac3604e6ddee4495c5fadd9'};
 const reviewed=[...base,suffix,collectionSuffix,guestSuffix,wishSuffix,historySuffix,events,introduction,books];
 if(!['pre-sql','complete'].includes(phase)||base.length!==65||![66,67,68,69,70,72,73].includes(candidate.length)||
    JSON.stringify(candidate)!==JSON.stringify(reviewed.slice(0,candidate.length))) throw Error('unmeasured catalog');
 await db.connect(); await db.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
 await db.query('SET LOCAL search_path=pg_catalog,public');
 const {rows}=await db.query('SELECT migration_name,checksum,finished_at,rolled_back_at,applied_steps_count FROM public._prisma_migrations ORDER BY migration_name COLLATE "C"');
 const count=phase==='complete'?candidate.length:rows.length;
 const bookRelease=candidate.length===73;
 const eventRelease=candidate.length===72||bookRelease;
 const allowed=bookRelease?[72,73]:eventRelease?[68,72]:[65,66,67,68,69,70];
 if(!allowed.includes(count)||count>candidate.length||rows.length!==count||rows.some((r,i)=>!r.finished_at||r.rolled_back_at||
    (eventRelease&&r.applied_steps_count!==1)||r.migration_name!==candidate[i]?.name||![candidate[i]?.lf,candidate[i]?.crlf].includes(r.checksum))) throw Error('ledger');
 const {rows:s}=await db.query(`SELECT
  to_regclass('public.album_entry_comments') IS NOT NULL comments,
  to_regclass('public.album_entry_reactions') IS NOT NULL reactions,
  EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='album_entries' AND column_name='discussion_generation' AND data_type='integer' AND is_nullable='NO' AND column_default='1') generation,
  EXISTS(SELECT 1 FROM pg_trigger t JOIN pg_proc p ON p.oid=t.tgfoid WHERE t.tgrelid='public.album_entries'::regclass AND t.tgname='album_entries_legacy_clear_discussion' AND NOT t.tgisinternal AND t.tgenabled='O' AND t.tgtype=19 AND p.oid=to_regprocedure('public.protect_album_discussion_on_legacy_month_clear()') AND cardinality(t.tgattr::smallint[])=6 AND t.tgattr::smallint[] @> ARRAY(SELECT attnum::smallint FROM pg_attribute WHERE attrelid='public.album_entries'::regclass AND attname IN ('title','caption','child_quote','category','date_value','date_precision')) ) trigger,
  to_regprocedure('public.protect_album_discussion_on_legacy_month_clear()') IS NOT NULL function,
  EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='album_entries' AND column_name='month_cover_source_id') coverraw,
  EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='album_entries' AND column_name='month_cover_source_id' AND data_type='uuid') covertype,
  EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='album_entries' AND column_name='next_photo_position') nextposraw,
  EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='album_entries' AND column_name='next_photo_position' AND data_type='integer') nextpostype,
  EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid='public.album_entries'::regclass AND conname='album_entries_month_cover_source_id_fkey') coverfkraw,
  EXISTS(SELECT 1 FROM pg_constraint c JOIN pg_attribute a ON a.attrelid=c.conrelid AND a.attnum=c.conkey[1] JOIN pg_class r ON r.oid=c.confrelid JOIN pg_attribute ra ON ra.attrelid=r.oid AND ra.attnum=c.confkey[1] WHERE c.conrelid='public.album_entries'::regclass AND c.conname='album_entries_month_cover_source_id_fkey' AND c.contype='f' AND c.convalidated AND c.confdeltype='n' AND a.attname='month_cover_source_id' AND r.relname='album_entry_sources' AND ra.attname='id') coverfkvalid,
  EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid='public.album_entries'::regclass AND conname='album_entries_next_photo_position_check') nextcheckraw,
  EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid='public.album_entries'::regclass AND conname='album_entries_next_photo_position_check' AND contype='c' AND pg_get_constraintdef(oid) LIKE '%next_photo_position%>= 0%') nextcheckvalid,
  EXISTS(SELECT 1 FROM pg_class WHERE relname='album_entries_month_cover_source_id_key') coveridxraw,
  EXISTS(SELECT 1 FROM pg_index i JOIN pg_class x ON x.oid=i.indexrelid WHERE i.indrelid='public.album_entries'::regclass AND x.relname='album_entries_month_cover_source_id_key' AND i.indisunique AND i.indisvalid AND i.indisready) coveridxvalid,
  EXISTS(SELECT 1 FROM pg_class WHERE relname='album_entry_sources_month_page_idx') pageidxraw,
  EXISTS(SELECT 1 FROM pg_index i JOIN pg_class x ON x.oid=i.indexrelid WHERE i.indrelid='public.album_entry_sources'::regclass AND x.relname='album_entry_sources_month_page_idx' AND i.indisvalid AND i.indisready AND replace(pg_get_indexdef(i.indexrelid), '"', '') LIKE '%(entry_id, kind, position, id)%') pageidxvalid,
  EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='album_source_operations' AND column_name='start_position') startposraw,
  EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='album_source_operations' AND column_name='start_position' AND data_type='integer') startpostype,
  EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='album_source_operations' AND column_name='count') opcountraw,
  EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='album_source_operations' AND column_name='count' AND data_type='integer') opcounttype,
  EXISTS(SELECT 1 FROM pg_trigger WHERE tgrelid='public.album_source_operations'::regclass AND tgname='album_source_operations_legacy_month_replace_fence') monthtriggerraw,
  EXISTS(SELECT 1 FROM pg_trigger t JOIN pg_proc p ON p.oid=t.tgfoid WHERE t.tgrelid='public.album_source_operations'::regclass AND t.tgname='album_source_operations_legacy_month_replace_fence' AND NOT t.tgisinternal AND t.tgenabled='O' AND t.tgtype=7 AND p.oid=to_regprocedure('public.reject_legacy_month_source_replace_after_append()')) monthtriggervalid,
  to_regprocedure('public.reject_legacy_month_source_replace_after_append()') IS NOT NULL monthfunctionraw,
  EXISTS(SELECT 1 FROM pg_proc WHERE oid=to_regprocedure('public.reject_legacy_month_source_replace_after_append()') AND pronamespace='public'::regnamespace AND prorettype='trigger'::regtype) monthfunctionvalid,
  (SELECT md5(prosrc) FROM pg_proc WHERE oid=to_regprocedure('public.reject_legacy_month_source_replace_after_append()')) sourcefencebody`);
 const x=s[0],social=rows.length>=65,recovery=rows.length>=65,month=rows.length>=66;
 if(!x||x.comments!==social||x.reactions!==social||x.generation!==social||x.trigger!==recovery||x.function!==recovery||
    x.coverraw!==month||x.nextposraw!==month||x.coverfkraw!==month||x.nextcheckraw!==month||x.coveridxraw!==month||x.pageidxraw!==month||
    x.startposraw!==month||x.opcountraw!==month||x.monthtriggerraw!==month||x.monthfunctionraw!==month||
    (month&&(!x.covertype||!x.nextpostype||!x.coverfkvalid||!x.nextcheckvalid||!x.coveridxvalid||!x.pageidxvalid||!x.startpostype||!x.opcounttype||!x.monthtriggervalid||!x.monthfunctionvalid))||
    (rows.length>=67&&x.sourcefencebody!=='1c778ba8d5dc21453f750bc41b0de668')) throw Error('schema');
 const {rows:[guest]}=await db.query(`SELECT
   to_regclass('public.gift_shares') IS NOT NULL shares,
   to_regclass('public.guest_reservations') IS NOT NULL bookings,
   to_regprocedure('public.protect_guest_reservation()') IS NOT NULL fn,
   EXISTS(SELECT 1 FROM pg_trigger WHERE tgrelid='public.gifts'::regclass AND tgname='gifts_guest_reservation_fence') fence,
   EXISTS(SELECT 1 FROM pg_trigger t JOIN pg_proc p ON p.oid=t.tgfoid
     WHERE t.tgrelid='public.gifts'::regclass AND t.tgname='gifts_guest_reservation_fence'
       AND NOT t.tgisinternal AND t.tgenabled='O' AND t.tgtype=19 AND t.tgqual IS NULL
       AND t.tgattr::text=(SELECT attnum::text FROM pg_attribute WHERE attrelid='public.gifts'::regclass AND attname='reserved_by_user_id')
       AND p.oid=to_regprocedure('public.protect_guest_reservation()') AND md5(replace(p.prosrc,chr(13),''))='3ec8800135322fdfb14e6dce19d17128') valid`);
 if(Object.values(guest).some(value=>value!==(count>=68))) throw Error('guest reservation recovery fence');
 // PostgreSQL 18 catalog from the measured migration. Older ledgers must have no trace of it.
 await db.query('SET LOCAL search_path=pg_catalog,public');
 const {rows:[wish]}=await db.query(`WITH target AS (
    SELECT oid, relname, relkind FROM pg_class WHERE relnamespace='public'::regnamespace
      AND relname IN ('gift_circles','free_wishlists','little_questions','gift_shares')
  ), parts AS (
    SELECT concat_ws('|','trigger',r.relname,t.tgenabled,pg_get_triggerdef(t.oid)) item
    FROM target r JOIN pg_trigger t ON t.tgrelid=r.oid WHERE NOT t.tgisinternal
    UNION ALL
    SELECT concat_ws('|','column',r.relname,r.relkind,a.attname,format_type(a.atttypid,a.atttypmod),
      a.attnotnull,a.attidentity,a.attgenerated,pg_get_expr(d.adbin,d.adrelid)) item
    FROM target r JOIN pg_attribute a ON a.attrelid=r.oid
    LEFT JOIN pg_attrdef d ON d.adrelid=r.oid AND d.adnum=a.attnum
    WHERE a.attnum>0 AND NOT a.attisdropped AND (r.relname<>'gift_shares' OR a.attname='circle_id')
    UNION ALL
    SELECT concat_ws('|','constraint',r.relname,c.conname,c.convalidated,c.conenforced,pg_get_constraintdef(c.oid),
      (SELECT string_agg(t.tgenabled::text,'' ORDER BY t.tgname) FROM pg_trigger t WHERE t.tgconstraint=c.oid))
    FROM target r JOIN pg_constraint c ON c.conrelid=r.oid
    WHERE r.relname<>'gift_shares' OR c.conname='gift_shares_circle_id_fkey'
    UNION ALL
    SELECT concat_ws('|','index',r.relname,i.indisvalid,i.indisready,i.indislive,pg_get_indexdef(i.indexrelid))
    FROM target r JOIN pg_index i ON i.indrelid=r.oid
    WHERE r.relname<>'gift_shares' OR i.indexrelid=to_regclass('public.gift_shares_circle_id_identity_id_key')
  ) SELECT encode(sha256(convert_to(string_agg(item,E'\\n' ORDER BY item COLLATE "C"),'UTF8')),'hex') AS fingerprint FROM parts`);
 const questionSchema='53a6ed21b067efb2ce385137f347144c87b8096b52390713831b0ac92e4c92f4';
 const eventSchema='596bd9fd63d5c90be1b578f86931b7aedb5e46f3b39a9c29a74e50a202e877c3';
 if(wish.fingerprint!==(count>=72?eventSchema:count===70?questionSchema:count===69?'2d34f4f93fd936cfa5cd81b8b3c09e5094dc1fb0e9dd820355115d663f7d1590':null)) throw Error('wishlist schema');
 if(count<69&&(await db.query("SELECT 1 FROM pg_class WHERE relnamespace='public'::regnamespace AND relname IN ('gift_circles','free_wishlists','little_questions','gift_shares_circle_id_identity_id_key')")).rowCount) throw Error('unexpected wishlist objects');
 if(eventRelease) {
   // PostgreSQL 18.6 public catalog. Bind logical definitions, including enum order,
   // typmods, trigger bodies and FK enforcement; exclude environment-specific OIDs.
   const {rows:[state]}=await db.query(`WITH relations AS (
   SELECT oid,relname,relkind,relpersistence,relrowsecurity,relforcerowsecurity FROM pg_class
   WHERE relnamespace='public'::regnamespace AND relkind IN ('r','p','f','v','m','S')
 ), objects(item) AS (
   SELECT json_build_array('relation',relname,relkind,relpersistence,relrowsecurity,relforcerowsecurity)::text FROM relations
   UNION ALL SELECT json_build_array('column',r.relname,a.attname,format_type(a.atttypid,a.atttypmod),
     a.attnotnull,a.attidentity,a.attgenerated,a.attcollation::regcollation::text,pg_get_expr(d.adbin,d.adrelid))::text
    FROM relations r JOIN pg_attribute a ON a.attrelid=r.oid
    LEFT JOIN pg_attrdef d ON d.adrelid=r.oid AND d.adnum=a.attnum
    WHERE a.attnum>0 AND NOT a.attisdropped
   UNION ALL SELECT json_build_array('constraint',r.relname,c.conname,c.convalidated,c.conenforced,pg_get_constraintdef(c.oid),
     (SELECT string_agg(t.tgenabled::text,'' ORDER BY t.tgtype,t.tgenabled) FROM pg_trigger t WHERE t.tgconstraint=c.oid))::text
    FROM relations r JOIN pg_constraint c ON c.conrelid=r.oid
   UNION ALL SELECT json_build_array('index',r.relname,i.indisvalid,i.indisready,i.indislive,pg_get_indexdef(i.indexrelid))::text
    FROM relations r JOIN pg_index i ON i.indrelid=r.oid
   UNION ALL SELECT json_build_array('trigger',r.relname,t.tgenabled,pg_get_triggerdef(t.oid))::text
    FROM relations r JOIN pg_trigger t ON t.tgrelid=r.oid WHERE NOT t.tgisinternal
   UNION ALL SELECT json_build_array('function',replace(pg_get_functiondef(oid),chr(13)||chr(10),chr(10)))::text
    FROM pg_proc WHERE pronamespace='public'::regnamespace AND prokind IN ('f','p')
   UNION ALL SELECT json_build_array('type',t.typname,t.typtype,t.typnotnull,t.typdefault,
     CASE WHEN t.typtype='d' THEN format_type(t.typbasetype,t.typtypmod) END,
     ARRAY(SELECT e.enumlabel FROM pg_enum e WHERE e.enumtypid=t.oid ORDER BY e.enumsortorder))::text
    FROM pg_type t WHERE t.typnamespace='public'::regnamespace
 )
 SELECT encode(sha256(convert_to(string_agg(item,chr(10) ORDER BY item COLLATE "C"),'UTF8')),'hex') AS fingerprint FROM objects`);
   const expected=count===73?'c923554f3b6ffbe71149471107e889eadce618cc888cc746128aefc3f415791e':
     count===68?'e91baff200b81e7e5a390a60bc38d961d0b74a21929f744e50bd18dccae384f9':
     'fcf8b65b5ce25ace349b8da297616398566d8c9ff22f30b63dc2bf86663c116e';
   if(state.fingerprint!==expected) throw Error('event release schema');
 }
 await db.query('COMMIT');
} catch { process.exitCode=1; } finally { await db.end().catch(()=>{}); }
MEMOLY_S3_MONTH_HISTORY_JS
)" >/dev/null 2>&1
}

rollback_verify_migration_history() {
	local expected_migration_checksums=$1
	compose run --rm --no-deps -e "MEMOLY_EXPECTED_MIGRATION_CHECKSUMS=$expected_migration_checksums" backend bun -e "$(cat <<'MEMOLY_MIGRATION_HISTORY_JS'
import { Client } from "pg";
const expected = new Map();
for (const line of (process.env.MEMOLY_EXPECTED_MIGRATION_CHECKSUMS ?? "").trim().split("\n")) {
  const [name, lfChecksum, crlfChecksum, ...extra] = line.split(":");
  if (!name || extra.length || !/^\d+_[a-z0-9_]+$/.test(name) ||
      !/^[0-9a-f]{64}$/.test(lfChecksum ?? "") || !/^[0-9a-f]{64}$/.test(crlfChecksum ?? "") ||
      expected.has(name)) process.exit(1);
  expected.set(name, new Set([lfChecksum, crlfChecksum]));
}

const client = new Client({ connectionString: process.env.DATABASE_URL });
try {
  if (expected.size === 0) throw new Error("empty expected migration catalog");
  await client.connect();
  const { rows } = await client.query("SELECT migration_name,checksum,finished_at,rolled_back_at FROM _prisma_migrations ORDER BY migration_name");
  if (!Array.isArray(rows) || rows.some(row => !row.finished_at && !row.rolled_back_at)) throw new Error("unfinished migration");
  const completed = rows.filter(row => row.finished_at && !row.rolled_back_at);
  if (completed.length !== expected.size) throw new Error("migration count mismatch");
  const seen = new Set();
  for (const row of completed) {
    if (typeof row.migration_name !== "string" || typeof row.checksum !== "string" || seen.has(row.migration_name)) throw new Error("invalid or duplicate migration ledger row");
    const sourceChecksums = expected.get(row.migration_name);
    if (!sourceChecksums || !sourceChecksums.has(row.checksum)) throw new Error("migration ledger differs from source SQL");
    seen.add(row.migration_name);
  }
  if (seen.size !== expected.size) throw new Error("migration names differ from source catalog");
  await client.end();
  process.exit(0);
} catch {
  await client.end().catch(() => {});
  process.exit(1);
}
MEMOLY_MIGRATION_HISTORY_JS
)" >/dev/null 2>&1
}

rollback_verify_albums_migration_history() {
	local phase=$1 baseline_catalog candidate_catalog suffix expected_suffix
	local baseline_count candidate_count baseline_names candidate_names
	case "$phase" in pre-sql|complete) ;; *) return 1 ;; esac
	baseline_catalog=$(rollback_migration_catalog_checksums dc26ad9bb5ebcfe64643414fad90d53fcb3b1c92) || return 1
	candidate_catalog=$(rollback_migration_catalog_checksums "$MEMOLY_PRODUCT_SHA") || return 1
	baseline_count=$(printf '%s\n' "$baseline_catalog" | awk 'NF { count++ } END { print count+0 }')
	candidate_count=$(printf '%s\n' "$candidate_catalog" | awk 'NF { count++ } END { print count+0 }')
	[ "$baseline_count" = 49 ] && { [ "$candidate_count" = 52 ] || [ "$candidate_count" = 53 ]; } || return 1
	baseline_names=$(printf '%s\n' "$baseline_catalog" | cut -d: -f1)
	candidate_names=$(printf '%s\n' "$candidate_catalog" | cut -d: -f1)
	[ "$(printf '%s\n' "$candidate_names" | head -n 49)" = "$baseline_names" ] || return 1
	if [ "$candidate_count" = 52 ]; then
		suffix=$(printf '%s\n' "$candidate_names" | tail -n 3)
		expected_suffix=$(printf '%s\n' \
			20261023110000_memoly_albums \
			20261023120000_album_entry_tombstones_year_uniqueness \
			20261023130000_album_source_operation_receipts)
	else
		suffix=$(printf '%s\n' "$candidate_names" | tail -n 4)
		expected_suffix=$(printf '%s\n' \
			20261023110000_memoly_albums \
			20261023120000_album_entry_tombstones_year_uniqueness \
			20261023130000_album_source_operation_receipts \
			20261023150000_album_private_photos)
	fi
	[ "$suffix" = "$expected_suffix" ] || return 1
	MEMOLY_EXPECTED_BASELINE_MIGRATIONS="$baseline_catalog" \
	MEMOLY_EXPECTED_CANDIDATE_MIGRATIONS="$candidate_catalog" \
	MEMOLY_ALBUMS_LEDGER_PHASE="$phase" compose run --rm --no-deps \
		-e "MEMOLY_EXPECTED_BASELINE_MIGRATIONS=$baseline_catalog" \
		-e "MEMOLY_EXPECTED_CANDIDATE_MIGRATIONS=$candidate_catalog" \
		-e "MEMOLY_ALBUMS_LEDGER_PHASE=$phase" backend bun -e "$(cat <<'MEMOLY_ALBUM_MIGRATION_HISTORY_JS'
import { Client } from "pg";
function parse(value) {
  const result = [];
  const seen = new Set();
  for (const line of (value ?? "").trim().split("\n")) {
    const [name, lfChecksum, crlfChecksum, ...extra] = line.split(":");
    if (!name || extra.length || !/^\d+_[a-z0-9_]+$/.test(name) ||
        !/^[0-9a-f]{64}$/.test(lfChecksum ?? "") || !/^[0-9a-f]{64}$/.test(crlfChecksum ?? "") || seen.has(name))
      throw new Error("invalid expected migration catalog");
    seen.add(name);
    result.push({ name, checksums: new Set([lfChecksum, crlfChecksum]) });
  }
  return result;
}
const baseline = parse(process.env.MEMOLY_EXPECTED_BASELINE_MIGRATIONS);
const candidate = parse(process.env.MEMOLY_EXPECTED_CANDIDATE_MIGRATIONS);
const phase = process.env.MEMOLY_ALBUMS_LEDGER_PHASE;
if (baseline.length !== 49 || ![52, 53].includes(candidate.length) ||
    candidate.slice(0, 49).some((row, index) => row.name !== baseline[index].name ||
      ![...row.checksums].some(checksum => baseline[index].checksums.has(checksum))) ||
    !["pre-sql", "complete"].includes(phase)) process.exit(1);
const minimum = phase === "pre-sql" ? 49 : candidate.length;
const client = new Client({ connectionString: process.env.DATABASE_URL });
try {
  await client.connect();
  const { rows } = await client.query("SELECT migration_name,checksum,finished_at,rolled_back_at FROM _prisma_migrations ORDER BY migration_name");
  if (!Array.isArray(rows) || rows.length < minimum || rows.length > candidate.length || rows.some(row => !row.finished_at || row.rolled_back_at))
    throw new Error("invalid album migration ledger state");
  const seen = new Set();
  for (let index = 0; index < rows.length; index++) {
    const row = rows[index];
    const expected = candidate[index];
    if (!expected || typeof row.migration_name !== "string" || typeof row.checksum !== "string" ||
        row.migration_name !== expected.name || !expected.checksums.has(row.checksum) || seen.has(row.migration_name))
      throw new Error("migration ledger is not an exact catalog prefix");
    seen.add(row.migration_name);
  }
  await client.end();
  process.exit(0);
} catch {
  await client.end().catch(() => {});
  process.exit(1);
}
MEMOLY_ALBUM_MIGRATION_HISTORY_JS
)" >/dev/null 2>&1
}

rollback_verify_wishlist_migration_history() {
	local phase=$1 baseline_revision=b4cdbbc49500d0850a64075d1bfba683a9bd22ad
	local baseline_catalog candidate_catalog baseline_count candidate_count
	case "$phase" in pre-sql|complete) ;; *) return 1 ;; esac
	baseline_catalog=$(rollback_migration_catalog_checksums "$baseline_revision") || return 1
	candidate_catalog=$(rollback_migration_catalog_checksums "$MEMOLY_PRODUCT_SHA") || return 1
	baseline_count=$(printf '%s\n' "$baseline_catalog" | awk 'NF { count++ } END { print count+0 }')
	candidate_count=$(printf '%s\n' "$candidate_catalog" | awk 'NF { count++ } END { print count+0 }')
	[ "$baseline_count" = 53 ] && { [ "$candidate_count" = 55 ] || [ "$candidate_count" = 56 ]; } || return 1
	MEMOLY_EXPECTED_BASELINE_MIGRATIONS="$baseline_catalog" \
	MEMOLY_EXPECTED_CANDIDATE_MIGRATIONS="$candidate_catalog" \
	MEMOLY_WISHLIST_LEDGER_PHASE="$phase" compose run --rm --no-deps \
		-e "MEMOLY_EXPECTED_BASELINE_MIGRATIONS=$baseline_catalog" \
		-e "MEMOLY_EXPECTED_CANDIDATE_MIGRATIONS=$candidate_catalog" \
		-e "MEMOLY_WISHLIST_LEDGER_PHASE=$phase" backend bun -e "$(cat <<'MEMOLY_WISHLIST_MIGRATION_HISTORY_JS'
import { Client } from "pg";
function parse(value) {
  const result = [];
  const byName = new Map();
  for (const line of (value ?? "").trim().split("\n")) {
    const [name, lfChecksum, crlfChecksum, ...extra] = line.split(":");
    if (!name || extra.length || !/^\d+_[a-z0-9_]+$/.test(name) ||
        !/^[0-9a-f]{64}$/.test(lfChecksum ?? "") || !/^[0-9a-f]{64}$/.test(crlfChecksum ?? "") || byName.has(name))
      throw new Error("invalid expected migration catalog");
    const row = { name, checksums: new Set([lfChecksum, crlfChecksum]) };
    result.push(row);
    byName.set(name, row);
  }
  return { result, byName };
}
const { result: baseline, byName: baselineByName } = parse(process.env.MEMOLY_EXPECTED_BASELINE_MIGRATIONS);
const { result: candidate, byName: candidateByName } = parse(process.env.MEMOLY_EXPECTED_CANDIDATE_MIGRATIONS);
const phase = process.env.MEMOLY_WISHLIST_LEDGER_PHASE;
const giftName = "20261023120000_gift_wishlist";
const guardName = "20261024120000_gift_photo_recovery_guard";
const childTagsName = "20261024100000_memory_child_tags";
const childCandidate = candidate.length === 56;
if (baseline.length !== 53 || ![55, 56].includes(candidate.length) || !["pre-sql", "complete"].includes(phase) ||
    candidate.some(row => !baselineByName.has(row.name) && row.name !== giftName && row.name !== guardName && row.name !== childTagsName) ||
    [...baselineByName.keys()].some(name => {
      const base = baselineByName.get(name), next = candidateByName.get(name);
      return !next || ![...next.checksums].some(checksum => base.checksums.has(checksum));
    }) || !candidateByName.has(giftName) || !candidateByName.has(guardName) ||
    candidateByName.has(childTagsName) !== childCandidate ||
    candidateByName.get(giftName).name !== giftName || candidateByName.get(guardName).name !== guardName ||
    (childCandidate && candidateByName.get(childTagsName).name !== childTagsName))
  process.exit(1);
const baselineNames = new Set(baselineByName.keys());
const client = new Client({ connectionString: process.env.DATABASE_URL });
try {
  await client.connect();
  const { rows } = await client.query("SELECT migration_name,checksum,finished_at,rolled_back_at FROM _prisma_migrations ORDER BY migration_name");
  if (!Array.isArray(rows) || rows.some(row => !row.finished_at || row.rolled_back_at))
    throw new Error("unfinished or rolled-back wishlist migration");
  const count = rows.length;
  const permittedCount = childCandidate
    ? (phase === "complete" ? [56] : [53, 54, 55, 56])
    : (phase === "complete" ? [55] : [53, 54, 55]);
  if (!permittedCount.includes(count)) throw new Error("wishlist migration count mismatch");
  const includeGift = count >= 54;
  const includeGuard = count >= 55;
  const includeChildTags = childCandidate && count === 56;
  const expectedNames = new Set([...baselineNames, ...(includeGift ? [giftName] : []),
    ...(includeGuard ? [guardName] : []), ...(includeChildTags ? [childTagsName] : [])]);
  if (expectedNames.size !== count) throw new Error("wishlist ledger has an unexpected migration set");
  const seen = new Set();
  for (const row of rows) {
    if (typeof row.migration_name !== "string" || typeof row.checksum !== "string" || seen.has(row.migration_name) ||
        !expectedNames.has(row.migration_name)) throw new Error("wishlist ledger contains an invalid or duplicate migration");
    const expected = candidateByName.get(row.migration_name);
    const base = baselineByName.get(row.migration_name);
    const checksums = base ? base.checksums : expected?.checksums;
    if (!checksums?.has(row.checksum)) throw new Error("wishlist ledger checksum differs from source SQL");
    seen.add(row.migration_name);
  }
  if (seen.size !== expectedNames.size) throw new Error("wishlist ledger is incomplete");
  await client.end();
  process.exit(0);
} catch {
  await client.end().catch(() => {});
  process.exit(1);
}
MEMOLY_WISHLIST_MIGRATION_HISTORY_JS
)" >/dev/null 2>&1
}

rollback_verify_control_migration_history() {
	local phase=$1 baseline_revision=ccd3b911222d00769a099b998d8eef2665acd9d4
	local baseline_catalog candidate_catalog baseline_count candidate_count
	case "$phase" in pre-sql|complete) ;; *) return 1 ;; esac
	baseline_catalog=$(rollback_migration_catalog_checksums "$baseline_revision") || return 1
	candidate_catalog=$(rollback_migration_catalog_checksums "$MEMOLY_PRODUCT_SHA") || return 1
	baseline_count=$(printf '%s\n' "$baseline_catalog" | awk 'NF { count++ } END { print count+0 }')
	candidate_count=$(printf '%s\n' "$candidate_catalog" | awk 'NF { count++ } END { print count+0 }')
	[ "$baseline_count" = 56 ] && [ "$candidate_count" = 57 ] || return 1
	[ "$(printf '%s\n' "$candidate_catalog" | cut -d: -f1 | head -n 56)" = \
		"$(printf '%s\n' "$baseline_catalog" | cut -d: -f1)" ] || return 1
	[ "$(printf '%s\n' "$candidate_catalog" | tail -n 1 | cut -d: -f1)" = 20261025100000_control_observability ] || return 1
	MEMOLY_EXPECTED_BASELINE_MIGRATIONS="$baseline_catalog" \
	MEMOLY_EXPECTED_CANDIDATE_MIGRATIONS="$candidate_catalog" \
	MEMOLY_CONTROL_LEDGER_PHASE="$phase" compose run --rm --no-deps \
		-e "MEMOLY_EXPECTED_BASELINE_MIGRATIONS=$baseline_catalog" \
		-e "MEMOLY_EXPECTED_CANDIDATE_MIGRATIONS=$candidate_catalog" \
		-e "MEMOLY_CONTROL_LEDGER_PHASE=$phase" backend bun -e "$(cat <<'MEMOLY_CONTROL_MIGRATION_HISTORY_JS'
import { Client } from "pg";
function parse(value) {
  const result = [];
  const seen = new Set();
  for (const line of (value ?? "").trim().split("\n")) {
    const [name, lfChecksum, crlfChecksum, ...extra] = line.split(":");
    if (!name || extra.length || !/^\d+_[a-z0-9_]+$/.test(name) ||
        !/^[0-9a-f]{64}$/.test(lfChecksum ?? "") || !/^[0-9a-f]{64}$/.test(crlfChecksum ?? "") || seen.has(name))
      throw new Error("invalid expected migration catalog");
    seen.add(name);
    result.push({ name, checksums: new Set([lfChecksum, crlfChecksum]) });
  }
  return result;
}
const baseline = parse(process.env.MEMOLY_EXPECTED_BASELINE_MIGRATIONS);
const candidate = parse(process.env.MEMOLY_EXPECTED_CANDIDATE_MIGRATIONS);
const phase = process.env.MEMOLY_CONTROL_LEDGER_PHASE;
if (baseline.length !== 56 || candidate.length !== 57 ||
    candidate.slice(0, 56).some((row, index) => row.name !== baseline[index].name ||
      ![...row.checksums].some(checksum => baseline[index].checksums.has(checksum))) ||
    candidate[56]?.name !== "20261025100000_control_observability" ||
    !["pre-sql", "complete"].includes(phase)) process.exit(1);
const client = new Client({ connectionString: process.env.DATABASE_URL });
try {
  await client.connect();
  const { rows } = await client.query("SELECT migration_name,checksum,finished_at,rolled_back_at FROM _prisma_migrations ORDER BY migration_name");
  if (!Array.isArray(rows) || rows.some(row => !row.finished_at || row.rolled_back_at))
    throw new Error("unfinished or rolled-back control migration");
  const count = rows.length;
  if (phase === "complete" ? count !== 57 : ![56, 57].includes(count))
    throw new Error("control migration ledger count mismatch");
  const expected = count === 56 ? baseline : candidate;
  const seen = new Set();
  for (let index = 0; index < rows.length; index++) {
    const row = rows[index];
    const source = expected[index];
    if (!source || row.migration_name !== source.name || !source.checksums.has(row.checksum) || seen.has(row.migration_name))
      throw new Error("control migration ledger differs from exact source catalog");
    seen.add(row.migration_name);
  }
  await client.end();
  process.exit(0);
} catch {
  await client.end().catch(() => {});
  process.exit(1);
}
MEMOLY_CONTROL_MIGRATION_HISTORY_JS
)" >/dev/null 2>&1
}

rollback_verify_max_video_migration_history() {
	local phase=$1 baseline_revision baseline_count candidate_count candidate_catalog baseline_catalog migration_state profile
	case "$phase" in pre-sql|complete) ;; *) return 1 ;; esac
	candidate_catalog=$(rollback_migration_catalog_checksums "$MEMOLY_PRODUCT_SHA") || return 1
	candidate_count=$(printf '%s\n' "$candidate_catalog" | awk 'NF { count++ } END { print count+0 }')
	case "$candidate_count" in
		59)
			profile=legacy59
			baseline_revision=ccd3b911222d00769a099b998d8eef2665acd9d4
			baseline_count=56
			[ "$(printf '%s\n' "$candidate_catalog" | tail -n 3 | cut -d: -f1)" = "$(printf '%s\n' \
				20261025100000_control_observability \
				20261025110000_max_multivideo_references \
				20261025120000_max_video_legacy_retention)" ] || return 1 ;;
		62)
			profile=lifecycle62
			baseline_revision=d2999cca6e4e5980cc2277de7453440353f5b392
			baseline_count=59
			[ "$(printf '%s\n' "$candidate_catalog" | tail -n 3 | cut -d: -f1)" = "$(printf '%s\n' \
				20261025160000_control_user_lifecycle \
				20261025170000_control_durable_purge \
				20261025180000_control_purge_fences)" ] || return 1 ;;
		63)
			profile=notifications63
			baseline_revision=aa4e9bc818392bc067ba862017c63a0d2d35495b
			baseline_count=62
			[ "$(printf '%s\n' "$candidate_catalog" | tail -n 1 | cut -d: -f1)" = 20261027210000_max_bot_stopped ] || return 1 ;;
		*) return 1 ;;
	esac
	baseline_catalog=$(rollback_migration_catalog_checksums "$baseline_revision") || return 1
	[ "$(printf '%s\n' "$baseline_catalog" | awk 'NF { count++ } END { print count+0 }')" = "$baseline_count" ] || return 1
	[ "$(printf '%s\n' "$candidate_catalog" | cut -d: -f1 | head -n "$baseline_count")" = \
		"$(printf '%s\n' "$baseline_catalog" | cut -d: -f1)" ] || return 1
	migration_state=$(MEMOLY_EXPECTED_BASELINE_MIGRATIONS="$baseline_catalog" \
	MEMOLY_EXPECTED_CANDIDATE_MIGRATIONS="$candidate_catalog" \
	MEMOLY_MAX_VIDEO_LEDGER_PHASE="$phase" \
	MEMOLY_MAX_VIDEO_LEDGER_PROFILE="$profile" \
	compose run --rm --no-deps -e "MEMOLY_EXPECTED_BASELINE_MIGRATIONS=$baseline_catalog" \
		-e "MEMOLY_EXPECTED_CANDIDATE_MIGRATIONS=$candidate_catalog" \
		-e "MEMOLY_MAX_VIDEO_LEDGER_PHASE=$phase" \
		-e "MEMOLY_MAX_VIDEO_LEDGER_PROFILE=$profile" \
		backend bun -e "$(cat <<'MEMOLY_MAX_VIDEO_MIGRATION_HISTORY_JS'
import { Client } from "pg";
function parse(value) {
  const result = [];
  for (const line of (value ?? "").trim().split("\n")) {
    const [name, lfChecksum, crlfChecksum, ...extra] = line.split(":");
    if (!name || extra.length || !/^\d+_[a-z0-9_]+$/.test(name) ||
        !/^[0-9a-f]{64}$/.test(lfChecksum ?? "") || !/^[0-9a-f]{64}$/.test(crlfChecksum ?? "") ||
        result.some(row => row.name === name)) throw new Error("invalid expected migration catalog");
    result.push({ name, checksums: new Set([lfChecksum, crlfChecksum]) });
  }
  return result;
}
const baseline = parse(process.env.MEMOLY_EXPECTED_BASELINE_MIGRATIONS);
const candidate = parse(process.env.MEMOLY_EXPECTED_CANDIDATE_MIGRATIONS);
const phase = process.env.MEMOLY_MAX_VIDEO_LEDGER_PHASE;
const profile = process.env.MEMOLY_MAX_VIDEO_LEDGER_PROFILE;
const legacy = [["20261025100000_control_observability", "479632ba94f73de699a0e6d70170b6de134b62343536a1480e1e80bb5eb6c557"], ["20261025110000_max_multivideo_references", "9e505de99d8e7a65b9c5652ebd213d20f93c845ae9ebf6615d6d35d460fcdb90"], ["20261025120000_max_video_legacy_retention", "7de7987b54a79e13fde70a1604ebc41f19fc49ac953bfd48f03a90353cfca1f0"]];
const lifecycle = [["20261025160000_control_user_lifecycle", "910ee6aeda44457ae611a69994cd7f11eb6c1e0936ac33874cdcb8bd59f5df57"], ["20261025170000_control_durable_purge", "f9ff69a061afefeceaeda618c4aeaf424563b2fed850d6e17808e23554b2fa8d"], ["20261025180000_control_purge_fences", "eee2bddedbd167b1de111b16e8c0a75e054c9cf9c555752d73b8f02e3f2c3655"]];
const notifications = [["20261027210000_max_bot_stopped", "f394dc4d1a981756729478576352efdbae1e955357d97be65fe95802782274b5"]];
const expectedBaseline = profile === "legacy59" ? 56 : profile === "lifecycle62" ? 59 : profile === "notifications63" ? 62 : -1;
const expectedCount = profile === "legacy59" ? 59 : profile === "lifecycle62" ? 62 : profile === "notifications63" ? 63 : -1;
const expectedSuffix = profile === "legacy59" ? legacy : profile === "lifecycle62" ? lifecycle : profile === "notifications63" ? notifications : [];
if (baseline.length !== expectedBaseline || candidate.length !== expectedCount || expectedCount < 0 ||
    !["pre-sql", "complete"].includes(phase) ||
    candidate.slice(0, expectedBaseline).some((row, index) => row.name !== baseline[index].name ||
      ![...row.checksums].some(checksum => baseline[index].checksums.has(checksum))) ||
    expectedSuffix.some(([name, checksum], index) => candidate[expectedBaseline + index]?.name !== name || !candidate[expectedBaseline + index].checksums.has(checksum))) process.exit(1);
const client = new Client({ connectionString: process.env.DATABASE_URL });
try {
  await client.connect();
  const { rows } = await client.query("SELECT migration_name,checksum,finished_at,rolled_back_at FROM _prisma_migrations ORDER BY migration_name");
  if (!Array.isArray(rows) || rows.some(row => !row.finished_at || row.rolled_back_at)) throw new Error("unfinished or rolled-back MAX video migration");
  const count = rows.length;
  const minimum = expectedBaseline;
  if (phase === "complete" ? count !== expectedCount : count < minimum || count > expectedCount)
    throw new Error("MAX video migration ledger count mismatch");
  const expected = candidate.slice(0, count);
  if (rows.some((row, index) => row.migration_name !== expected[index]?.name || !expected[index].checksums.has(row.checksum)))
    throw new Error("MAX video migration ledger is not an exact reviewed prefix");
  const schema = await client.query(`SELECT
    to_regclass('public.max_video_legacy_retention') IS NOT NULL AS retention,
    to_regclass('public.control_family_deletions') IS NOT NULL AS family_deletions,
    to_regclass('public.control_storage_deletes') IS NOT NULL AS storage_deletes,
    EXISTS (SELECT 1 FROM pg_trigger WHERE tgname='max_sources_control_no_redacted_replay' AND NOT tgisinternal) AS purge_fences,
    EXISTS (SELECT 1 FROM pg_enum e JOIN pg_type t ON t.oid=e.enumtypid WHERE t.typname='max_inbox_event_kind' AND e.enumlabel='bot_stopped') AS bot_stopped`);
  const state = schema.rows[0];
  const lifecycleProfile = profile === "lifecycle62" || profile === "notifications63";
  if (typeof state?.retention !== "boolean" || state.retention !== (lifecycleProfile ? count >= 59 : count === 59) ||
      typeof state.family_deletions !== "boolean" || state.family_deletions !== (lifecycleProfile && count >= 60) ||
      typeof state.storage_deletes !== "boolean" || state.storage_deletes !== (lifecycleProfile && count >= 61) ||
      typeof state.purge_fences !== "boolean" || state.purge_fences !== (lifecycleProfile && count >= 62) ||
      typeof state.bot_stopped !== "boolean" || state.bot_stopped !== (profile === "notifications63" && count === 63))
    throw new Error("MAX video or Control lifecycle schema disagrees with the exact migration prefix");
  await client.end();
  process.stdout.write(count >= 59 ? "present\n" : "absent\n");
} catch {
  await client.end().catch(() => {});
  process.exit(1);
}
MEMOLY_MAX_VIDEO_MIGRATION_HISTORY_JS
)" 2>/dev/null) || return 1
	case "$migration_state" in absent|present) printf '%s\n' "$migration_state" ;; *) return 1 ;; esac
}
rollback_verify_max_video_recovery_readiness() {
	local image_id image_revision
	image_id=$(docker image inspect --format '{{.Id}}' "memoly-backend:$MEMOLY_PRODUCT_SHA") ||
		die 'MAX video recovery candidate backend image is unavailable'
	[[ "$image_id" =~ ^sha256:[0-9a-f]{64}$ ]] || die 'MAX video recovery candidate backend image ID is invalid'
	image_revision=$(docker image inspect --format '{{index .Config.Labels "org.opencontainers.image.revision"}}' "memoly-backend:$MEMOLY_PRODUCT_SHA") ||
		die 'cannot inspect MAX video recovery candidate backend image revision'
	[ "$image_revision" = "$MEMOLY_PRODUCT_SHA" ] || die 'MAX video recovery candidate backend image revision does not match the current release SHA'
	MEMOLY_BACKEND_IMAGE_TAG="$MEMOLY_PRODUCT_SHA" \
	compose run --rm --no-deps backend bun -e 'import { Client } from "pg"; const client=new Client({connectionString:process.env.DATABASE_URL}); try { await client.connect(); const schema=await client.query("SELECT to_regclass('\''public.control_family_deletions'\'') IS NOT NULL AS present"); if (typeof schema.rows[0]?.present !== "boolean") throw new Error(); const query=schema.rows[0].present ? "SELECT count(*)::integer AS count FROM media_assets asset WHERE asset.media_kind = '\''video'\'' AND asset.legacy_video_retained_at IS NOT NULL AND asset.deleted_at IS NOT NULL AND asset.storage_deleted_at IS NULL AND NOT EXISTS (SELECT 1 FROM control_family_deletions deletion JOIN families family ON family.id=deletion.family_id WHERE deletion.family_id=asset.family_id AND family.status <> '\''active'\''::family_status)" : "SELECT count(*)::integer AS count FROM media_assets WHERE media_kind = '\''video'\'' AND legacy_video_retained_at IS NOT NULL AND deleted_at IS NOT NULL AND storage_deleted_at IS NULL"; const result=await client.query(query); await client.end(); if (result.rows[0]?.count !== 0) process.exit(1); } catch { await client.end().catch(()=>{}); process.exit(1); }' >/dev/null 2>&1 ||
		die 'MAX video rollback is unsafe while held legacy assets are already tombstoned for physical cleanup'
	MEMOLY_BACKEND_IMAGE_TAG="$MEMOLY_PRODUCT_SHA" \
	compose run --rm --no-deps backend bun scripts/migrate-max-legacy-videos.ts --recover-all >/dev/null 2>&1 ||
		die 'MAX video recovery readiness failed; old services were not promoted'
}

rollback_apply_max_video_recovery() {
	local migration_state status
	migration_state=$(rollback_verify_max_video_migration_history complete) ||
		die 'MAX video recovery requires the exact completed migration history'
	[ "$migration_state" = present ] || return 0
	rollback_verify_max_video_recovery_readiness
	stop_all_application_writers
	rollback_verify_max_video_recovery_readiness
	if MEMOLY_BACKEND_IMAGE_TAG="$MEMOLY_PRODUCT_SHA" \
		compose run --rm --no-deps backend bun scripts/migrate-max-legacy-videos.ts --recover-all --apply >/dev/null 2>&1; then
		:
	else
		status=$?
		printf 'ERROR: MAX video metadata recovery command failed (exit %s); trying to restore the current candidate services.\n' "$status" >&2
		if ! MEMOLY_BACKEND_IMAGE_TAG="$MEMOLY_PRODUCT_SHA" compose up -d --no-deps --force-recreate backend worker scheduler; then
			printf 'ERROR: current candidate services could not be restored; application writers remain stopped.\n' >&2
		else
			MEMOLY_BACKEND_IMAGE_TAG="$MEMOLY_PRODUCT_SHA" readiness ||
				printf 'ERROR: current candidate services did not pass readiness after recovery refusal.\n' >&2
		fi
		return "$status"
	fi
	MEMOLY_BACKEND_IMAGE_TAG="$MEMOLY_PRODUCT_SHA" \
	compose run --rm --no-deps backend bun -e 'import { Client } from "pg"; const client=new Client({connectionString:process.env.DATABASE_URL}); try { await client.connect(); const result=await client.query("SELECT count(*)::integer AS active FROM max_video_legacy_retention retention WHERE recovered_at IS NULL AND NOT EXISTS (SELECT 1 FROM control_family_deletions deletion JOIN families family ON family.id=deletion.family_id WHERE deletion.family_id=retention.family_id AND family.status <> '\''active'\''::family_status)"); await client.end(); if (result.rows[0]?.active !== 0) process.exit(1); } catch { await client.end().catch(()=>{}); process.exit(1); }' >/dev/null 2>&1 ||
		die 'MAX video recovery left unhandled ledger references; old services were not promoted'
	rollback_verify_max_video_recovery_readiness
}

rollback_migration_catalog_checksums() {
	local revision=$1 path name lf_checksum crlf_checksum records='' count=0
	local -a migration_paths=()
	require_command perl
	mapfile -t migration_paths < <(git -c "safe.directory=$APP_ROOT" -C "$APP_ROOT" \
		ls-tree -r --name-only "$revision" -- backend/prisma/migrations/ |
		grep -E '/migration\.sql$' | LC_ALL=C sort)
	[ "${#migration_paths[@]}" -gt 0 ] || return 1
	for path in "${migration_paths[@]}"; do
		name=${path#backend/prisma/migrations/}
		name=${name%/migration.sql}
		lf_checksum=$(git -c "safe.directory=$APP_ROOT" -C "$APP_ROOT" show "$revision:$path" | perl -pe 's/\r?\n/\n/g' | sha256sum | awk '{print $1}') || return 1
		crlf_checksum=$(git -c "safe.directory=$APP_ROOT" -C "$APP_ROOT" show "$revision:$path" | perl -pe 's/\r?\n/\n/g; s/\n/\r\n/g' | sha256sum | awk '{print $1}') || return 1
		[[ "$lf_checksum" =~ ^[0-9a-f]{64}$ && "$crlf_checksum" =~ ^[0-9a-f]{64}$ ]] || return 1
		records+="$name:$lf_checksum:$crlf_checksum"$'\n'
		count=$((count + 1))
	done
	[ "$count" -gt 0 ] || return 1
	printf '%s' "$records"
}

require_accepted_ui_target() {
	local target=$1 accepted_ui_v4=afdb408f8bbf22b564c86bb8d33a83261f55cc48
	git -c "safe.directory=$APP_ROOT" -C "$APP_ROOT" cat-file -e "$target^{commit}" 2>/dev/null ||
		die 'UI rollback target is unavailable; use a compatible v4 forward fix'
	git -c "safe.directory=$APP_ROOT" -C "$APP_ROOT" merge-base --is-ancestor "$accepted_ui_v4" "$target" ||
		die 'UI rollback target predates accepted v4; UI downgrade is forbidden, use a compatible v4 forward fix'
}

rollback_auth_gate_for_verified_pair() {
	local legacy_target=e383d79269a3595f4c6cabedf167335aea042cf3
	local candidate_target=3fce2739205da927b95eb3379b1d066b61282965
	local accepted_v4_target=4b4edc0992803b84c919aadb835e8d2e21095c51
	local healthy_target=33a0054c3c71372aa5509ee8ebfa4578ad512ea1
	local max_video_backend_target=$MAX_VIDEO_RECOVERY_BACKEND_SHA
	local max_video_webapp_target=$MAX_VIDEO_RECOVERY_WEBAPP_SHA
	local new_comments_runtime=9afbb1656016effbac74a367b23a7608494b7834e8091f375d20fea858e4c468
	local com_ux_runtime=ae2c05a046080f4ea72c2ca70db131eaa866c05bf5444e50070f92273f7b0f87
	local feed_photo_runtime=9c848684f56ce26f57af81136d1dfc351d4a1c52776dcfc41d1291e8e46a6fda
	local target=${PREVIOUS_BACKEND_IMAGE_TAG:-} gate
	case "$target:${PREVIOUS_WEBAPP_IMAGE_TAG:-}" in
		"$legacy_target:$legacy_target")
			gate=true
			;;
		"$candidate_target:$candidate_target")
			gate=false
			;;
		"$accepted_v4_target:$accepted_v4_target")
		gate=false
			;;
		"$healthy_target:$healthy_target")
		gate=false
			;;
		"$max_video_backend_target:$max_video_webapp_target") gate=false ;;
		"$S3_RECOVERY_SHA:$S3_RECOVERY_SHA") gate=false ;;
		"$PHOTO_BOOK_RECOVERY_SHA:$PHOTO_BOOK_RECOVERY_SHA") gate=false ;;
		"$MONTH_PHOTO_RECOVERY_SHA:$MONTH_PHOTO_RECOVERY_SHA") gate=false ;;
		*) die 'rollback target pair has no verified runtime compatibility attestation' ;;
	esac
	[[ "${MEMOLY_PRODUCT_SHA:-}" =~ ^[0-9a-f]{40}$ ]] || die 'rollback source SHA is unknown'
	[ "$(git -c "safe.directory=$APP_ROOT" -C "$APP_ROOT" rev-parse HEAD)" = "$MEMOLY_PRODUCT_SHA" ] ||
		die 'rollback source differs from the checked-out release'
	git -c "safe.directory=$APP_ROOT" -C "$APP_ROOT" merge-base --is-ancestor "$target" "$MEMOLY_PRODUCT_SHA" ||
		die 'rollback source is outside the exact target release lineage'
	git -c "safe.directory=$APP_ROOT" -C "$APP_ROOT" merge-base --is-ancestor "${PREVIOUS_WEBAPP_IMAGE_TAG}" "$MEMOLY_PRODUCT_SHA" ||
		die 'rollback source is outside the exact webapp target release lineage'
	rollback_source_compatibility_profile "$MEMOLY_PRODUCT_SHA" "$target" >/dev/null ||
		die 'application runtime differs from the verified rollback source'
	printf '%s\n' "$gate"
}

verify_application_rollback() {
	local migration_phase=${1:-complete}
	case "$migration_phase" in complete|pre-sql) ;; *) die 'unknown application rollback verification phase' ;; esac
	(
	[ ! -e "$FORWARD_MARKER" ] && [ ! -L "$FORWARD_MARKER" ] || die 'B2 forward-only release is unfinished; rollback is forbidden'
	[ ! -e "$MM0_FORWARD_MARKER" ] && [ ! -L "$MM0_FORWARD_MARKER" ] ||
		die 'FORWARD_FIX_REQUIRED: MM0 migration may have applied; rollback is forbidden'
	validate_rollback_file
	# shellcheck disable=SC1090
	set -a
	. "$ROLLBACK_ENV"
	set +a
	[ "${MEMOLY_DB_ROLLBACK_ALLOWED:-false}" = false ] || die "database rollback is forbidden"
	[ -n "${PREVIOUS_BACKEND_IMAGE_TAG:-}" ] || die "previous backend image tag is missing"
	[ -n "${PREVIOUS_WEBAPP_IMAGE_TAG:-}" ] || die "previous webapp image tag is missing"
	git -c "safe.directory=$APP_ROOT" -C "$APP_ROOT" merge-base --is-ancestor \
		"$B2_RUNTIME_SHA" "$PREVIOUS_BACKEND_IMAGE_TAG" || die 'rollback target predates the B2 membership runtime; use a compatible forward fix'
	if ! git -c "safe.directory=$APP_ROOT" -C "$APP_ROOT" merge-base --is-ancestor "$MM0_RUNTIME_SHA" "$PREVIOUS_BACKEND_IMAGE_TAG"; then
		die 'FORWARD_FIX_REQUIRED: rollback target predates the MM0 runtime and cannot publish against this database'
	fi
	# Exact targets are independently measured; source trees are pinned by content
	# so squash commits do not need to retain unreachable producer objects.
	local legacy_target=e383d79269a3595f4c6cabedf167335aea042cf3
	local candidate_target=3fce2739205da927b95eb3379b1d066b61282965
	local accepted_v4_target=4b4edc0992803b84c919aadb835e8d2e21095c51
	local healthy_target=33a0054c3c71372aa5509ee8ebfa4578ad512ea1
	local max_video_backend_target=$MAX_VIDEO_RECOVERY_BACKEND_SHA
	local max_video_webapp_target=$MAX_VIDEO_RECOVERY_WEBAPP_SHA
	local new_comments_runtime=9afbb1656016effbac74a367b23a7608494b7834e8091f375d20fea858e4c468
	local com_ux_runtime=ae2c05a046080f4ea72c2ca70db131eaa866c05bf5444e50070f92273f7b0f87
	local feed_photo_runtime=9c848684f56ce26f57af81136d1dfc351d4a1c52776dcfc41d1291e8e46a6fda
	local target target_runtime_revision expected_target_runtime expected_backend_target_runtime= profile=candidate
	case "$PREVIOUS_BACKEND_IMAGE_TAG:$PREVIOUS_WEBAPP_IMAGE_TAG" in
		"$legacy_target:$legacy_target")
			target=$legacy_target
			expected_target_runtime=b12190f9bd6e568b544d89d4c4beec8198ad7626b03bdd9164cf76890d440a4e
			;;
		"$candidate_target:$candidate_target")
			target=$candidate_target
			expected_target_runtime=3d021aa1eb5160c8022ad5da3189ee30d6738bcb967f752458bef38145509857
			;;
		"$accepted_v4_target:$accepted_v4_target")
			target=$accepted_v4_target
			expected_target_runtime=5a8c7cfe1839c8ed44434f80ddf7a83e1e9f6c43154a249f3b214ca3d25b5e02
			profile=comments
			;;
		"$healthy_target:$healthy_target")
			target=$healthy_target
			expected_target_runtime=$com_ux_runtime
			profile=comments
			;;
		"$max_video_backend_target:$max_video_webapp_target")
			target=$max_video_backend_target
			target_runtime_revision=$max_video_webapp_target
			expected_backend_target_runtime=$MAX_VIDEO_RECOVERY_RUNTIME_FINGERPRINT
			expected_target_runtime=$MAX_VIDEO_RECOVERY_RUNTIME_FINGERPRINT
			profile=max-video
			;;
		"$S3_RECOVERY_SHA:$S3_RECOVERY_SHA")
			target=$S3_RECOVERY_SHA
			expected_target_runtime=$S3_RECOVERY_RUNTIME_FINGERPRINT
			profile=s3
			;;
		"$PHOTO_BOOK_RECOVERY_SHA:$PHOTO_BOOK_RECOVERY_SHA")
			[ -n "$PHOTO_BOOK_RECOVERY_SHA" ] && [ -n "$PHOTO_BOOK_RECOVERY_BACKEND_IMAGE_ID" ] &&
			[ -n "$PHOTO_BOOK_RECOVERY_WEBAPP_IMAGE_ID" ] && [ -n "$PHOTO_BOOK_RECOVERY_RUNTIME_FINGERPRINT" ] &&
			[ -n "$PHOTO_BOOK_EXECUTABLE_FINGERPRINT" ] || die 'photo-book recovery artifact pins are not measured'
			target=$PHOTO_BOOK_RECOVERY_SHA
			expected_backend_target_runtime=$PHOTO_BOOK_RECOVERY_RUNTIME_FINGERPRINT
			expected_target_runtime=$PHOTO_BOOK_RECOVERY_RUNTIME_FINGERPRINT
			profile=s3-album-month-photos
			;;
		"$MONTH_PHOTO_RECOVERY_SHA:$MONTH_PHOTO_RECOVERY_SHA")
			[ -n "$MONTH_PHOTO_RECOVERY_SHA" ] && [ -n "$MONTH_PHOTO_RECOVERY_BACKEND_IMAGE_ID" ] &&
			[ -n "$MONTH_PHOTO_RECOVERY_WEBAPP_IMAGE_ID" ] && [ -n "$MONTH_PHOTO_RECOVERY_RUNTIME_FINGERPRINT" ] &&
			[ -n "$MONTH_PHOTO_EXECUTABLE_FINGERPRINT" ] || die 'month-photo recovery artifact pins are not measured'
			target=$MONTH_PHOTO_RECOVERY_SHA
			expected_backend_target_runtime=$MONTH_PHOTO_RECOVERY_RUNTIME_FINGERPRINT
			expected_target_runtime=$MONTH_PHOTO_RECOVERY_RUNTIME_FINGERPRINT
			profile=s3-album-month-photos
			;;
		*) die 'rollback target pair has no verified runtime compatibility attestation' ;;
	esac
	[[ "$MEMOLY_PRODUCT_SHA" =~ ^[0-9a-f]{40}$ ]] || die 'rollback source SHA is unknown'
	: "${target_runtime_revision:=$target}"
	for revision in "$target" "$target_runtime_revision" "$MEMOLY_PRODUCT_SHA"; do
		git -c "safe.directory=$APP_ROOT" -C "$APP_ROOT" cat-file -e "$revision^{commit}" 2>/dev/null ||
			die 'rollback compatibility revision is unavailable'
	done
	[ "$(git -c "safe.directory=$APP_ROOT" -C "$APP_ROOT" rev-parse HEAD)" = "$MEMOLY_PRODUCT_SHA" ] ||
		die 'rollback source differs from the checked-out release'
	git -c "safe.directory=$APP_ROOT" -C "$APP_ROOT" merge-base --is-ancestor "$target" "$MEMOLY_PRODUCT_SHA" ||
		die 'rollback source is outside the exact target release lineage'
	git -c "safe.directory=$APP_ROOT" -C "$APP_ROOT" merge-base --is-ancestor "$target_runtime_revision" "$MEMOLY_PRODUCT_SHA" ||
		die 'rollback source is outside the exact webapp target release lineage'
	local source_status
	source_status=$(git -c "safe.directory=$APP_ROOT" -C "$APP_ROOT" status --porcelain) || die 'cannot inspect rollback source checkout'
	[ -z "$source_status" ] ||
		die 'rollback source checkout is not clean'
	# Compatibility may inspect the effective Compose environment, so initialize
	# the candidate's immutable image context and protected secrets first.
	MEMOLY_BACKEND_IMAGE_TAG=$MEMOLY_PRODUCT_SHA
	MEMOLY_WEBAPP_IMAGE_TAG=$MEMOLY_PRODUCT_SHA
	export MEMOLY_BACKEND_IMAGE_TAG MEMOLY_WEBAPP_IMAGE_TAG
	load_runtime_secrets
	local target_runtime
	profile=$(rollback_source_compatibility_profile "$MEMOLY_PRODUCT_SHA" "$target") ||
		die 'application runtime differs from the verified rollback source'
	if [ -n "$expected_backend_target_runtime" ]; then
		local backend_target_runtime
		backend_target_runtime=$(rollback_runtime_fingerprint "$target") || die 'cannot fingerprint rollback backend target runtime'
		[ "$backend_target_runtime" = "$expected_backend_target_runtime" ] ||
			die 'rollback backend target runtime differs from the verified compatibility target'
	fi
	target_runtime=$(rollback_runtime_fingerprint "$target_runtime_revision") || die 'cannot fingerprint rollback target runtime'
	[ "$target_runtime" = "$expected_target_runtime" ] || die 'rollback target runtime differs from the verified compatibility target'
	if [ "$profile" = control ] || [ "$profile" = max-video ] || [ "$profile" = max-video-retirement ] || [ "$profile" = s3 ] || [ "$profile" = s3-album-social ] || [ "$profile" = s3-album-month-photos ]; then
		git -c "safe.directory=$APP_ROOT" -C "$APP_ROOT" diff --quiet "$target" "$MEMOLY_PRODUCT_SHA" -- \
			backend/Dockerfile bunfig.toml \
			deploy/selectel/Dockerfile.webapp deploy/selectel/Caddyfile.edge.template deploy/selectel/in-place-file.sh ||
			die 'control rollback schema, dependencies or unrelated service configuration are incompatible'
		if [ "$profile" = control ]; then
			rollback_control_host_inputs_match "$MEMOLY_PRODUCT_SHA" ||
				die 'control rollback host inputs differ from the exact reviewed blobs'
		elif [ "$profile" = max-video-retirement ]; then
			rollback_max_video_retirement_host_inputs_match "$MEMOLY_PRODUCT_SHA" ||
				die 'MAX video retirement rollback requires the exact filesystem-backed host inputs'
		elif [ "$profile" = s3-album-social ]; then
			rollback_s3_host_inputs_match "$MEMOLY_PRODUCT_SHA" || die 'S3 album social recovery requires the exact S3-backed host inputs'
		elif [ "$profile" = s3-album-month-photos ]; then
			local installer=$MONTH_PHOTO_RELEASE_INSTALLER_BLOB
			if [ "$target" = "$PHOTO_BOOK_RECOVERY_SHA" ]; then installer=$PHOTO_BOOK_RELEASE_INSTALLER_BLOB; fi
			rollback_s3_host_inputs_match "$MEMOLY_PRODUCT_SHA" "$installer" || die 'S3 month-photo recovery requires the exact S3-backed host inputs'
		elif [ "$profile" = s3 ]; then
			[ "$migration_phase" = complete ] || die 'S3 recovery requires the exact completed migration catalog'
			rollback_s3_host_inputs_match "$MEMOLY_PRODUCT_SHA" || die 'S3 recovery requires the exact S3-backed host inputs'
		else
			rollback_max_video_host_inputs_match "$MEMOLY_PRODUCT_SHA" ||
				die 'MAX video rollback installer and host inputs differ from the exact reviewed blobs'
		fi
		rollback_control_installed_inputs_match ||
			die 'control rollback requires the exact protected installed sampler, systemd units and snapshot'
	elif [ "$profile" = comments ] || [ "$profile" = albums ] || [ "$profile" = wishlist ]; then
		git -c "safe.directory=$APP_ROOT" -C "$APP_ROOT" diff --quiet "$target" "$MEMOLY_PRODUCT_SHA" -- \
			backend/Dockerfile bunfig.toml \
			deploy/selectel/compose.yml.template deploy/selectel/Dockerfile.webapp \
			deploy/selectel/Caddyfile.edge.template deploy/selectel/Caddyfile.static.template deploy/selectel/in-place-file.sh ||
			die 'rollback schema, dependencies or service configuration are incompatible'
	else
		git -c "safe.directory=$APP_ROOT" -C "$APP_ROOT" diff --quiet "$target" "$MEMOLY_PRODUCT_SHA" -- \
			backend/prisma backend/Dockerfile backend/package.json packages/contracts bun.lock bunfig.toml \
			deploy/selectel/compose.yml.template deploy/selectel/Dockerfile.webapp \
			deploy/selectel/Caddyfile.edge.template deploy/selectel/Caddyfile.static.template deploy/selectel/in-place-file.sh ||
			die 'rollback schema, dependencies or service configuration are incompatible'
	fi
	export MEMOLY_BACKEND_IMAGE_TAG="$PREVIOUS_BACKEND_IMAGE_TAG"
	export MEMOLY_WEBAPP_IMAGE_TAG="$PREVIOUS_WEBAPP_IMAGE_TAG"
	case "$MEMOLY_BACKEND_IMAGE_TAG $MEMOLY_WEBAPP_IMAGE_TAG" in
		*__SET_*|*latest*) die "rollback tags must be immutable, not placeholders or latest" ;;
	esac
	validate_inputs rollback
	local expected_backend_id expected_webapp_id
	case "$target" in
		"$legacy_target")
			expected_backend_id=sha256:0f461127ce0c7a6438a0fd36b91a1c5252c3f3b35adaf72162f476f1142e93c9
			expected_webapp_id=sha256:3bc840c248da2c13d93f7d307c2f52e1104af43d49bf0bad9c00d11377cc236a
			;;
		"$candidate_target")
			expected_backend_id=sha256:d8fada3265507cc8ee1ae76b83bf851187aaad19c126b3f4fec4cead92c9106c
			expected_webapp_id=sha256:9a31bb3f071ae2f11654671fce4a262a37fb4a039e7d7f3c422ed824a7787a66
			;;
		"$accepted_v4_target")
		expected_backend_id=sha256:400f49886253aeb1d23d3688de5d5cce20fba3b4b1c20a82a9d6453ecb7d2bdc
			expected_webapp_id=sha256:70682430fd480dfddb3d3df0431665ea71d8018c0a0993993b8ffb6360baadf9
			;;
		"$healthy_target")
			expected_backend_id=sha256:50ef108db452f8da24a159161edb0510ed3fe5612275ac701bf883327315dfd9
			expected_webapp_id=sha256:63be673e1a57af5faaeafa6b3d3136314808b8826640873f5cafa4f4f9bebe74
			;;
		"$max_video_backend_target")
			expected_backend_id=$MAX_VIDEO_RECOVERY_BACKEND_IMAGE_ID
			expected_webapp_id=$MAX_VIDEO_RECOVERY_WEBAPP_IMAGE_ID
			;;
		"$S3_RECOVERY_SHA")
			expected_backend_id=$S3_RECOVERY_BACKEND_IMAGE_ID
			expected_webapp_id=$S3_RECOVERY_WEBAPP_IMAGE_ID
			;;
		"$PHOTO_BOOK_RECOVERY_SHA")
			expected_backend_id=$PHOTO_BOOK_RECOVERY_BACKEND_IMAGE_ID
			expected_webapp_id=$PHOTO_BOOK_RECOVERY_WEBAPP_IMAGE_ID
			;;
		"$MONTH_PHOTO_RECOVERY_SHA")
			expected_backend_id=$MONTH_PHOTO_RECOVERY_BACKEND_IMAGE_ID
			expected_webapp_id=$MONTH_PHOTO_RECOVERY_WEBAPP_IMAGE_ID
			;;
	esac
	[ "$(docker image inspect --format '{{.Id}}' "memoly-backend:$target")" = "$expected_backend_id" ] ||
		die 'rollback backend image differs from the verified production artifact'
	[ "$(docker image inspect --format '{{.Id}}' "memoly-webapp:$PREVIOUS_WEBAPP_IMAGE_TAG")" = "$expected_webapp_id" ] ||
		die 'rollback webapp image differs from the verified production artifact'
	[ "$(docker image inspect --format '{{index .Config.Labels "org.opencontainers.image.revision"}}' "memoly-backend:$PREVIOUS_BACKEND_IMAGE_TAG")" = "$PREVIOUS_BACKEND_IMAGE_TAG" ] ||
		die 'rollback backend image revision label mismatch'
	[ "$(docker image inspect --format '{{index .Config.Labels "org.opencontainers.image.revision"}}' "memoly-webapp:$PREVIOUS_WEBAPP_IMAGE_TAG")" = "$PREVIOUS_WEBAPP_IMAGE_TAG" ] ||
		die 'rollback webapp image revision label mismatch'
	configuration_backup_dir >/dev/null || die 'rollback configuration artifacts are unavailable'
	if { [ "$profile" = albums ] || [ "$profile" = wishlist ] || [ "$profile" = control ] || [ "$profile" = max-video ] || [ "$profile" = max-video-retirement ] || [ "$profile" = s3-album-social ] || [ "$profile" = s3-album-month-photos ]; } && [ "$migration_phase" = pre-sql ]; then
		# The exact prefix ledger check below is the pre-SQL migration gate. Prisma
		# migrate status intentionally reports a pending reviewed additive suffix.
		:
	else
		migration_status >/dev/null 2>&1 || die 'rollback target cannot confirm completed migrations'
	fi
	# Both capabilities are proven by the current -> old -> current PostgreSQL probe.
	# Missing tables, unknown result types, unfinished migrations and read errors fail closed.
	compose run --rm --no-deps backend bun -e 'import { Client } from "pg"; const client = new Client({ connectionString: process.env.DATABASE_URL }); try { await client.connect(); const result = await client.query("SELECT EXISTS (SELECT 1 FROM families WHERE unread_tracking_activated_at IS NOT NULL) AS unread, EXISTS (SELECT 1 FROM family_members m JOIN families f ON f.id = m.family_id WHERE m.revoked_at IS NULL AND f.status = '\''active'\'' GROUP BY m.user_id HAVING COUNT(*) > 1) AS multiple, EXISTS (SELECT 1 FROM _prisma_migrations WHERE finished_at IS NULL AND rolled_back_at IS NULL) AS unfinished"); const state=result.rows[0]; const capabilities={unread:true,multiple:true}; const valid=state && typeof state.unread==="boolean" && typeof state.multiple==="boolean" && typeof state.unfinished==="boolean" && !state.unfinished && (!state.unread || capabilities.unread) && (!state.multiple || capabilities.multiple); await client.end(); process.exit(valid ? 0 : 1) } catch { await client.end().catch(() => {}); process.exit(1) }' >/dev/null 2>&1 ||
		die 'rollback data compatibility state is unknown or migration is unfinished'
	if [ "$profile" = comments ] || [ "$profile" = s3 ]; then
		local expected_migration_checksums
		expected_migration_checksums=$(rollback_migration_catalog_checksums "$MEMOLY_PRODUCT_SHA") ||
			die "cannot fingerprint the verified $profile migration catalog"
		[[ -n "$expected_migration_checksums" ]] || die 'verified comments migration catalog is empty'
		rollback_verify_migration_history "$expected_migration_checksums" ||
			die "$profile rollback requires the exact completed migration history"
		if [ "$profile" = s3 ]; then rollback_verify_s3_storage_readiness; fi
	elif [ "$profile" = s3-album-social ]; then
		rollback_verify_s3_album_social_migration_history "$migration_phase" ||
			die 'S3 album social rollback requires the exact reviewed migration history for this phase'
		rollback_verify_s3_storage_readiness
	elif [ "$profile" = s3-album-month-photos ]; then
		rollback_verify_s3_album_month_photos_migration_history "$migration_phase" ||
			die 'S3 month-photo rollback requires the exact reviewed migration history for this phase'
		rollback_verify_s3_storage_readiness
	elif [ "$profile" = albums ]; then
		rollback_verify_albums_migration_history "$migration_phase" ||
			die 'albums rollback requires the exact reviewed migration history for this phase'
	elif [ "$profile" = wishlist ]; then
		rollback_verify_wishlist_migration_history "$migration_phase" ||
			die 'wishlist rollback requires the exact reviewed migration history for this phase'
	elif [ "$profile" = control ]; then
		rollback_verify_control_migration_history "$migration_phase" ||
			die 'control rollback requires the exact reviewed migration history for this phase'
	elif [ "$profile" = max-video ] || [ "$profile" = max-video-retirement ]; then
		local max_video_migration_state
		max_video_migration_state=$(rollback_verify_max_video_migration_history "$migration_phase") ||
			die 'MAX video rollback requires the exact reviewed migration history'
		if [ "$max_video_migration_state" = present ]; then
			rollback_verify_max_video_recovery_readiness
		fi
	fi
	)
}

rollback() {
	local rollback_profile
	verify_application_rollback complete || die 'application rollback compatibility could not be verified'
	# The application verifier loads secrets in a subshell. Initialize the parent
	# Compose credential context before recovery history/readiness and inverse.
	load_runtime_secrets
	set -a
	. "$ROLLBACK_ENV"
	set +a
	if [ "$PREVIOUS_BACKEND_IMAGE_TAG" = "$MAX_VIDEO_RECOVERY_BACKEND_SHA" ] &&
		[ "$PREVIOUS_WEBAPP_IMAGE_TAG" = "$MAX_VIDEO_RECOVERY_WEBAPP_SHA" ] &&
		rollback_profile=$(rollback_source_compatibility_profile "$MEMOLY_PRODUCT_SHA" "$MAX_VIDEO_RECOVERY_BACKEND_SHA"); then
		if [ "$rollback_profile" = max-video ] || [ "$rollback_profile" = max-video-retirement ]; then
			rollback_apply_max_video_recovery
		fi
	fi
	require_accepted_ui_target "$PREVIOUS_WEBAPP_IMAGE_TAG"
	export MEMOLY_BACKEND_IMAGE_TAG="$PREVIOUS_BACKEND_IMAGE_TAG"
	export MEMOLY_WEBAPP_IMAGE_TAG="$PREVIOUS_WEBAPP_IMAGE_TAG"
	gateway_preflight
	if [ "${SELECTEL_CI_RELEASE:-false}" = true ]; then
		restore_configuration_backup
	else
		if [ -f "$CONFIG_BACKUP_MARKER" ]; then
			restore_configuration_backup
		else
			render_edge_candidate
			validate_candidate_caddy
		fi
	fi
	compose config >/dev/null || die 'Compose configuration validation failed before application rollback'
	local gate_policy gate_status
	gate_policy=$(rollback_auth_gate_for_verified_pair) || die 'application rollback gate policy could not be verified'
	# Install and verify this exact pair's gateway policy before promoting application processes.
	ROLLBACK_AUTH_GATE=$gate_policy render_edge_candidate
	local running_backend backend_count backend_started=false running_backend_tag
	if [ "$gate_policy" = false ]; then
		if { [ "$PREVIOUS_BACKEND_IMAGE_TAG" = "$S3_RECOVERY_SHA" ] && [ "$PREVIOUS_WEBAPP_IMAGE_TAG" = "$S3_RECOVERY_SHA" ]; } ||
			{ [ -n "$PHOTO_BOOK_RECOVERY_SHA" ] && [ "$PREVIOUS_BACKEND_IMAGE_TAG" = "$PHOTO_BOOK_RECOVERY_SHA" ] && [ "$PREVIOUS_WEBAPP_IMAGE_TAG" = "$PHOTO_BOOK_RECOVERY_SHA" ]; } ||
			{ [ -n "$MONTH_PHOTO_RECOVERY_SHA" ] && [ "$PREVIOUS_BACKEND_IMAGE_TAG" = "$MONTH_PHOTO_RECOVERY_SHA" ] && [ "$PREVIOUS_WEBAPP_IMAGE_TAG" = "$MONTH_PHOTO_RECOVERY_SHA" ]; }; then
			# Verify normal routing against the proven target, including when the
			# failed release's backend is absent. Storage and database stay in place.
			compose up -d --no-deps --force-recreate backend || die 'S3 rollback backend promotion failed'
			wait_backend_internal
			backend_started=true
		else
		running_backend=$(docker ps -q --filter "label=com.docker.compose.project=$COMPOSE_PROJECT" \
			--filter 'label=com.docker.compose.service=backend') || die 'cannot enumerate running backend service before rollback routing'
		backend_count=$(printf '%s\n' "$running_backend" | awk 'NF { count += 1 } END { print count + 0 }')
		[ "$backend_count" -le 1 ] || die 'running backend service identity is ambiguous before rollback routing'
		if [ "$backend_count" -eq 0 ]; then
			[ "$PREVIOUS_BACKEND_IMAGE_TAG" = "$MAX_VIDEO_RECOVERY_BACKEND_SHA" ] &&
				[ "$PREVIOUS_WEBAPP_IMAGE_TAG" = "$MAX_VIDEO_RECOVERY_WEBAPP_SHA" ] ||
				die 'stopped-backend restoration requires the exact verified MAX recovery pair'
			rollback_profile=$(rollback_source_compatibility_profile "$MEMOLY_PRODUCT_SHA" "$PREVIOUS_BACKEND_IMAGE_TAG") ||
				die 'stopped-backend restoration requires the exact verified MAX recovery pair'
			[ "$rollback_profile" = max-video ] || [ "$rollback_profile" = max-video-retirement ] ||
				die 'stopped-backend restoration requires the exact verified MAX recovery pair'
			compose up -d --no-deps --force-recreate backend || die 'compatible rollback backend promotion failed before auth routing verification'
			wait_backend_internal
			backend_started=true
		elif [ "$PREVIOUS_BACKEND_IMAGE_TAG" = "$MAX_VIDEO_RECOVERY_BACKEND_SHA" ] &&
			[ "$PREVIOUS_WEBAPP_IMAGE_TAG" = "$MAX_VIDEO_RECOVERY_WEBAPP_SHA" ]; then
			running_backend_tag=$(inspect_running_service_image backend memoly-backend) ||
				die 'cannot verify the running backend before MAX rollback routing'
			[ "$running_backend_tag" = "$PREVIOUS_BACKEND_IMAGE_TAG" ] ||
				die 'running backend differs from the pinned MAX recovery target'
			wait_backend_internal
		fi
		fi
	fi
	activate_gateway
	gate_status=$(curl --silent --show-error --max-time 5 -o /dev/null -w '%{http_code}' "$PUBLIC_URL/api/v1/auth/max") ||
		die 'cannot verify rollback authentication maintenance'
	if [ "$gate_policy" = true ]; then
		[ "$gate_status" = 503 ] || die 'rollback authentication maintenance is not active'
	else
		[ "$gate_status" = 404 ] || die 'normal authentication routing is not active for the verified rollback target'
	fi
	if [ "$backend_started" = true ]; then
		compose up -d --no-deps --force-recreate worker scheduler static ||
			die 'application rollback jobs and static promotion failed'
	else
		compose up -d --no-deps --force-recreate backend worker scheduler static ||
			die 'application rollback service promotion failed'
		wait_backend_internal
	fi
	verify_static_internal
	docker exec "$GATEWAY_CONTAINER" caddy validate --config "$GATEWAY_CADDYFILE" --adapter caddyfile
	docker exec "$GATEWAY_CONTAINER" caddy reload --config "$GATEWAY_CADDYFILE" --adapter caddyfile
	cleanup_candidate
	readiness
	if [ "$gate_policy" = true ]; then
		printf 'Application rollback complete; additive migrations remain applied. Auth maintenance remains until a healthy F12 forward release.\n'
	else
		printf 'Application rollback complete; additive migrations remain applied with normal authentication routing.\n'
	fi
}

read_static_rollback_tag() {
	local line backend_seen=0 webapp_seen=0 database_seen=0
	PREVIOUS_WEBAPP_IMAGE_TAG=
	validate_rollback_file
	while IFS= read -r line || [ -n "$line" ]; do
		case "$line" in
			''|'#'*) ;;
			PREVIOUS_BACKEND_IMAGE_TAG=*)
				[ "$backend_seen" -eq 0 ] || die 'rollback env contains a duplicate previous backend tag'
				[[ "$line" =~ ^PREVIOUS_BACKEND_IMAGE_TAG=([0-9a-f]{40})$ ]] || die 'rollback env previous backend tag is invalid'
				backend_seen=1
				;;
			PREVIOUS_WEBAPP_IMAGE_TAG=*)
				[ "$webapp_seen" -eq 0 ] || die 'rollback env contains a duplicate previous webapp tag'
				[[ "$line" =~ ^PREVIOUS_WEBAPP_IMAGE_TAG=([0-9a-f]{40})$ ]] || die 'rollback env previous webapp tag is invalid'
				PREVIOUS_WEBAPP_IMAGE_TAG=${BASH_REMATCH[1]}
				webapp_seen=1
				;;
			MEMOLY_DB_ROLLBACK_ALLOWED=*)
				[ "$database_seen" -eq 0 ] || die 'rollback env contains a duplicate database rollback setting'
				[ "$line" = 'MEMOLY_DB_ROLLBACK_ALLOWED=false' ] || die 'database rollback must remain disabled'
				database_seen=1
				;;
			*) die 'rollback env contains an unexpected setting' ;;
		esac
	done < "$ROLLBACK_ENV"
	[ "$backend_seen" -eq 1 ] && [ "$webapp_seen" -eq 1 ] && [ "$database_seen" -eq 1 ] ||
		die 'rollback env is missing a required setting'
}

inspect_running_service_image() {
	local service=$1 expected_prefix=$2 running details image tag container_id image_id revision
	running=$(docker ps -q --filter "label=com.docker.compose.project=$COMPOSE_PROJECT" \
		--filter "label=com.docker.compose.service=$service") || die "cannot enumerate running $service service"
	[ "$(printf '%s\n' "$running" | awk 'NF { count += 1 } END { print count + 0 }')" -eq 1 ] ||
		die "running $service service identity is missing or ambiguous"
	details=$(docker inspect --format '{{.Config.Image}}|{{.Image}}' "$running") || die "cannot inspect running $service image"
	image=${details%%|*}
	container_id=${details#*|}
	case "$image" in
		"$expected_prefix:"*) tag=${image#"$expected_prefix:"} ;;
		*) die "running $service does not use an immutable $expected_prefix image" ;;
	esac
	[[ "$tag" =~ ^[0-9a-f]{40}$ ]] || die "running $service image tag is invalid"
	[[ "$container_id" =~ ^sha256:[0-9a-f]{64}$ ]] || die "running $service container image ID is invalid"
	image_id=$(docker image inspect --format '{{.Id}}' "$image") || die "cannot inspect tagged $service image"
	[ "$image_id" = "$container_id" ] || die "running $service image ID does not match its immutable tag"
	revision=$(docker image inspect --format '{{index .Config.Labels "org.opencontainers.image.revision"}}' "$image") ||
		die "cannot inspect $service image revision label"
	[ "$revision" = "$tag" ] || die "running $service image revision label does not match its tag"
	printf '%s\n' "$tag"
}

rollback_static() {
	local service backend_tag static_tag image_id image_revision actual_static_tag
	[ ! -e "$FORWARD_MARKER" ] && [ ! -L "$FORWARD_MARKER" ] ||
		die 'B2 forward-only marker exists; static rollback is forbidden during forward recovery'
	[ ! -e "$MM0_FORWARD_MARKER" ] && [ ! -L "$MM0_FORWARD_MARKER" ] ||
		die 'MM0 forward-only marker exists; static rollback is forbidden during forward recovery'
	read_static_rollback_tag
	backend_tag=$(inspect_running_service_image backend memoly-backend)
	for service in worker scheduler; do
		local service_tag
		service_tag=$(inspect_running_service_image "$service" memoly-backend)
		[ "$service_tag" = "$backend_tag" ] || die "running $service image differs from the backend image"
	done
	static_tag=$(inspect_running_service_image static memoly-webapp)
	[ "$static_tag" != "$PREVIOUS_WEBAPP_IMAGE_TAG" ] || die 'requested static rollback is already active'
	git -c "safe.directory=$APP_ROOT" -C "$APP_ROOT" cat-file -e "$backend_tag^{commit}" 2>/dev/null ||
		die 'running backend SHA is unavailable in the checkout; static rollback compatibility cannot be verified'
	git -c "safe.directory=$APP_ROOT" -C "$APP_ROOT" cat-file -e "$PREVIOUS_WEBAPP_IMAGE_TAG^{commit}" 2>/dev/null ||
		die 'previous webapp SHA is unavailable in the checkout; static rollback compatibility cannot be verified'
	git -c "safe.directory=$APP_ROOT" -C "$APP_ROOT" merge-base --is-ancestor "$PREVIOUS_WEBAPP_IMAGE_TAG" "$backend_tag" ||
		die 'previous webapp SHA is not an ancestor of the running backend'
	if ! git -c "safe.directory=$APP_ROOT" -C "$APP_ROOT" diff --quiet \
		"$PREVIOUS_WEBAPP_IMAGE_TAG" "$backend_tag" -- \
		backend packages/contracts package.json bun.lock bunfig.toml \
		deploy/selectel/compose.yml.template \
		deploy/selectel/Caddyfile.edge.template \
		deploy/selectel/Caddyfile.static.template; then
		die 'backend, contracts, root package/build config, lockfile, or Compose/Caddy templates changed since the previous webapp'
	fi
	docker image inspect "memoly-webapp:$PREVIOUS_WEBAPP_IMAGE_TAG" >/dev/null 2>&1 ||
		die 'previous immutable webapp image is not present locally'
	image_id=$(docker image inspect --format '{{.Id}}' "memoly-webapp:$PREVIOUS_WEBAPP_IMAGE_TAG") ||
		die 'cannot inspect previous webapp image ID'
	[[ "$image_id" =~ ^sha256:[0-9a-f]{64}$ ]] || die 'previous webapp image ID is invalid'
	require_accepted_ui_target "$PREVIOUS_WEBAPP_IMAGE_TAG"
	image_revision=$(docker image inspect --format '{{index .Config.Labels "org.opencontainers.image.revision"}}' \
		"memoly-webapp:$PREVIOUS_WEBAPP_IMAGE_TAG") || die 'cannot inspect previous webapp revision label'
	[ "$image_revision" = "$PREVIOUS_WEBAPP_IMAGE_TAG" ] || die 'previous webapp revision label does not match its tag'

	gateway_preflight
	load_runtime_secrets
	export MEMOLY_BACKEND_IMAGE_TAG="$backend_tag"
	export MEMOLY_WEBAPP_IMAGE_TAG="$PREVIOUS_WEBAPP_IMAGE_TAG"
	compose config >/dev/null || die 'Compose configuration validation failed before static rollback'
	if ( compose up -d --no-deps --force-recreate static &&
		actual_static_tag=$(inspect_running_service_image static memoly-webapp) &&
		[ "$actual_static_tag" = "$PREVIOUS_WEBAPP_IMAGE_TAG" ] &&
		verify_static_internal && wait_public / ); then
		printf 'UI-only rollback complete: static=%s backend=%s; backend, worker, scheduler, database, and gateway were retained.\n' \
			"$PREVIOUS_WEBAPP_IMAGE_TAG" "$backend_tag"
		return 0
	fi
	printf 'ERROR: static rollback promotion or readiness failed; restoring the previous static image %s.\n' "$static_tag" >&2
	export MEMOLY_WEBAPP_IMAGE_TAG="$static_tag"
	if ! ( compose up -d --no-deps --force-recreate static &&
		actual_static_tag=$(inspect_running_service_image static memoly-webapp) &&
		[ "$actual_static_tag" = "$static_tag" ] &&
		verify_static_internal && wait_public / ); then
		die 'static rollback failed and restoration of the previously running static image also failed'
	fi
	die 'static rollback failed; previously running static image was restored'
}

deploy() {
	read_static_rollback_tag
	require_accepted_ui_target "$PREVIOUS_WEBAPP_IMAGE_TAG"
	guard_membership_transition promotion
	preflight
	backup_server_state
	if [ "${MM0_BOUNDARY:-false}" != true ] && [ ! -e "$FORWARD_MARKER" ]; then
		verify_application_rollback || die 'application recovery readiness failed before promotion'
		validate_database_target
		backup_database
	fi
	prepare_configuration
	migration_status
	promote_backend
	wait_backend_internal
	promote_jobs
	promote_static
	verify_static_internal
	activate_gateway
	readiness
	printf 'Promotion complete. Previous images remain available for rollback.\n'
}

rollback_readiness() {
	local migration_phase=complete lock_path fd_target requested_phase=${SELECTEL_ALBUM_MONTH_PHOTOS_PHASE:-${SELECTEL_MAX_VIDEO_LEDGER_PHASE:-${SELECTEL_CONTROL_LEDGER_PHASE:-${SELECTEL_WISHLIST_LEDGER_PHASE:-${SELECTEL_ALBUMS_LEDGER_PHASE:-complete}}}}}
	case "$requested_phase" in
		complete) ;;
		pre-sql)
			[ "${SELECTEL_CI_RELEASE:-false}" = true ] || die 'pre-SQL migration readiness is restricted to the guarded CI release'
			[[ "${SELECTEL_DEPLOY_LOCK_FD:-}" =~ ^[0-9]+$ ]] || die 'pre-SQL migration readiness requires the inherited deploy lock'
			lock_path=$(readlink -f -- "$SERVER_ROOT/.selectel-deploy.lock") || die 'deployment lock path is unavailable'
			fd_target=$(readlink "/proc/self/fd/$SELECTEL_DEPLOY_LOCK_FD" 2>/dev/null || true)
			[ "$fd_target" = "$lock_path" ] || die 'pre-SQL migration readiness lock does not reference the expected lock file'
			{ true >&"$SELECTEL_DEPLOY_LOCK_FD"; } 2>/dev/null || die 'pre-SQL migration readiness lock is not open'
			flock -n "$SELECTEL_DEPLOY_LOCK_FD" || die 'pre-SQL migration readiness lock is not held'
			migration_phase=pre-sql
			;;
		*) die 'unknown migration ledger readiness phase' ;;
	esac
	verify_application_rollback "$migration_phase" || die 'application rollback compatibility could not be verified'
	set -a
	. "$ROLLBACK_ENV"
	set +a
	require_accepted_ui_target "$PREVIOUS_WEBAPP_IMAGE_TAG"
	printf 'Application rollback readiness verified; no services were changed.\n'
}

usage() {
	cat <<'EOF'
Usage: redeploy.sh {preflight|backup-migration|migrate|deploy|rollback|rollback-readiness|rollback-static|migration-status|quiesce-legacy|quiesce-all}

Environment: SERVER_ROOT COMPOSE_FILE ROLLBACK_ENV COMPOSE_PROJECT
GATEWAY_CONTAINER MEMOLY_EDGE_NETWORK MEMOLY_PRODUCT_SHA MEMOLY_BACKEND_IMAGE_TAG MEMOLY_WEBAPP_IMAGE_TAG PUBLIC_URL
EOF
}

main() {
	local action=${1:-}
	require_command curl
	require_command flock
	require_command git
	require_command readlink
	require_command stat
	trap cleanup_candidate EXIT
	acquire_deploy_lock
	case "$action" in
		preflight) preflight ;;
		deploy) deploy ;;
		rollback) rollback ;;
		rollback-readiness) require_command docker; rollback_readiness ;;
		rollback-static) require_command docker; rollback_static ;;
		migration-status) require_command docker; load_runtime_secrets; validate_inputs; migration_status ;;
		backup-migration) require_command docker; guard_membership_transition backup; backup_migration ;;
		quiesce-legacy) require_command docker; quiesce_legacy_runtime ;;
		quiesce-all) require_command docker; quiesce_all_writers ;;
		migrate) require_command docker; guard_membership_transition; migrate ;;
		reload-gateway) die "reload-gateway is disabled; use deploy so static readiness gates edge activation" ;;
		*) usage; exit 2 ;;
	esac
}

if [[ "${BASH_SOURCE[0]}" == "$0" ]]; then
	main "$@"
fi
