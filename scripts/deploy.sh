#!/usr/bin/env bash
set -Eeuo pipefail

readonly REPO_ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
readonly CONFIG_FILE="${DEPLOY_CONFIG_FILE:-$REPO_ROOT/.deploy.env}"

if [[ -f "$CONFIG_FILE" ]]; then
  # shellcheck disable=SC1090
  set -a
  source "$CONFIG_FILE"
  set +a
fi

DEPLOY_HOST="${DEPLOY_HOST:-172.22.4.180}"
DEPLOY_USER="${DEPLOY_USER:-root}"
DEPLOY_PORT="${DEPLOY_PORT:-22}"
DEPLOY_PATH="${DEPLOY_PATH:-/opt/market-analyst-assistant}"
DEPLOY_SERVICE="${DEPLOY_SERVICE:-market-analyst-assistant}"
DEPLOY_RUN_USER="${DEPLOY_RUN_USER:-market-analyst}"
DEPLOY_KEEP_RELEASES="${DEPLOY_KEEP_RELEASES:-5}"
DEPLOY_IDENTITY_FILE="${DEPLOY_IDENTITY_FILE:-}"
DEPLOY_ENV_FILE="${DEPLOY_ENV_FILE:-deploy/production.env}"

if [[ "$DEPLOY_ENV_FILE" != /* ]]; then
  DEPLOY_ENV_FILE="$REPO_ROOT/$DEPLOY_ENV_FILE"
fi

INITIALIZE=false
SYNC_ENV=false

usage() {
  cat <<'EOF'
Usage: scripts/deploy.sh [--init] [--sync-env]

  --init      Initialize the remote directories, service user and systemd unit.
              Run this once before the first deployment.
  --sync-env  Back up and replace the remote shared .env with DEPLOY_ENV_FILE.
  -h, --help  Show this help.
EOF
}

while (($#)); do
  case "$1" in
    --init) INITIALIZE=true ;;
    --sync-env) SYNC_ENV=true ;;
    -h|--help) usage; exit 0 ;;
    *) echo "Unknown argument: $1" >&2; usage >&2; exit 2 ;;
  esac
  shift
done

fail() {
  echo "Deploy error: $*" >&2
  exit 1
}

require_local_command() {
  command -v "$1" >/dev/null 2>&1 || fail "local command '$1' is required"
}

[[ "$DEPLOY_HOST" =~ ^[A-Za-z0-9._-]+$ ]] || fail "invalid DEPLOY_HOST"
[[ "$DEPLOY_USER" =~ ^[A-Za-z_][A-Za-z0-9_-]*$ ]] || fail "invalid DEPLOY_USER"
[[ "$DEPLOY_PORT" =~ ^[0-9]+$ ]] || fail "invalid DEPLOY_PORT"
[[ "$DEPLOY_PATH" =~ ^/[A-Za-z0-9._/-]+$ ]] || fail "invalid DEPLOY_PATH"
[[ "$DEPLOY_PATH" != "/" && "$DEPLOY_PATH" != *"/../"* && "$DEPLOY_PATH" != *"/.." ]] || fail "unsafe DEPLOY_PATH"
[[ "$DEPLOY_SERVICE" =~ ^[A-Za-z0-9_.@-]+$ ]] || fail "invalid DEPLOY_SERVICE"
[[ "$DEPLOY_RUN_USER" =~ ^[A-Za-z_][A-Za-z0-9_-]*$ ]] || fail "invalid DEPLOY_RUN_USER"
[[ "$DEPLOY_KEEP_RELEASES" =~ ^[0-9]+$ ]] || fail "invalid DEPLOY_KEEP_RELEASES"
((DEPLOY_KEEP_RELEASES >= 2)) || fail "DEPLOY_KEEP_RELEASES must be at least 2"

require_local_command ssh
require_local_command rsync
require_local_command git

if [[ -n "$DEPLOY_IDENTITY_FILE" && ! -f "$DEPLOY_IDENTITY_FILE" ]]; then
  fail "SSH identity file does not exist: $DEPLOY_IDENTITY_FILE"
fi

readonly TARGET="$DEPLOY_USER@$DEPLOY_HOST"
CONTROL_DIR="$(mktemp -d /tmp/maa.XXXXXX)"
SSH_OPTIONS=(
  -p "$DEPLOY_PORT"
  -o ControlMaster=auto
  -o ControlPersist=120
  -o "ControlPath=$CONTROL_DIR/%C"
  -o ServerAliveInterval=15
  -o ServerAliveCountMax=4
)
if [[ -n "$DEPLOY_IDENTITY_FILE" ]]; then
  SSH_OPTIONS+=( -i "$DEPLOY_IDENTITY_FILE" )
fi

cleanup() {
  local exit_code=$?
  set +e
  ssh "${SSH_OPTIONS[@]}" -O exit "$TARGET" >/dev/null 2>&1
  rm -rf -- "$CONTROL_DIR"
  exit "$exit_code"
}
trap cleanup EXIT

printf -v RSYNC_RSH '%q ' ssh "${SSH_OPTIONS[@]}"
RSYNC_RSH="${RSYNC_RSH% }"

echo "Connecting to $TARGET ..."
ssh "${SSH_OPTIONS[@]}" "$TARGET" true

generate_production_env() {
  require_local_command openssl
  local database_password encryption_key env_dir
  database_password="$(openssl rand -hex 24)"
  encryption_key="$(openssl rand -hex 32)"
  env_dir="$(dirname -- "$DEPLOY_ENV_FILE")"
  mkdir -p "$env_dir"
  umask 077
  {
    printf '%s\n' \
      'NODE_ENV=production' \
      '' \
      'POSTGRES_DB=market_intelligence' \
      'POSTGRES_USER=postgres' \
      "POSTGRES_PASSWORD=$database_password" \
      "DATABASE_URL=postgresql://postgres:$database_password@127.0.0.1:5432/market_intelligence" \
      '' \
      'API_PORT=3001' \
      'API_HOST=127.0.0.1' \
      'WEB_PORT=3000' \
      "CORS_ORIGIN=http://$DEPLOY_HOST:3000" \
      'API_INTERNAL_URL=http://127.0.0.1:3001' \
      '' \
      "SETTINGS_ENCRYPTION_KEY=$encryption_key" \
      '' \
      'SCHEDULER_ENABLED=true' \
      'SCHEDULER_TICK_MS=60000' \
      'REPORT_SCHEDULER_ENABLED=true' \
      'REPORT_MAX_CONCURRENCY=2' \
      '' \
      'AGENT_RUN_TIMEOUT_MS=3600000' \
      'AGENT_CONTAINER_RUNTIME=docker' \
      'AGENT_CONTAINER_IMAGE=wec-agent-sandbox:latest' \
      "AGENT_WORKSPACE_ROOT=$DEPLOY_PATH/shared/agent-workspaces" \
      '' \
      'WECHAT_HTTP_TIMEOUT_MS=20000' \
      'WECHAT_MAX_HTML_BYTES=8388608' \
      'WECHAT_BROWSER_FALLBACK_ENABLED=true' \
      'WECHAT_BROWSER_TIMEOUT_MS=30000' \
      "PLAYWRIGHT_BROWSERS_PATH=$DEPLOY_PATH/shared/ms-playwright" \
      '' \
      'MP2RSS_BASE_URL=https://mp2rss.bugcode.dev' \
      'MP2RSS_FEED_KEY=' \
      'MP2RSS_FETCH_TIMEOUT_MS=20000'
  } > "$DEPLOY_ENV_FILE"
  echo "Generated production secrets: $DEPLOY_ENV_FILE"
}

initialize_remote() {
  echo "Initializing remote deployment layout ..."
  ssh "${SSH_OPTIONS[@]}" "$TARGET" bash -s -- \
    "$DEPLOY_PATH" "$DEPLOY_SERVICE" "$DEPLOY_RUN_USER" <<'REMOTE_INIT'
set -Eeuo pipefail

base_path="$1"
service_name="$2"
run_user="$3"
shared_path="$base_path/shared"

if [[ "$(id -u)" -ne 0 ]]; then
  echo "Remote initialization must run as root." >&2
  exit 1
fi

for command_name in node npm docker systemctl rsync flock; do
  if ! command -v "$command_name" >/dev/null 2>&1; then
    echo "Missing remote command: $command_name" >&2
    exit 1
  fi
done

node_major="$(node -p 'Number(process.versions.node.split(".")[0])')"
if ((node_major < 22)); then
  echo "Node.js 22 or newer is required; found $(node --version)." >&2
  exit 1
fi

if ! docker compose version >/dev/null 2>&1; then
  echo "Docker Compose v2 is required (the 'docker compose' command)." >&2
  exit 1
fi

npm_path="$(command -v npm)"
if [[ "$npm_path" == /root/* ]]; then
  echo "npm is installed under /root and cannot be used by the service user. Install Node.js system-wide." >&2
  exit 1
fi

if ! id "$run_user" >/dev/null 2>&1; then
  useradd --system --home-dir "$shared_path" --shell /usr/sbin/nologin "$run_user"
fi
if getent group docker >/dev/null 2>&1; then
  usermod -aG docker "$run_user"
fi

run_group="$(id -gn "$run_user")"
install -d -o root -g "$run_group" -m 0750 "$base_path" "$base_path/releases"
install -d -o "$run_user" -g "$run_group" -m 0750 "$shared_path" "$shared_path/ms-playwright" "$shared_path/agent-workspaces"

unit_path="/etc/systemd/system/$service_name.service"
unit_tmp="$(mktemp)"
trap 'rm -f -- "$unit_tmp"' EXIT
{
  printf '%s\n' \
    '[Unit]' \
    'Description=Market Analyst Assistant' \
    'After=network-online.target docker.service' \
    'Wants=network-online.target' \
    '' \
    '[Service]' \
    'Type=simple' \
    "User=$run_user" \
    "Group=$run_group" \
    "WorkingDirectory=$base_path/current" \
    "EnvironmentFile=$shared_path/.env" \
    "Environment=HOME=$shared_path" \
    "Environment=PLAYWRIGHT_BROWSERS_PATH=$shared_path/ms-playwright" \
    "ExecStart=$npm_path run start" \
    'Restart=always' \
    'RestartSec=5' \
    'TimeoutStopSec=30' \
    'KillSignal=SIGTERM' \
    '' \
    '[Install]' \
    'WantedBy=multi-user.target'
} > "$unit_tmp"
install -o root -g root -m 0644 "$unit_tmp" "$unit_path"
systemctl daemon-reload
systemctl enable "$service_name.service" >/dev/null
echo "Installed systemd unit: $service_name.service"
REMOTE_INIT
}

remote_env_exists() {
  ssh "${SSH_OPTIONS[@]}" "$TARGET" test -f "$DEPLOY_PATH/shared/.env"
}

upload_environment() {
  [[ -f "$DEPLOY_ENV_FILE" ]] || fail "environment file not found: $DEPLOY_ENV_FILE"
  echo "Uploading production environment (contents are not printed) ..."
  rsync -a -e "$RSYNC_RSH" "$DEPLOY_ENV_FILE" "$TARGET:$DEPLOY_PATH/shared/.env.upload"
  ssh "${SSH_OPTIONS[@]}" "$TARGET" bash -s -- \
    "$DEPLOY_PATH" "$DEPLOY_RUN_USER" <<'REMOTE_ENV'
set -Eeuo pipefail
base_path="$1"
run_user="$2"
env_path="$base_path/shared/.env"
run_group="$(id -gn "$run_user")"
if [[ -f "$env_path" ]]; then
  cp -p -- "$env_path" "$env_path.backup.$(date -u +%Y%m%d%H%M%S)"
fi
install -o root -g "$run_group" -m 0640 "$env_path.upload" "$env_path"
rm -f -- "$env_path.upload"
REMOTE_ENV
}

if [[ "$INITIALIZE" == true ]]; then
  initialize_remote
fi

if remote_env_exists; then
  if [[ "$SYNC_ENV" == true ]]; then
    upload_environment
  elif [[ "$INITIALIZE" == true ]]; then
    echo "Keeping the existing remote shared .env (use --sync-env to replace it)."
  fi
else
  if [[ "$INITIALIZE" != true ]]; then
    fail "remote environment is missing; run 'npm run deploy:init' first"
  fi
  if [[ ! -f "$DEPLOY_ENV_FILE" ]]; then
    generate_production_env
  fi
  upload_environment
fi

timestamp="$(TZ=Asia/Shanghai date +%Y%m%d%H%M%S)"
git_revision="$(git -C "$REPO_ROOT" rev-parse --short HEAD 2>/dev/null || printf 'snapshot')"
release_id="$timestamp-$git_revision"
release_path="$DEPLOY_PATH/releases/$release_id"

echo "Creating release $release_id ..."
ssh "${SSH_OPTIONS[@]}" "$TARGET" mkdir -p "$release_path"

echo "Uploading source code ..."
rsync -az -e "$RSYNC_RSH" \
  --exclude '/.git/' \
  --exclude '/.env' \
  --exclude '/.deploy.env' \
  --exclude '/.run/' \
  --exclude '/deploy/production.env' \
  --exclude 'node_modules/' \
  --exclude '.next/' \
  --exclude 'dist/' \
  --exclude 'coverage/' \
  --exclude '*.log' \
  "$REPO_ROOT/" "$TARGET:$release_path/"

echo "Installing dependencies, building, switching release and restarting ..."
ssh "${SSH_OPTIONS[@]}" "$TARGET" bash -s -- \
  "$DEPLOY_PATH" "$release_id" "$DEPLOY_SERVICE" "$DEPLOY_RUN_USER" "$DEPLOY_KEEP_RELEASES" <<'REMOTE_DEPLOY'
set -Eeuo pipefail

base_path="$1"
release_id="$2"
service_name="$3"
run_user="$4"
keep_releases="$5"
releases_path="$base_path/releases"
release_path="$releases_path/$release_id"
shared_path="$base_path/shared"
current_path="$base_path/current"

exec 9>"$base_path/.deploy.lock"
if ! flock -n 9; then
  echo "Another deployment is already running." >&2
  exit 1
fi

[[ "$release_id" =~ ^[0-9]{14}-[A-Za-z0-9._-]+$ ]] || { echo "Unsafe release id" >&2; exit 1; }
[[ -d "$release_path" ]] || { echo "Release directory is missing" >&2; exit 1; }
[[ -f "$shared_path/.env" ]] || { echo "Shared .env is missing" >&2; exit 1; }
[[ -f "/etc/systemd/system/$service_name.service" ]] || {
  echo "Systemd service is missing; initialize the server first." >&2
  exit 1
}

run_group="$(id -gn "$run_user")"
ln -s "$shared_path/.env" "$release_path/.env"
cd "$release_path"

npm ci --include=dev
npm run build

if ! grep -Eiq '^[[:space:]]*WECHAT_BROWSER_FALLBACK_ENABLED[[:space:]]*=[[:space:]]*false[[:space:]]*$' "$shared_path/.env"; then
  playwright_version="$(node -p "require('playwright/package.json').version")"
  playwright_marker="$shared_path/.playwright-system-deps-$playwright_version"
  if [[ ! -f "$playwright_marker" ]]; then
    PLAYWRIGHT_BROWSERS_PATH="$shared_path/ms-playwright" npx playwright install --with-deps chromium
    touch "$playwright_marker"
  else
    PLAYWRIGHT_BROWSERS_PATH="$shared_path/ms-playwright" npx playwright install chromium
  fi
  chown -R "$run_user:$run_group" "$shared_path/ms-playwright"
fi

docker compose --env-file "$shared_path/.env" up -d postgres

if getent group docker >/dev/null 2>&1; then
  usermod -aG docker "$run_user"
fi
install -d -o "$run_user" -g "$run_group" -m 0750 "$shared_path/agent-workspaces"

if [[ -f "$release_path/deploy/sandbox/Dockerfile" ]]; then
  sandbox_image="$(grep -E '^[[:space:]]*AGENT_CONTAINER_IMAGE=' "$shared_path/.env" | tail -n 1 | cut -d'=' -f2- | tr -d '\r' | xargs || true)"
  sandbox_image="${sandbox_image:-wec-agent-sandbox:latest}"
  sandbox_hash="$(sha256sum "$release_path/deploy/sandbox/Dockerfile" "$release_path/apps/api/src/agent/cli/intel-cli.mjs" | sha256sum | awk '{print $1}')"
  sandbox_marker="$shared_path/.sandbox-image-$sandbox_hash"
  if [[ ! -f "$sandbox_marker" ]] || ! docker image inspect "$sandbox_image" >/dev/null 2>&1; then
    echo "Building Agent sandbox image $sandbox_image ..."
    docker build -t "$sandbox_image" -f "$release_path/deploy/sandbox/Dockerfile" "$release_path"
    rm -f -- "$shared_path"/.sandbox-image-*
    touch "$sandbox_marker"
  fi
fi

chown -R "$run_user:$run_group" "$release_path"
previous_release="$(readlink -f "$current_path" 2>/dev/null || true)"
next_link="$base_path/.current-$release_id"
ln -s "$release_path" "$next_link"
mv -Tf "$next_link" "$current_path"

systemctl restart "$service_name.service"

healthy=false
for ((attempt = 1; attempt <= 45; attempt++)); do
  if node -e "fetch('http://127.0.0.1:3001/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"; then
    healthy=true
    break
  fi
  sleep 1
done

if [[ "$healthy" != true ]]; then
  echo "Health check failed; rolling back." >&2
  journalctl -u "$service_name.service" -n 80 --no-pager >&2 || true
  if [[ -n "$previous_release" && -d "$previous_release" && "$previous_release" == "$releases_path/"* ]]; then
    rollback_link="$base_path/.rollback-$release_id"
    ln -s "$previous_release" "$rollback_link"
    mv -Tf "$rollback_link" "$current_path"
    systemctl restart "$service_name.service"
  else
    systemctl stop "$service_name.service" || true
    rm -f -- "$current_path"
  fi
  exit 1
fi

mapfile -t release_dirs < <(
  find "$releases_path" -mindepth 1 -maxdepth 1 -type d -printf '%T@ %p\n' \
    | sort -nr \
    | cut -d' ' -f2-
)

for ((index = keep_releases; index < ${#release_dirs[@]}; index++)); do
  old_release="${release_dirs[$index]}"
  if [[ "$old_release" == "$releases_path/"* && "$old_release" != "$release_path" && "$old_release" != "$previous_release" ]]; then
    rm -rf -- "$old_release"
  fi
done

echo "Release is healthy: $release_id"
REMOTE_DEPLOY

echo
echo "Deployment complete: http://$DEPLOY_HOST:3000"
echo "Release: $release_id"
