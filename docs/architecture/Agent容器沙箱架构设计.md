# Agent 容器沙箱架构设计方案

> **文档状态**：已实施（默认 `node:22-alpine` 镜像；远端 Linux 复用宿主机 Docker，本地 macOS 复用 Podman）  
> **适用范围**：`apps/api` 智能报告助手运行时（[agent/](file:///Users/tao/work/market-analyst-assistant/apps/api/src/agent)）、本地开发（macOS Podman）与生产环境（Linux 混合部署 Docker / Podman）  
> **前置基线**：智能报告助手已完成基于 `@earendil-works/pi-agent-core` 最小运行 Loop 内核、系统工具集（`read` / `write` / `edit` / `bash` / `grep` / `ls`）、多租户工作区与 `intel` 域桥接的重构，并取消步数限制改为 1 小时总超时。

---

## 1. 背景与现状分析

### 1.1 当前实现与安全短板

当前智能报告助手的隔离机制分为两层：

| 工具类别 | 当前实现位置 | 隔离机制 | 局限性 |
| --- | --- | --- | --- |
| 文件工具（`read` / `write` / `edit` / `grep` / `ls`） | [workspace-guard.ts](file:///Users/tao/work/market-analyst-assistant/apps/api/src/agent/workspace/workspace-guard.ts) | `realpath` 校验防路径穿越与 Symlink 逃逸；强制仅 `reports/` 与 `scratch/` 可写；单文件 2MB / 工作区 50MB 配额 | 仅覆盖文件工具本身，无法约束 `bash` 子进程 |
| 命令工具（`bash`） | [bash.tool.ts](file:///Users/tao/work/market-analyst-assistant/apps/api/src/agent/tools/bash.tool.ts) | 默认 `auto`：Linux 有 `bwrap` 时用 `bubblewrap`；否则回退 `basic`（宿主机 `/bin/sh` + 清空敏感环境变量 + `cwd=工作区` + 单次 Token UDS 桥接） | ① **`basic` 模式无内核隔离**：虽不泄露 `DATABASE_URL` 等环境变量，但子进程仍可读取宿主机可读路径、查看其他租户工作区目录、发起内网 SSRF 或耗尽 CPU/内存；<br>② **`bwrap` 依赖平台**：macOS 不可用，部分受限 Linux 环境未安装或禁用 userns；<br>③ **`restricted` 模式能力受限**：纯 Node 模拟不支持 `sed`/`awk`/`python3` 等常用数据分析工具 |

### 1.2 容器沙箱的可行性与环境契合度

引入 **Docker / Podman 容器沙箱** 非常契合本项目的实际运行形态：

1. **生产环境无 Docker-in-Docker 负担**：根据 [远程部署与运维指南.md](../operations/远程部署与运维指南.md)，生产采用混合部署——NestJS API 与 Next.js Web 直接运行在 Linux 宿主机（systemd 托管），宿主机已安装 Docker Engine，可直接调度隔离容器。
2. **本地开发已具备 Podman 环境**：macOS 本地已安装 Podman 6.1.1（`wec-sandbox` applehv 虚拟机），支持 rootless 容器运行。
3. **Docker 与 Podman CLI 高度同构**：`run`、`exec`、`rm`、`ps`、`inspect`、`-v`、`--memory`、`--cpus`、`--pids-limit`、`--cap-drop`、`--security-opt` 等核心参数完全兼容，一套运行时封装即可同时覆盖**本地 Podman**与**生产 Docker / Podman**。

### 1.3 设计目标

1. **内核级多租户强隔离**：每个会话容器仅能看见自身 `/workspace`，无法访问宿主机文件系统、其他租户目录、宿主机环境变量或内网数据库。
2. **完整 POSIX 工具链**：容器内自由运行 `bash`、`sed`、`awk`、`jq`、`rg`、`python3`、`node`、管道与重定向，消除模型执行文本处理与统计分析时的命令报错。
3. **低延迟复用与自动回收**：按会话复用常驻容器（单次 `bash` 走 `exec` 毫秒级执行），配合空闲 TTL、并发上限与孤儿容器清理，避免资源泄漏。
4. **宿主机文件工具零开销协同**：`read`/`write`/`edit`/`grep`/`ls` 继续由宿主机直访同一绑定挂载目录，与容器内 `/workspace` 实时同步。
5. **跨平台一致体验**：自动兼容 **Linux Docker（`--network=none` + UDS 桥接）** 与 **macOS Podman（`host.containers.internal` + 单次 Token HTTP 桥接）**。

---

## 2. 总体架构与职责边界

```text
┌────────────────────────────────────────────────────────────────────────────┐
│                        宿主机 NestJS API 进程                               │
│                                                                            │
│  AgentService ──→ PiAgentRunner (@earendil-works/pi-agent-core)            │
│                        │                                                   │
│        ┌───────────────┴────────────────────┐                              │
│        ▼                                    ▼                              │
│  文件工具 (read/write/edit/grep/ls)    命令工具 (bash)                       │
│  └─ WorkspacePathGuard 宿主机直读写     └─ ContainerSandboxService          │
│        │                                    │  (docker / podman exec)      │
│        │                                    │  注入单次 INTEL_BRIDGE_TOKEN  │
│        ▼                                    ▼                              │
│  ┌─────────────────────────┐          ┌──────────────────────────────────┐ │
│  │ 会话工作区目录 (Host FS) │◀─ bind ─▶│ 会话专属隔离容器 (wec-agent-xxx)   │ │
│  │  ├─ WORKSPACE.md   (:ro)│          │  /workspace                      │ │
│  │  ├─ skills/        (:ro)│          │  ├─ WORKSPACE.md   (只读)         │ │
│  │  ├─ meta/          (:ro)│          │  ├─ skills/        (只读)         │ │
│  │  ├─ articles/      (:ro)│          │  ├─ meta/          (只读)         │ │
│  │  ├─ reports/       (:rw)│          │  ├─ articles/      (只读)         │ │
│  │  └─ scratch/       (:rw)│          │  ├─ reports/       (可写)         │ │
│  └─────────────────────────┘          │  └─ scratch/       (可写)         │ │
│                                       │                                  │ │
│  ┌─────────────────────────┐          │  /usr/local/bin/intel ───────────┼─┘
│  │ IntelBridgeService      │◀─────────┘  Linux: UDS (/run/wec-bridge)    │
│  │  - 校验 256-bit Token    │            macOS Podman: HTTP Loopback      │
│  │  - 绑定 tenantId/userId │                                              │
│  │  - 校验 canWriteReports │          容器加固约束:                        │
│  └───────────┬─────────────┘          - --cap-drop=ALL                   │
│              ▼                        - --security-opt=no-new-privileges │
│   PostgreSQL + ReportsService         - --memory=512m --cpus=1           │
│   (唯一业务事实源，容器永不直连)        - --pids-limit=128                 │
│                                       - Linux 默认 --network=none        │
└────────────────────────────────────────────────────────────────────────────┘
```

### 核心边界约定

1. **数据库与密钥永不进容器**：容器内没有任何 `DATABASE_URL`、`SETTINGS_ENCRYPTION_KEY`、OIDC Secret 或 LLM API Key，也不具备访问 PostgreSQL 网络的能力。
2. **只读区内核级保护**：`skills/`、`meta/`、`articles/`、`WORKSPACE.md` 在容器内以只读方式（`:ro`）挂载；容器内即使执行 `rm -rf articles/` 也会被内核直接拒绝。而宿主机 `IntelBridgeService` 运行在宿主机侧，仍可正常向 `meta/` 与 `articles/` 写入最新物化数据，容器内立即可见。
3. **容器完全无状态可重建**：所有持久化对话与研报保存在 PostgreSQL，工作副本保存在宿主机工作区目录。容器随时被 TTL 回收或异常退出，下一次 `bash` 调用自动重新拉起容器并挂回同一工作区，对上层对话完全无感。

---

## 3. 容器运行时抽象与跨平台适配

### 3.1 运行时自动探测（`ContainerRuntimeAdapter`）

通过环境变量 `AGENT_CONTAINER_RUNTIME` 控制底层引擎（默认 `auto`）：

| 配置值 | 行为 |
| --- | --- |
| `auto`（默认） | 按宿主机环境自动探测：若设置 `podman` 可用或 macOS 优先探测 `podman` → `docker`；Linux 优先探测 `docker` → `podman`。探测不仅检查 `--version`，还执行一次轻量 `info` 确认守护进程 / Podman Machine 处于运行状态 |
| `docker` | 强制使用 `docker` CLI |
| `podman` | 强制使用 `podman` CLI |

在 [bash.tool.ts](file:///Users/tao/work/market-analyst-assistant/apps/api/src/agent/tools/bash.tool.ts) 中，已彻底移除早期的无容器模式（`restricted` 手写命令白名单、`bwrap` 与 `basic` 宿主机子进程），`bash` 工具**仅通过 `ContainerSandboxService` 在隔离容器内执行真实 Shell**；当容器运行时或镜像未就绪时直接显式报错，绝不静默降级到宿主机执行。

### 3.2 容器启动安全加固参数对照

拉起会话常驻容器时的标准参数：

```bash
<docker|podman> run -d \
  --init \
  --name wec-agent-<shortHash> \
  --label app=wec-work-agent \
  --label tenant=<safeTenantId> \
  --label conversation=<safeConvId> \
  --label owner_pid=<hostNodePid> \
  --cap-drop=ALL \
  --security-opt=no-new-privileges:true \
  --memory=512m \
  --memory-swap=512m \
  --cpus=1 \
  --pids-limit=128 \
  --read-only \
  --tmpfs /tmp:rw,noexec,nosuid,size=64m \
  --tmpfs /home/sandbox:rw,nosuid,size=16m \
  --workdir /workspace \
  -v <workspaceDir>/reports:/workspace/reports:rw \
  -v <workspaceDir>/scratch:/workspace/scratch:rw \
  -v <workspaceDir>/articles:/workspace/articles:ro \
  -v <workspaceDir>/meta:/workspace/meta:ro \
  -v <workspaceDir>/skills:/workspace/skills:ro \
  -v <workspaceDir>/WORKSPACE.md:/workspace/WORKSPACE.md:ro \
  <network & bridge flags> \
  <uid/gid mapping flags> \
  wec-agent-sandbox:latest \
  sleep infinity
```

> **设计亮点**：通过 `--read-only` 根文件系统 + **按子目录分别挂载 `:rw` 与 `:ro`**，即便模型在 `bash` 中尝试写入 `/etc`、`/usr`、`/workspace/articles` 或 `/workspace/skills`，都会被 Linux VFS 内核直接拦截，与宿主机 `WorkspacePathGuard` 形成双保险。

### 3.3 Linux Docker 与 macOS Podman 差异处理

| 差异点 | Linux Docker（生产） | macOS Podman（本地 `wec-sandbox` VM） |
| --- | --- | --- |
| **网络隔离** | 默认 `--network=none`，彻底断网，杜绝 SSRF 与数据外泄 | 使用 Podman 默认 user-mode 网络（仅用于访问 `host.containers.internal` 的一次性 HTTP Bridge），可通过环境变量覆写 |
| **`intel` 桥接通道** | **UDS 模式**：挂载宿主机 `<bridgeDir>` 到 `/run/wec-bridge`，每次 run 在其中监听 `intel.sock` | **HTTP 模式**：宿主机监听 `127.0.0.1:<随机端口>`（或 `0.0.0.0` 配合 Token 强鉴权），容器经 `http://host.containers.internal:<port>/rpc` 访问 |
| **文件属主 UID/GID** | 传入 `--user <process.getuid()>:<process.getgid()>`，保证容器写入 `reports/` 与 `scratch/` 的文件归属 `market-analyst` 用户，宿主机无权限冲突 | macOS Podman rootless + applehv virtiofs 自动映射宿主机当前用户权限（不强制宿主机 UID，使用镜像内普通用户或 `--userns=keep-id`） |
| **工作区默认根路径** | `/var/lib/market-analyst/workspaces`（或 `AGENT_WORKSPACE_ROOT`） | `~/.cache/wec-work-agent-workspaces`（**避免使用 macOS `os.tmpdir()` 的 `/var/folders/...`**，确保 applehv VM 100% 可挂载） |

---

## 4. 双模 `intel` 域桥接设计

### 4.1 解决常驻容器与单次 Run Token 的协同问题

由于会话容器是**跨轮次复用的常驻容器**，不能在每次 `run()` 时通过 `-v` 重新挂载不同的宿主机 `.sock` 文件。采用**会话级挂载点 + 按次轮换凭据**方案：

1. **UDS 传输模式（Linux Docker / Linux Podman）**：
   - 每个会话在工作区外创建专用桥接目录 `<bridgeRoot>/<safeTenant>/<safeConv>/`（权限 `0o700`），容器启动时固定挂载到 `/run/wec-bridge`。
   - 每次 `AgentService.run()` 启动时，[intel-bridge.service.ts](file:///Users/tao/work/market-analyst-assistant/apps/api/src/agent/workspace/intel-bridge.service.ts) 在该目录下监听 `intel.sock` 并生成一次性 256-bit 随机 `token`。
   - 每次 `docker/podman exec` 通过 `-e INTEL_BRIDGE_SOCK=/run/wec-bridge/intel.sock -e INTEL_BRIDGE_TOKEN=<token>` 传入凭据；`run()` 结束时立即关闭监听并删除 `intel.sock`。
2. **HTTP 传输模式（macOS Podman 自动启用）**：
   - 每次 `AgentService.run()` 启动时，`IntelBridgeService` 在宿主机绑定随机可用端口的临时 HTTP 服务（`server.listen(0, bindHost)`），生成 256-bit 随机 `token`。
   - 每次 `podman exec` 通过 `-e INTEL_BRIDGE_URL=http://host.containers.internal:<port>/rpc -e INTEL_BRIDGE_TOKEN=<token>` 传入凭据。
   - 安全约束：
     - 所有请求强制执行 `timingSafeEqual` 校验 `Authorization: Bearer <token>`；
     - 仅受理 `POST /rpc`，请求体上限 256KB；
     - `run()` 结束（成功、异常、中止或超时）立即 `server.close()` 销毁端口与 Token；
     - 对 `bindHost` 可配置为 `127.0.0.1`（Podman applehv user-mode networking 的 `host.containers.internal` 路由至宿主机回环，启动探测时自动验证连通性）。

### 4.2 `intel-cli.mjs` 统一双通道客户端

更新 [intel-cli.mjs](file:///Users/tao/work/market-analyst-assistant/apps/api/src/agent/cli/intel-cli.mjs) 并打入镜像 `/usr/local/bin/intel`：
- 若存在 `INTEL_BRIDGE_SOCK`：走 `http.request({ socketPath, path: "/rpc", ... })`；
- 否则若存在 `INTEL_BRIDGE_URL`：走 `http.request(INTEL_BRIDGE_URL, ...)`；
- 均附带 `Authorization: Bearer ${INTEL_BRIDGE_TOKEN}`，标准输出/退出码与当前完全一致。

---

## 5. 会话容器生命周期、并发中止与垃圾回收

### 5.1 容器生命周期状态机

```text
  首次执行 bash                 复用 exec                    空闲超时 / 删除会话 / 进程退出
 ───────────────▶ [creating] ──────────────▶ [running] ──────────────────────────────────▶ [removed]
                    (按 convId 加锁防并发)      │                                               ▲
                                               └──── 健康检查失败 / 进程异常 ──▶ rm -f 重建 ─────┘
```

1. **按需懒创建（Lazy Start）**：只有会话实际调用 `bash` 工具时才拉起容器；纯问答或仅 `read`/`grep` 的会话零容器开销。
2. **会话级创建锁**：`ContainerSandboxService` 维护 `Map<string, Promise<ContainerHandle>>`，同一会话并发进入时复用同一创建 Promise。
3. **Exec 精确中止（适配前端「停止生成」与 1 小时超时）**：
   - 仅杀死宿主机的 `docker exec` / `podman exec` 客户端进程**不会**自动杀死容器内的工作进程，容易留下死循环孤儿进程。
   - 解法：为每次 `exec` 分配独立标记，包装命令启动独立进程组并记录容器内 PID（如 `/tmp/.exec-<id>.pid`）；当 `AbortSignal` 触发或单条命令超时时，立即异步执行 `<runtime> exec <container> sh -c 'kill -TERM -$(cat /tmp/.exec-<id>.pid) 2>/dev/null; sleep 0.2; kill -KILL -$(cat /tmp/.exec-<id>.pid) 2>/dev/null'` 清理整棵进程树；若清理失败则直接 `rm -f` 销毁该会话容器（下次自动重建）。
4. **四重垃圾回收机制**：
   - **删除会话回收**：`AgentService.deleteConversation` 同步销毁对应容器并清理工作区与 bridge 目录。
   - **空闲 TTL 回收**：后台定时任务每 5 分钟扫描，超过 `AGENT_CONTAINER_IDLE_TTL_MIN`（默认 30 分钟）无活动的容器自动 `rm -f`（工作区目录仍按 `AGENT_WORKSPACE_TTL_HOURS=24` 保留，下次恢复对话无缝重建容器）。
   - **并发配额 LRU 回收**：全局活跃沙箱容器数超过 `AGENT_CONTAINER_MAX_COUNT`（默认 20）时，按最近活跃时间优先淘汰空闲容器；若全部处于运行中则返回明确繁忙提示。
   - **进程启停兜底**：API `OnModuleInit` 启动时按 `--label app=wec-work-agent` 扫描清理上次崩溃遗留的孤儿容器；`OnModuleDestroy` 优雅退出时清理当前进程创建的全部沙箱容器。

---

## 6. 专用沙箱镜像设计

新增 `deploy/sandbox/Dockerfile`，保持镜像精简（~160–220MB）、内置标准分析工具链与 `intel` CLI、以非 root 用户运行：

```dockerfile
FROM node:22-alpine

RUN apk add --no-cache \
      bash \
      coreutils \
      findutils \
      gawk \
      grep \
      jq \
      python3 \
      ripgrep \
      sed \
    && addgroup -S sandbox \
    && adduser -S -G sandbox -h /home/sandbox sandbox \
    && mkdir -p /workspace /run/wec-bridge \
    && chown -R sandbox:sandbox /workspace /home/sandbox

COPY apps/api/src/agent/cli/intel-cli.mjs /usr/local/lib/wec-intel/intel-cli.mjs
RUN printf '#!/bin/sh\nexec node /usr/local/lib/wec-intel/intel-cli.mjs "$@"\n' > /usr/local/bin/intel \
    && chmod 0755 /usr/local/bin/intel /usr/local/lib/wec-intel/intel-cli.mjs

USER sandbox
WORKDIR /workspace
CMD ["sleep", "infinity"]
```

> 若后续需要让 Agent 用 Python 做更复杂的表格/统计分析（如 `pandas` / `openpyxl`），可单独扩展一层可选镜像标签（如 `wec-agent-sandbox:py312`），基础默认镜像保持 Alpine 精简以秒级冷启动。

### 本地与生产构建命令

```bash
# 本地 macOS (Podman)
podman build -t wec-agent-sandbox:latest -f deploy/sandbox/Dockerfile .

# 生产 Linux (Docker)
docker build -t wec-agent-sandbox:latest -f deploy/sandbox/Dockerfile .
```

---

## 7. 配置项与生产运维方案

### 7.1 环境变量规划

| 变量名 | 默认值 | 说明 |
| --- | --- | --- |
| `AGENT_CONTAINER_RUNTIME` | `auto` | `auto` / `docker` / `podman` |
| `AGENT_CONTAINER_IMAGE` | `wec-agent-sandbox:latest` | 沙箱镜像名称 |
| `AGENT_CONTAINER_MEMORY` | `512m` | 单容器内存上限 |
| `AGENT_CONTAINER_CPUS` | `1` | 单容器 CPU 核数上限 |
| `AGENT_CONTAINER_PIDS_LIMIT` | `128` | 单容器最大进程/线程数（防 Fork 炸弹） |
| `AGENT_CONTAINER_NETWORK` | Linux: `none` / macOS Podman: `auto` | 容器网络模式 |
| `AGENT_CONTAINER_IDLE_TTL_MIN` | `30` | 空闲容器回收时间（分钟） |
| `AGENT_CONTAINER_MAX_COUNT` | `20` | 宿主机最大同时存活沙箱容器数 |
| `AGENT_WORKSPACE_ROOT` | macOS 容器模式 `~/.cache/wec-work-agent-workspaces`；其余 `os.tmpdir()` | 会话工作区根目录 |

### 7.2 生产服务器权限与部署对接

参考 [远程部署与运维指南.md](../operations/远程部署与运维指南.md)，生产 API 以专用系统用户 `market-analyst` 运行。启用容器沙箱时有两种宿主机权限方案：

| 方案 | 做法 | 安全评估 | 运维复杂度 |
| --- | --- | --- | --- |
| **方案 A：生产安装 Rootless Podman（安全推荐）** | 为 `market-analyst` 配置 rootless Podman，无宿主机 root 提权面 | **最高**：即使 API 进程本身被攻破，也无法借 Docker Daemon 提权为宿主机 root | 中（首次 `deploy:init` 安装 `podman` 并配置 `subuid/subgid`） |
| **方案 B：复用宿主机 Docker Engine（最简落地）** | 执行 `usermod -aG docker market-analyst` 并重启 systemd 服务 | 中高：沙箱内 Agent 被强隔离；但 `market-analyst` 宿主机用户本身具备调用 Docker Daemon 权限 | **最低**：复用现有宿主机 Docker，零额外组件 |

同时可在 `scripts/deploy.sh` 中增加沙箱镜像构建/更新步骤（仅在 `deploy/sandbox/Dockerfile` 或 `intel-cli.mjs` 变更时触发重建）。

---

## 8. 代码模块规划与实施路线

### 8.1 新增与变更文件清单

```text
deploy/
└── sandbox/
    └── Dockerfile                                # 轻量沙箱镜像定义

apps/api/src/agent/
├── agent.module.ts                               # 注册 ContainerSandboxService
├── agent.service.ts                              # deleteConversation 时联动销毁容器
├── cli/
│   └── intel-cli.mjs                             # 同时支持 INTEL_BRIDGE_SOCK 与 INTEL_BRIDGE_URL
├── workspace/
│   ├── workspace.service.ts                      # 容器模式下默认工作区路径与 bridgeDir 管理
│   └── intel-bridge.service.ts                   # 新增 UDS 固定目录监听 + Ephemeral HTTP 双模桥接
└── tools/
    ├── container-sandbox.service.ts              # 容器运行时探测、会话容器池、exec/中止、TTL & 孤儿回收
    ├── bash.tool.ts                              # 新增 container 模式执行分支
    └── system-tools.factory.ts                   # 注入 ContainerSandboxService

apps/api/test/
├── container-sandbox.spec.ts                     # 容器命令参数构造、并发锁、LRU 淘汰、中止清理单测
└── intel-bridge.spec.ts                          # 补充 HTTP Bridge Token 鉴权与 UDS 目录模式单测
```

### 8.2 分阶段实施与验收清单

1. **阶段一：镜像与双模桥接**
   - 新增 `deploy/sandbox/Dockerfile` 并在本地 Podman 成功构建 `wec-agent-sandbox:latest`。
   - 改造 `intel-cli.mjs` 与 `IntelBridgeService` 支持 UDS 目录模式与 Ephemeral HTTP 模式，单测覆盖 Token 校验与端口销毁。
2. **阶段二：`ContainerSandboxService` 与 `bash.tool.ts` 接入**
   - 实现运行时自动探测（`podman` / `docker`）、会话级常驻容器复用、进程组中止清理与四重 GC。
   - 接入 `bash.tool.ts` 的 `container` 与 `auto` 策略，并在 `AgentService.deleteConversation` 联动回收容器。
3. **阶段三：本机 Podman 端到端实测与安全验收**
   - 在本机 `podman`（`wec-sandbox` VM）上实测以下场景：
     - `bash("intel groups")` / `intel articles search` / `sed` / `awk` / `jq` / `python3` 正常执行并同步物化到宿主机 `articles/`；
     - 容器内 `write`/`edit` 或 `echo > reports/draft.md` 与宿主机 `read`/`edit` 实时双向可见；
     - 容器内尝试 `rm -rf articles/`、`echo x > skills/intel-cli/SKILL.md`、`cat /etc/shadow`、`env` 检查均被内核/隔离阻断且零密钥泄露；
     - 发起长命令（如 `sleep 60`）后点击前端「停止生成」，验证容器内进程立即被杀且不残留孤儿进程；
     - 删除会话或超过空闲 TTL 后，验证 `podman ps -a` 中对应容器已自动清理。
4. **阶段四：生产部署集成**
   - 补充 `deploy/production.env.example`、`.env.example` 与 `scripts/deploy.sh` 镜像构建钩子，更新 [远程部署与运维指南.md](../operations/远程部署与运维指南.md)。
