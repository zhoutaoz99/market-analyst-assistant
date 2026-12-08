#!/usr/bin/env bash
# 一键启动 Market Analyst Assistant：
#   - PostgreSQL 跑在容器里（优先 Podman，其次 Docker）
#   - API（NestJS）和 Web（Next.js）直接跑本仓库源码，不打包镜像
#
# 用法：
#   scripts/start.sh                 # 启动（等价于 up）
#   scripts/start.sh up              # 启动或重启 API/Web
#   scripts/start.sh down            # 停止 API/Web（加 --with-db 同时停数据库容器）
#   scripts/start.sh restart         # 重启 API/Web
#   scripts/start.sh status          # 查看容器、进程、端口和健康状态
#   scripts/start.sh logs [api|web]  # 跟踪日志
#
# 选项：
#   --prod       先 npm run build，再以生产模式运行（node dist/main.js + next start）
#   --with-db    down 时一并停止 PostgreSQL 容器
#   -h, --help   显示帮助
#
# 环境变量（可选）：
#   CONTAINER_RUNTIME=podman|docker   强制指定容器运行时
#   POSTGRES_CONTAINER / POSTGRES_VOLUME / POSTGRES_IMAGE / POSTGRES_PORT
#   WEB_HOST=127.0.0.1                前端监听地址
set -Eeuo pipefail

readonly REPO_ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
readonly ENV_FILE="$REPO_ROOT/.env"
readonly RUN_DIR="$REPO_ROOT/.run"
readonly API_LOG="$RUN_DIR/api.log"
readonly WEB_LOG="$RUN_DIR/web.log"

POSTGRES_CONTAINER="${POSTGRES_CONTAINER:-market-analyst-postgres}"
POSTGRES_VOLUME="${POSTGRES_VOLUME:-market-analyst-pgdata}"
POSTGRES_IMAGE="${POSTGRES_IMAGE:-docker.io/library/postgres:16.9-alpine}"
POSTGRES_PORT="${POSTGRES_PORT:-5432}"
WEB_HOST="${WEB_HOST:-127.0.0.1}"
CONTAINER_RUNTIME="${CONTAINER_RUNTIME:-}"

COMMAND="up"
MODE="dev"
WITH_DB=false

log() { printf '[start] %s\n' "$*"; }
warn() { printf '[start] 警告：%s\n' "$*" >&2; }

fail() {
  printf '[start] 错误：%s\n' "$*" >&2
  exit 1
}

# ---------------------------------------------------------------- 超时保护
# 容器运行时卡死时（典型场景：Podman 虚拟机内存耗尽，OOM kill 掉 rootlessport 与
# podman 服务进程后，`podman info`/`ps`/`machine ssh` 会永久阻塞），没有任何超时保护的
# 脚本会表现为「一行输出都没有地卡住」。所有容器运行时调用都带超时，失败时给出下一步。
# macOS 自带环境没有 coreutils 的 timeout，用 perl alarm 兜底。
RUNTIME_TIMEOUT="${RUNTIME_TIMEOUT:-30}"

run_with_timeout() {
  local seconds="$1"
  shift
  if command -v timeout >/dev/null 2>&1; then
    timeout "$seconds" "$@"
  elif command -v gtimeout >/dev/null 2>&1; then
    gtimeout "$seconds" "$@"
  elif command -v perl >/dev/null 2>&1; then
    perl -e 'alarm shift; exec @ARGV' "$seconds" "$@"
  else
    # 没有可用工具时退回无超时执行，至少不改变原有行为。
    "$@"
  fi
}

# timeout(1) 超时返回 124；perl alarm 用 SIGALRM 杀掉进程，退出码为 142。
timed_out() { (($1 == 124 || $1 == 142)); }

# 把「卡死」翻译成可执行的排查步骤，而不是让用户对着没有输出的终端干等。
runtime_timeout_hint() {
  local seconds="$1"
  local hint=""
  if [[ "$CONTAINER_RUNTIME" == "podman" ]]; then
    hint=$'\n  查看虚拟机：podman machine list'
    hint+=$'\n  重启虚拟机：podman machine stop <name> && podman machine start <name>'
    hint+=$'\n  内存不足可先加大再重启：podman machine set --memory 10240 <name>'
  fi
  fail "容器运行时 ${CONTAINER_RUNTIME} 超过 ${seconds}s 无响应，已中止。
  常见原因：Podman 虚拟机内存耗尽 / 服务卡死（rootlessport 被 OOM kill 后端口转发也会失效）
  建议：先用 \`${CONTAINER_RUNTIME} info\` 确认是否能立即返回$hint"
}

usage() {
  sed -n '2,/^set -Eeuo/p' "${BASH_SOURCE[0]}" | sed '$d' | sed 's/^# \{0,1\}//'
}

# ---------------------------------------------------------------- 参数解析
parse_args() {
  while (($#)); do
    case "$1" in
      up | down | restart | status | logs) COMMAND="$1" ;;
      api | web) LOG_TARGET="$1" ;;
      --prod) MODE="prod" ;;
      --dev) MODE="dev" ;;
      --with-db) WITH_DB=true ;;
      -h | --help) usage; exit 0 ;;
      *) printf '未知参数：%s\n' "$1" >&2; usage >&2; exit 2 ;;
    esac
    shift
  done
}

# ---------------------------------------------------------------- 基础检查
require_commands() {
  local missing=()
  for dependency in node npm curl lsof ps openssl; do
    command -v "$dependency" >/dev/null 2>&1 || missing+=("$dependency")
  done
  ((${#missing[@]} == 0)) || fail "缺少命令：${missing[*]}"

  local node_major
  node_major="$(node -p 'Number(process.versions.node.split(".")[0])')"
  ((node_major >= 22)) || fail "需要 Node.js 22 及以上，当前为 $(node --version)"
}

load_env() {
  if [[ ! -f "$ENV_FILE" ]]; then
    log "未找到 .env，基于 .env.example 生成（数据库口令保持本地默认值）"
    cp "$REPO_ROOT/.env.example" "$ENV_FILE"
    chmod 600 "$ENV_FILE"
    # 加密密钥必须换成随机值，否则控制台里保存的 LLM/投递密钥可被离线还原。
    local generated_key
    generated_key="$(openssl rand -hex 32)"
    sed -i '' "s|^SETTINGS_ENCRYPTION_KEY=.*|SETTINGS_ENCRYPTION_KEY=$generated_key|" "$ENV_FILE"
    log "已生成随机 SETTINGS_ENCRYPTION_KEY: $ENV_FILE"
  fi
  set -a
  # shellcheck disable=SC1090
  source "$ENV_FILE"
  set +a

  API_PORT="${API_PORT:-3031}"
  API_HOST="${API_HOST:-0.0.0.0}"
  WEB_PORT="${WEB_PORT:-3030}"
  API_INTERNAL_URL="${API_INTERNAL_URL:-http://127.0.0.1:$API_PORT}"

  # 生产模式强制 NODE_ENV=production；开发模式用 .env 里的 development。
  if [[ "$MODE" == "prod" ]]; then
    export NODE_ENV=production
  else
    export NODE_ENV=development
  fi
  [[ "$API_PORT" =~ ^[0-9]+$ ]] || fail "API_PORT 必须是端口号"
  [[ "$WEB_PORT" =~ ^[0-9]+$ ]] || fail "WEB_PORT 必须是端口号"
  ((10#$API_PORT != 10#$WEB_PORT)) || fail "API_PORT 与 WEB_PORT 不能相同"
  [[ -n "${DATABASE_URL:-}" ]] || fail ".env 缺少 DATABASE_URL"
}

# ---------------------------------------------------------------- 容器运行时
detect_runtime() {
  if [[ -n "$CONTAINER_RUNTIME" ]]; then
    command -v "$CONTAINER_RUNTIME" >/dev/null 2>&1 ||
      fail "指定的容器运行时不可用：$CONTAINER_RUNTIME"
    return
  fi
  local candidate rc
  for candidate in docker podman; do
    command -v "$candidate" >/dev/null 2>&1 || continue
    # 必须先跑通一次 info 才认这个运行时；它同时也是最容易卡死的一步，所以带超时。
    rc=0
    run_with_timeout "$RUNTIME_TIMEOUT" "$candidate" info >/dev/null 2>&1 || rc=$?
    if timed_out "$rc"; then
      CONTAINER_RUNTIME="$candidate"
      runtime_timeout_hint "$RUNTIME_TIMEOUT"
    fi
    if ((rc == 0)); then
      CONTAINER_RUNTIME="$candidate"
      return
    fi
  done
  fail "未找到可用的容器运行时（docker / podman 均不可用），请先启动 Docker Desktop 或 podman machine"
}

container_state() {
  local rc=0
  run_with_timeout "$RUNTIME_TIMEOUT" "$CONTAINER_RUNTIME" \
    inspect -f '{{.State.Running}}' "$POSTGRES_CONTAINER" 2>/dev/null || rc=$?
  if timed_out "$rc"; then
    runtime_timeout_hint "$RUNTIME_TIMEOUT"
  fi
  return 0
}

container_alive() { [[ "$(container_state)" == "true" ]]; }

# 数据库容器：不存在则创建，存在则复用；只绑定回环地址。
ensure_postgres() {
  local state rc
  state="$(container_state)"
  if [[ "$state" == "true" ]]; then
    log "PostgreSQL 容器已在运行：$POSTGRES_CONTAINER"
    return
  fi
  if [[ -n "$state" ]]; then
    log "启动已存在的 PostgreSQL 容器：$POSTGRES_CONTAINER"
    rc=0
    run_with_timeout 120 "$CONTAINER_RUNTIME" start "$POSTGRES_CONTAINER" >/dev/null || rc=$?
    timed_out "$rc" && runtime_timeout_hint 120
    ((rc == 0)) || fail "启动 PostgreSQL 容器失败（退出码 $rc）"
    return
  fi

  if [[ -n "$(port_pids "$POSTGRES_PORT")" ]]; then
    fail "端口 $POSTGRES_PORT 已被占用，无法启动数据库容器（可设置 POSTGRES_PORT 并用同一个端口更新 DATABASE_URL）"
  fi

  log "创建 PostgreSQL 容器 ${POSTGRES_CONTAINER}（镜像 ${POSTGRES_IMAGE}，端口 127.0.0.1:${POSTGRES_PORT}）"
  rc=0
  run_with_timeout 60 "$CONTAINER_RUNTIME" volume create "$POSTGRES_VOLUME" >/dev/null || rc=$?
  timed_out "$rc" && runtime_timeout_hint 60
  ((rc == 0)) || fail "创建数据卷 $POSTGRES_VOLUME 失败（退出码 $rc）"

  rc=0
  run_with_timeout 300 "$CONTAINER_RUNTIME" run -d \
    --name "$POSTGRES_CONTAINER" \
    --restart unless-stopped \
    -e "POSTGRES_DB=${POSTGRES_DB:-market_intelligence}" \
    -e "POSTGRES_USER=${POSTGRES_USER:-postgres}" \
    -e "POSTGRES_PASSWORD=${POSTGRES_PASSWORD:-postgres}" \
    -v "$POSTGRES_VOLUME:/var/lib/postgresql/data" \
    -p "127.0.0.1:$POSTGRES_PORT:5432" \
    "$POSTGRES_IMAGE" >/dev/null || rc=$?
  timed_out "$rc" && runtime_timeout_hint 300
  ((rc == 0)) || fail "创建 PostgreSQL 容器失败（退出码 $rc）"
}

wait_for_postgres() {
  local deadline=$((SECONDS + 120)) rc
  while ((SECONDS < deadline)); do
    if container_alive; then
      rc=0
      run_with_timeout 20 "$CONTAINER_RUNTIME" exec "$POSTGRES_CONTAINER" \
        pg_isready -U "${POSTGRES_USER:-postgres}" -d "${POSTGRES_DB:-market_intelligence}" \
        >/dev/null 2>&1 || rc=$?
      timed_out "$rc" && runtime_timeout_hint 20
      if ((rc == 0)); then
        log "PostgreSQL 已就绪（127.0.0.1:${POSTGRES_PORT}）"
        return
      fi
    else
      rc=0
      run_with_timeout 20 "$CONTAINER_RUNTIME" logs --tail 30 "$POSTGRES_CONTAINER" >&2 || rc=$?
      timed_out "$rc" && runtime_timeout_hint 20
      fail "PostgreSQL 容器启动后立即退出，请检查上述日志"
    fi
    sleep 1
  done
  fail "PostgreSQL 120 秒内未就绪；查看日志：$CONTAINER_RUNTIME logs $POSTGRES_CONTAINER"
}

# 容器内 pg_isready 通过不等于主机能连上：rootlessport 被 OOM kill 后，
# 主机端口仍然能完成 TCP 握手，但连接会被立刻重置（ECONNRESET），
# 表现为 API 启动时在 migrate 阶段崩溃。这里用真实的 Postgres 握手验证一次。
db_reachable() {
  (
    cd "$REPO_ROOT" || exit 1
    node -e '
      const { Client } = require("pg");
      const client = new Client({
        connectionString: process.env.DATABASE_URL,
        connectionTimeoutMillis: 4000,
      });
      client
        .connect()
        .then(() => client.query("select 1"))
        .then(() => client.end())
        .then(() => process.exit(0))
        .catch((error) => {
          console.error(error.code || error.message);
          process.exit(1);
        });
    ' 2>&1
  )
}

verify_db_port() {
  local deadline=$((SECONDS + 60)) output
  while ((SECONDS < deadline)); do
    if output="$(db_reachable)"; then
      log "主机侧数据库连通性正常（DATABASE_URL 握手成功）"
      return
    fi
    case "$output" in
      # 端口转发可能还在恢复，短暂重试。
      *ECONNRESET* | *ECONNREFUSED* | *ETIMEDOUT* | *"Connection terminated"*) sleep 1 ;;
      *) break ;;
    esac
  done
  fail "主机连不上 DATABASE_URL（${output:-未知错误}）。
  若容器内 Postgres 正常，则多半是主机端口转发失效：Podman 虚拟机内存不足时 rootlessport 会被 OOM kill，
  连接能建立但立即被重置。先试：$CONTAINER_RUNTIME restart $POSTGRES_CONTAINER
  仍失败则重启虚拟机：podman machine stop <name> && podman machine start <name>"
}

# ---------------------------------------------------------------- 进程/端口
port_pids() { lsof -nP -t -iTCP:"$1" -sTCP:LISTEN 2>/dev/null || true; }

process_alive() {
  kill -0 "$1" 2>/dev/null && [[ "$(ps -p "$1" -o stat= 2>/dev/null)" != *Z* ]]
}

process_group() { ps -o pgid= -p "$1" 2>/dev/null | tr -d ' ' || true; }

# 按进程组终止，避免只杀掉持端口的子进程而留下 nest/next 父进程（父进程会重新拉起子进程）。
# 若进程组与脚本自身相同（例如人为在同一个交互 shell 里启动的进程），退回只杀该 PID。
terminate_tree() {
  local pid="$1" signal="${2:-TERM}" pgid self_pgid
  pgid="$(process_group "$pid")"
  self_pgid="$(process_group $$)"
  if [[ -n "$pgid" && "$pgid" != "$self_pgid" ]]; then
    kill -"$signal" -- "-$pgid" 2>/dev/null && return 0
  fi
  kill -"$signal" "$pid" 2>/dev/null || true
}

# 判断监听者是否属于本项目的对应服务，避免误杀其它进程。
# 仅凭工作目录不够：从仓库目录启动的任意程序（例如调试用的 http.server）
# 也会命中 cwd 判定，所以必须先匹配本项目实际使用的启动命令。
service_patterns() {
  case "$1" in
    api)
      printf '%s\n' '*node_modules/.bin/nest*' '*node_modules/@nestjs/cli/bin/nest.js*' '*dist/main*'
      ;;
    web)
      # next 启动后会把进程标题改成 next-server，命令里看不到 next 路径。
      printf '%s\n' '*node_modules/.bin/next*' '*node_modules/next/dist/bin/next*' '*next-server*'
      ;;
    *) return 1 ;;
  esac
}

is_project_process() {
  local pid="$1" kind="$2" command cwd pattern matched=false
  command="$(ps -p "$pid" -o command= 2>/dev/null || true)"
  [[ -n "$command" ]] || return 1
  for pattern in $(service_patterns "$kind"); do
    case "$command" in
      $pattern) matched=true; break ;;
    esac
  done
  [[ "$matched" == true ]] || return 1
  case "$command" in
    *"$REPO_ROOT"*) return 0 ;;
  esac
  # 用相对路径启动时 ps 里看不到仓库路径，再看工作目录；
  # 此时命令已确认是本项目的 nest/next，不会误伤同名的其它进程。
  cwd="$(lsof -a -p "$pid" -d cwd -Fn 2>/dev/null | sed -n 's/^n//p' | head -n 1 || true)"
  [[ "$cwd" == "$REPO_ROOT" || "$cwd" == "$REPO_ROOT"/* ]]
}

stop_service() {
  local name="$1" port="$2" pidfile="$RUN_DIR/$1.pid" pid
  local stopped=false

  if [[ -f "$pidfile" ]]; then
    pid="$(cat "$pidfile" 2>/dev/null || true)"
    if [[ -n "$pid" ]] && process_alive "$pid"; then
      log "停止 ${name}（PID ${pid}）"
      terminate_tree "$pid" TERM
      stopped=true
    fi
    rm -f "$pidfile"
  fi

  # 没有 PID 文件（或进程已换过）时，按端口兜底回收本项目进程。
  local listener
  for listener in $(port_pids "$port"); do
    is_project_process "$listener" "$name" || fail "端口 $port 被非本项目进程占用（PID ${listener}：$(ps -p "$listener" -o command= 2>/dev/null)）"
    log "停止 ${name}（端口 ${port}，PID ${listener}）"
    terminate_tree "$listener" TERM
    stopped=true
  done

  if [[ "$stopped" == true ]]; then
    local deadline=$((SECONDS + 30))
    while ((SECONDS < deadline)); do
      [[ -z "$(port_pids "$port")" ]] && return 0
      sleep 1
    done
    for listener in $(port_pids "$port"); do
      terminate_tree "$listener" KILL
    done
  fi
  return 0
}

# 以独立进程组启动，便于整棵进程树一起回收（nest/next 都会派生子进程）。
launch() {
  local name="$1" workdir="$2" logfile="$3"
  shift 3
  (
    set -m
    cd "$workdir"
    nohup "$@" >>"$logfile" 2>&1 </dev/null &
    echo $! >"$RUN_DIR/$name.pid"
  )
  log "$name 已拉起（PID $(cat "$RUN_DIR/$name.pid")），日志：$logfile"
}

wait_for_http() {
  local name="$1" url="$2" pid="$3" timeout="$4" logfile="$5"
  local deadline=$((SECONDS + timeout))
  while ((SECONDS < deadline)); do
    if [[ -n "$pid" ]] && ! process_alive "$pid"; then
      tail -n 40 "$logfile" >&2 || true
      fail "$name 启动失败，请检查上述日志"
    fi
    if curl --noproxy '*' --connect-timeout 1 --max-time 3 -fsS "$url" >/dev/null 2>&1; then
      log "$name 已就绪：$url"
      return
    fi
    sleep 1
  done
  tail -n 40 "$logfile" >&2 || true
  fail "$name 就绪超时（${timeout}s）；日志：$logfile"
}

ensure_dependencies() {
  [[ -d "$REPO_ROOT/node_modules" ]] && return 0
  log "安装依赖（首次运行，可能需要几分钟）..."
  if [[ -f "$REPO_ROOT/package-lock.json" ]]; then
    npm ci --include=dev
  else
    npm install
  fi
}

check_ports_free() {
  local port name pid
  for pair in "api:$API_PORT" "web:$WEB_PORT"; do
    name="${pair%%:*}"
    port="${pair##*:}"
    for pid in $(port_pids "$port"); do
      is_project_process "$pid" "$name" || fail "端口 $port 被非本项目进程占用（PID ${pid}：$(ps -p "$pid" -o command= 2>/dev/null)），未继续启动 $name"
    done
  done
}

# ---------------------------------------------------------------- 启动服务
start_api() {
  rm -f "$API_LOG"
  : >>"$API_LOG"
  if [[ "$MODE" == "prod" ]]; then
    launch api "$REPO_ROOT/apps/api" "$API_LOG" node dist/main.js
  else
    launch api "$REPO_ROOT/apps/api" "$API_LOG" \
      "$REPO_ROOT/node_modules/.bin/nest" start --watch
  fi
  wait_for_http "API" "http://127.0.0.1:$API_PORT/health" "$(cat "$RUN_DIR/api.pid")" 180 "$API_LOG"
}

start_web() {
  rm -f "$WEB_LOG"
  : >>"$WEB_LOG"
  if [[ "$MODE" == "prod" ]]; then
    launch web "$REPO_ROOT/apps/web" "$WEB_LOG" \
      "$REPO_ROOT/node_modules/.bin/next" start -H "$WEB_HOST" -p "$WEB_PORT"
  else
    launch web "$REPO_ROOT/apps/web" "$WEB_LOG" \
      "$REPO_ROOT/node_modules/.bin/next" dev -H "$WEB_HOST" -p "$WEB_PORT"
  fi
  wait_for_http "Web" "http://127.0.0.1:$WEB_PORT/" "$(cat "$RUN_DIR/web.pid")" 240 "$WEB_LOG"
}

build_if_needed() {
  [[ "$MODE" == "prod" ]] || return 0
  log "构建 API 与 Web（生产模式）..."
  (cd "$REPO_ROOT" && npm run build)
}

# ---------------------------------------------------------------- 子命令
cmd_up() {
  require_commands
  load_env
  detect_runtime
  mkdir -p "$RUN_DIR"

  ensure_postgres
  wait_for_postgres

  ensure_dependencies
  # 依赖装好后再验主机侧连通性：unix socket 就绪不代表端口转发可用。
  verify_db_port
  # 先构建：--prod 构建失败时保留旧进程继续对外服务。
  build_if_needed
  # 再停本项目旧进程（stop_service 只会动本项目，遇到外来进程立即报错），
  # 最后确认端口确实空出来；顺序反了会把本项目的旧进程误判成占用。
  stop_service api "$API_PORT"
  stop_service web "$WEB_PORT"
  check_ports_free

  start_api
  start_web

  printf '\n'
  log "启动完成（模式：$([[ "$MODE" == "prod" ]] && echo 生产 || echo 开发)）"
  log "Web：http://127.0.0.1:$WEB_PORT"
  log "API：http://127.0.0.1:$API_PORT/health"
  log "数据库：$CONTAINER_RUNTIME 容器 ${POSTGRES_CONTAINER}（127.0.0.1:${POSTGRES_PORT}）"
  log "停止：scripts/start.sh down    日志：scripts/start.sh logs"
}

cmd_down() {
  load_env
  stop_service web "$WEB_PORT"
  stop_service api "$API_PORT"
  if [[ "$WITH_DB" == true ]]; then
    detect_runtime
    if container_alive; then
      log "停止 PostgreSQL 容器：$POSTGRES_CONTAINER"
      local rc=0
      run_with_timeout 120 "$CONTAINER_RUNTIME" stop "$POSTGRES_CONTAINER" >/dev/null || rc=$?
      timed_out "$rc" && runtime_timeout_hint 120
      ((rc == 0)) || fail "停止 PostgreSQL 容器失败（退出码 $rc）"
    else
      log "PostgreSQL 容器未在运行"
    fi
  fi
  log "已停止"
}

cmd_status() {
  load_env
  detect_runtime
  local runtime_state
  runtime_state="$(container_state)"
  printf '容器运行时：%s\n' "$CONTAINER_RUNTIME"
  case "$runtime_state" in
    true) printf 'PostgreSQL ：运行中（%s，127.0.0.1:%s）\n' "$POSTGRES_CONTAINER" "$POSTGRES_PORT" ;;
    false) printf 'PostgreSQL ：已停止（%s）\n' "$POSTGRES_CONTAINER" ;;
    *) printf 'PostgreSQL ：容器不存在（%s）\n' "$POSTGRES_CONTAINER" ;;
  esac

  local name port pidfile pid health key
  for pair in "API:$API_PORT" "Web:$WEB_PORT"; do
    name="${pair%%:*}"
    port="${pair##*:}"
    key="$(printf '%s' "$name" | tr '[:upper:]' '[:lower:]')"
    pidfile="$RUN_DIR/$key.pid"
    pid="$(cat "$pidfile" 2>/dev/null || true)"
    health="未响应"
    if [[ "$name" == "API" ]]; then
      curl --noproxy '*' --connect-timeout 1 --max-time 2 -fsS "http://127.0.0.1:$port/health" >/dev/null 2>&1 && health="健康"
    else
      curl --noproxy '*' --connect-timeout 1 --max-time 2 -fsS "http://127.0.0.1:$port/" >/dev/null 2>&1 && health="健康"
    fi
    if [[ -z "$pid" ]] || ! process_alive "$pid"; then
      # PID 文件丢失时退回按端口判断，避免把正在运行的实例报成“未运行”。
      pid="$(port_pids "$port" | head -n 1)"
      if [[ -n "$pid" ]] && is_project_process "$pid" "$key"; then
        printf '%s：运行中（PID %s，端口 %s，%s）\n' "$name" "$pid" "$port" "$health"
        continue
      fi
      printf '%s：未运行（端口 %s，%s）\n' "$name" "$port" "$health"
      continue
    fi
    printf '%s：运行中（PID %s，端口 %s，%s）\n' "$name" "$pid" "$port" "$health"
  done
}

cmd_logs() {
  if [[ "${LOG_TARGET:-}" == "api" ]]; then
    exec tail -n 50 -f "$API_LOG"
  elif [[ "${LOG_TARGET:-}" == "web" ]]; then
    exec tail -n 50 -f "$WEB_LOG"
  fi
  exec tail -n 50 -f "$API_LOG" "$WEB_LOG"
}

main() {
  parse_args "$@"
  case "$COMMAND" in
    up) cmd_up ;;
    down) cmd_down ;;
    restart) cmd_down; cmd_up ;;
    status) cmd_status ;;
    logs) cmd_logs ;;
    *) fail "未知命令：$COMMAND" ;;
  esac
}

main "$@"
