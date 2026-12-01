# 智能报告助手架构设计：Pi Agent 最小运行 Loop 内核 + 系统工具

> **文档状态**：已实施（基线提交 `437cae4`、`5ba3aa6`、`063f772`、`654d3d9`）  
> **适用范围**：`apps/api`（`agent` / `llm` 模块）、`deploy/sandbox` 与 `apps/web`（智能报告助手工作台）  
> **前置基线**：已完成多租户与细粒度权限架构（见 [多租户与权限架构设计](./多租户与权限架构设计.md)）。  
> **关联文档**：会话级容器沙箱的运行时探测、加固参数、双模桥接底层机制与四重回收详见 [Agent 容器沙箱架构设计](./Agent容器沙箱架构设计.md)（遵循文档中心单一事实来源原则，本篇聚焦内核、工具契约、工作区、流式协议与前端交互）。

本方案将智能报告助手从早期手写 8 轮循环 + 8 个硬编码业务工具，重构为基于 **`@earendil-works/pi-agent-core` 最小运行 Loop 内核 + 最小系统工具集（`read` / `write` / `edit` / `bash` / `grep` / `ls`）+ 会话隔离工作区 + `intel` 域桥接 CLI + 渐进式 Skills** 的架构，在大幅提升长研报局部修订与跨文章分析能力的同时，严格守住多租户隔离、RBAC 权限与 PostgreSQL 单一事实来源边界。

---

## 1. 重构背景与演进对比

| 维度 | 重构前（旧实现） | 重构后（当前已实施） |
| --- | --- | --- |
| **执行循环** | `AgentService.run()` 手写 `for (let turn = 0; turn < 8; turn++)`，将 LLM 调用、工具分发、落库与进度组装强耦合 | 接入 **`@earendil-works/pi-agent-core`** 的 `runAgentLoop` 最小事件驱动内核，彻底解耦循环与业务；支持 `AbortSignal` 实时中止、`tool_execution_update` 增量输出、`beforeToolCall` / `afterToolCall` / `steering` / `followUp` 扩展点 |
| **运行边界** | 固定 8 轮步数硬上限，复杂专题研究容易提前终止 | 取消固定步数上限，改为默认 **1 小时总超时（`AGENT_RUN_TIMEOUT_MS=3600000`）** + 手动「停止生成」；联动放宽 API `requestTimeout`、Next.js `proxyTimeout` 并增加 25s NDJSON `ping` 保活 |
| **上下文管理** | 仅 `ORDER BY message_order DESC LIMIT 80` 简单截断，大文章检索后上下文迅速膨胀 | 引入 Pi `transformContext` / `convertToLlm` 管线（[context-compactor.ts](../../apps/api/src/agent/kernel/context-compactor.ts)），保护近期消息、折叠早期超大工具输出并按原子交互单元安全裁剪 |
| **工具范式** | 原 `agent-tools.service.ts` 硬编码 8 个业务工具；微调报告必须整篇重写 `contentMarkdown`（最高 20 万字符），`search_articles` 上限 30 篇且仅支持单关键词 `ILIKE` | 收敛为 **6 个最小系统原语（`read` / `write` / `edit` / `bash` / `grep` / `ls`）** + 会话工作区 + 受控 `intel` CLI + `skills/*.md` 渐进式披露；存量报告通过 `pull → read → edit → update` 实现精准局部 Diff 修订，文章检索批量物化至 `articles/` 支持任意 POSIX / Python / Node 交叉统计 |
| **安全隔离** | 业务工具直连 DB，无工作区概念 | 宿主机 `WorkspacePathGuard` 守卫文件工具 + Docker/Podman 会话级只读/可写隔离容器执行 `bash` + 单次 256-bit Bearer Token 域桥接，容器永不接触 `DATABASE_URL` 与任何密钥 |
| **副作用感知** | 循环内硬编码判断 `create_report` / `update_report` 工具名 | `IntelBridgeService` 内部执行报告入库后直接通过 `onReportSaved` 回调回传 `activeReportId` / `activeReportTitle`，内核完全无业务耦合 |

---

## 2. 目标架构总览

系统分为 5 层，**内核与业务彻底解耦**，**模型仅面对最小系统工具集**，**多租户数据库访问完全收口在宿主机 `IntelBridgeService` 中**：

```mermaid
flowchart TD
    UI["前端 AgentView + AgentProcessFold (NDJSON 流 + 25s ping + 停止按钮)"] --> CTRL["AgentController / AgentService (会话锁、AbortController、持久化、事件映射)"]
    CTRL --> KERNEL["PiAgentRunner -> @earendil-works/pi-agent-core (runAgentLoop / AgentEvent / 1h 超时)"]
    KERNEL --> CTX["上下文管线: compactAgentContext (transformContext) -> defaultConvertToLlm"]
    CTX --> STREAM["pi-llm-stream-adapter (streamFn) -> LlmService (动态 DB 配置 + reasoning_content)"]
    KERNEL --> TOOLS["最小系统工具集: read / write / edit / grep / ls / bash"]
    TOOLS --> FGUARD["WorkspacePathGuard (宿主机直读写文件工具)"]
    TOOLS --> SANDBOX["ContainerSandboxService (Docker / Podman 会话隔离容器执行 bash)"]
    FGUARD --> WS["会话隔离工作区: WORKSPACE.md / skills / meta / articles (:ro) + reports / scratch (:rw)"]
    SANDBOX --> WS
    SANDBOX -. "intel CLI (Linux UDS / macOS HTTP + 256-bit Bearer Token)" .-> BRIDGE["IntelBridgeService (强制 tenantId / userId / canWriteReports + onReportSaved)"]
    BRIDGE --> PG["PostgreSQL + ReportsService (唯一业务事实源)"]
```

### 典型任务（存量报告精准局部修订）执行流

```mermaid
sequenceDiagram
    participant U as 用户 / AgentView
    participant S as AgentService
    participant K as PiAgentRunner (runAgentLoop)
    participant T as 系统工具 (read/edit/bash)
    participant C as 会话容器 (Docker/Podman)
    participant B as IntelBridgeService (UDS/HTTP + Token)
    participant DB as PostgreSQL / ReportsService

    U->>S: POST /messages/stream ("把昨天日报的风险部分补充3条")
    S->>S: ensureWorkspace + 注册 AbortController + 启动 25s ping 保活
    S->>K: runAgentLoop(prompts, context, config, onEvent, combinedSignal, streamFn)
    K-->>U: status / assistant_start / thinking_delta
    K->>T: bash("intel reports list --limit 5")
    T->>C: execCommand (签发单次 Token + 启动 Bridge + 注入 env)
    C->>B: intel CLI -> /rpc (Bearer Token)
    B->>DB: 按 tenantId 查询报告列表并落盘 reports/index.json
    B-->>C: 紧凑列表 + intelSummary
    C-->>K: toolResult
    K->>T: bash("intel reports pull rpt_xxx")
    T->>C: 拉取正文 -> 物化至 reports/rpt_xxx.md
    K->>T: read("reports/rpt_xxx.md", offset, limit)
    K->>T: edit("reports/rpt_xxx.md", oldText, newText)
    Note right of T: 宿主机精确局部替换并回传 Compact Diff，无需重写全文
    K->>T: bash("intel reports update rpt_xxx --file reports/rpt_xxx.md --instruction '...'")
    C->>B: 校验 canWriteReports -> ReportsService.updateReport(..., "agent")
    B-->>S: onReportSaved 精确记录 activeReportId / activeReportTitle
    K-->>U: 最终精简回复 + done(conversation + active_report)
    S->>S: 关闭 Bridge 销毁 Token + 持久化消息与 process 轨迹
```

---

## 3. 核心模块详细设计

### 3.1 Pi 最小运行 Loop 内核（`apps/api/src/agent/kernel/`）

1. **官方内核集成与 CJS/ESM 桥接**：
   - 直接引入 **`@earendil-works/pi-agent-core`**（[apps/api/package.json](../../apps/api/package.json#L13)，传递依赖 `@earendil-works/pi-ai`），底层调用 **`runAgentLoop`**（[pi-agent-runner.ts](../../apps/api/src/agent/kernel/pi-agent-runner.ts#L131)），配置 `toolExecution: "sequential"` 与 `finishTurn` 回调；工具参数直接使用标准 JSON Schema 对象（未引入 `@sinclair/typebox`）。
   - 因为 `apps/api` 使用 CommonJS（[tsconfig.json](../../apps/api/tsconfig.json) `"module": "commonjs"`），而 `pi-agent-core` / `pi-ai` 为 ESM-only，项目通过 [pi-loader.ts](../../apps/api/src/agent/kernel/pi-loader.ts) + [pi-esm-import.cjs](../../apps/api/src/agent/kernel/pi-esm-import.cjs) 顺序加载 ESM 模块（避免 Jest VM 并发链接共享依赖竞态），并在 [nest-cli.json](../../apps/api/nest-cli.json#L7-L10) 配置 `assets` 自动拷贝 `agent/cli/*.mjs` 与 `agent/kernel/*.cjs` 到 `dist`，单元测试通过 `node --experimental-vm-modules` 运行 Jest。
2. **无固定步数上限 + 1 小时总超时控制**：
   - `PiAgentRunner` 不设固定 `maxTurns`，改由 **`AGENT_RUN_TIMEOUT_MS`**（默认 `3_600_000` ms / 1 小时）与调用方 `AbortSignal` 合并（`AbortSignal.any([options.signal, timeoutController.signal])`）统一控制运行上限；
   - 超时后优雅落库提示消息（保留已产生的 `active_report` 与 `process` 轨迹）并抛出 `ServiceUnavailableException`；手动停止则落库已有部分回复并标记 `metadata.aborted = true`；
   - 端到端长连接配套：[main.ts](../../apps/api/src/main.ts#L20-L22) 设置 `server.requestTimeout = runTimeoutMs + 60_000`，[next.config.ts](../../apps/web/next.config.ts#L8) 设置 `experimental.proxyTimeout = 3_600_000`，[agent.controller.ts](../../apps/api/src/agent/agent.controller.ts#L162-L165) 每 25 秒发送 `{ type: "ping" }` 保活。
3. **上下文工程管线（[context-compactor.ts](../../apps/api/src/agent/kernel/context-compactor.ts)）**：
   - `compactAgentContext`（作为 Pi `transformContext`）：
     - 保留所有 `system` 消息；
     - 保护最近 **`recentProtectedMessages = 8`** 条非系统消息原样不动；
     - 对较早轮次超过 **`maxOldToolResultChars = 2400`** 字符的 `toolResult`，保留头尾（头部 65% 上限 1600 字符 + 尾部 25% 上限 600 字符），中间折叠为「可重新 `read`/`grep`/`bash` 读取」提示；
     - 总字符预算默认 **`maxTotalChars = 160_000`**；超预算时按原子交互单元（`assistant(toolCall)` 与其全部 `toolResult` 成组）从最旧开始丢弃，尽量保留最新一条 `user` 消息；若当前单轮内部仍超预算，则进一步裁剪本轮更早已完成的工具批次（至少保留本轮 `user` 提示 + 最近 2 个原子单元），绝不破坏 `toolCall` ↔ `toolResult` 配对。
   - `defaultConvertToLlm`（作为 Pi `convertToLlm`）：保留标准 `system` / `user` / `assistant` / `toolResult` 消息，过滤未来可能扩展的应用私有消息类型。
4. **LLM 接入适配器（[pi-llm-stream-adapter.ts](../../apps/api/src/agent/kernel/pi-llm-stream-adapter.ts)）**：
   - 通过 `createLlmStreamFn` 将现有 [llm.service.ts](../../apps/api/src/llm/llm.service.ts)（读取数据库加密配置 `app_settings.llm`、兼容任意 OpenAI-compatible 网关、支持 `reasoning_content` / `reasoning` 与非 SSE 兜底）桥接为 Pi `StreamFn`；
   - [llm.service.ts](../../apps/api/src/llm/llm.service.ts) 的 `chat` / `chatStream` 已补充外部 `AbortSignal` 支持，可即时中断在途大模型请求；
   - 流式实时输出 `thinking_start/delta/end`、`text_start/delta/end`、`toolcall_start/end`、`done` / `error` 标准事件。

---

### 3.2 最小系统工具集（`apps/api/src/agent/tools/`）

由 [system-tools.factory.ts](../../apps/api/src/agent/tools/system-tools.factory.ts) 按单次会话运行作用域动态组装 **6 个最小系统工具**（4 核心 + 2 只读辅助），完全取代原有 8 个硬编码业务工具：

| 工具名 | 实现文件 | 参数 Schema | 核心行为与边界 |
| --- | --- | --- | --- |
| **`read`** | [read.tool.ts](../../apps/api/src/agent/tools/read.tool.ts) | `path`, `offset?`, `limit?` | 宿主机按行读取工作区文件，返回带行号文本；默认 `limit=400`、上限 `2000` 行 / `40KB`，超长截断并提示下一页 `offset` |
| **`write`** | [write.tool.ts](../../apps/api/src/agent/tools/write.tool.ts) | `path`, `content` | 宿主机创建/覆写文件；**仅允许写入 `reports/` 与 `scratch/`**，自动建父目录；受单文件 2MB / 工作区 50MB & 500 文件配额约束 |
| **`edit`** | [edit.tool.ts](../../apps/api/src/agent/tools/edit.tool.ts) | `path`, `oldText`, `newText` | 宿主机精准局部替换（严格要求 `oldText` 精确唯一匹配，保留原始换行符 `\r\n` / `\n`），回传紧凑 Unified Diff；**仅允许修改 `reports/` 与 `scratch/`** |
| **`bash`** | [bash.tool.ts](../../apps/api/src/agent/tools/bash.tool.ts) | `command`, `timeoutSec?` | 委托 `ContainerSandboxService` 在会话专属 Docker/Podman 容器 `/workspace` 内执行完整 Shell 命令；不设命令白名单，内置 `intel` CLI 与 `bash`/`sed`/`awk`/`jq`/`rg`/`python3`/`node`；单条超时默认 30s、上限 300s；支持 `onUpdate` 流式输出、`AbortSignal` 杀容器内进程组、输出截断保留尾部 32KB |
| **`grep`** | [grep.tool.ts](../../apps/api/src/agent/tools/grep.tool.ts) | `pattern`, `path?`, `glob?`, `limit?` | 宿主机递归正则/字面量检索工作区（尤其适合检索 `articles/` 批量物化文章），减少简单搜索起容器 exec 的开销 |
| **`ls`** | [ls.tool.ts](../../apps/api/src/agent/tools/ls.tool.ts) | `path?` | 宿主机列出工作区目录项与文件大小，快速定位草稿与已拉取文章 |

---

### 3.3 会话隔离工作区与 `intel` 域桥接（`apps/api/src/agent/workspace/` & `cli/`）

#### 工作区与 Bridge 目录规范（[workspace.service.ts](../../apps/api/src/agent/workspace/workspace.service.ts)）

- **默认根目录**：可通过 `AGENT_WORKSPACE_ROOT` 覆写；未设置时 **macOS 默认 `~/.cache/wec-work-agent-workspaces`**（避免 macOS `/var/folders` 无法挂载至 Podman applehv VM），Linux 默认 `${os.tmpdir()}/wec-work-agent-workspaces`。
- **目录布局**：
  - 会话工作区：`${baseRoot}/<safeTenant>/<safeConv>/`
  - 独立桥接目录：`${baseRoot}/.bridges/<safeTenant>/<safeConv>/`（Linux 容器挂载至 `/run/wec-bridge`，与工作区解耦）

```text
<workspace>/
├── WORKSPACE.md                 # 动态渲染的工作区说明（当前时间、写报告权限、当前关联报告 ID、技能索引）
├── skills/                      # 只读渐进式技能文档（由 skills.registry.ts 写入）
│   ├── intel-cli/SKILL.md       # intel 全部子命令与参数示例
│   ├── report-writing/SKILL.md  # 日报/周报/月报时间口径、结构要求、引用红线
│   └── report-editing/SKILL.md  # 存量报告 pull -> read -> edit -> update 局部修订规范
├── meta/                        # 只读业务元数据缓存（groups.json / sources.json）
├── articles/                    # 只读文章物化区（index.jsonl + <doc_id>.md）
├── reports/                     # 可写研报工作区（index.json / draft.md / <report_id>.md）
└── scratch/                     # 可写临时草稿与分析脚本区
```

- **生命周期与回滚细节**：
  - `retryMessage` / `editMessage` 回滚时调用 `resetTransientFiles`：通过 `emptyDirectory` **原地清空 `articles/`、`scratch/` 内条目并删除 `reports/draft.md`**，保留目录本身 inode，避免破坏存活容器的 bind mount；
  - `deleteConversation` 同步触发中止运行、销毁对应容器并清理工作区及 `.bridges` 目录；
  - 后台每 30 分钟定时清理超过 `AGENT_WORKSPACE_TTL_HOURS`（默认 24 小时）未活跃的工作区。

#### `intel` CLI 与双模域桥接（[intel-bridge.service.ts](../../apps/api/src/agent/workspace/intel-bridge.service.ts)、[intel-cli.mjs](../../apps/api/src/agent/cli/intel-cli.mjs)）

- `intel-cli.mjs` 打包进沙箱镜像 `/usr/local/bin/intel`，支持自动识别 **Linux UDS（`INTEL_BRIDGE_SOCK`）** 与 **macOS Ephemeral HTTP（`INTEL_BRIDGE_URL`）** 双通道，所有请求携带单次 256-bit `Authorization: Bearer <token>`，服务端采用 `timingSafeEqual` 校验且单次执行结束立即关闭监听销毁凭据。
- `intel-command-parser.ts` 解析 8 个域动作并交由 `IntelBridgeService` 在宿主机进程内执行（严格绑定 `tenantId`、`userId`、`canWriteReports` 与 `tenant_document_exclusions`）：

| `intel` 命令 | 后端执行与工作区物化动作 | 权限/副作用 |
| --- | --- | --- |
| `intel groups` | 查当前租户分组 → 写 `meta/groups.json` 并输出紧凑表 | 只读（`tenantId` 隔离） |
| `intel sources [--group ID...] [--name KW]` | 查当前租户公众号 → 写 `meta/sources.json` 并输出紧凑表 | 只读（`tenantId` 隔离） |
| `intel articles search [--group ...] [--source ...] [--after ISO] [--before ISO] [--keyword KW] [--limit N]` | 查库（上限 100 篇）→ 批量物化至 `articles/<id>.md` 与 `articles/index.jsonl`，stdout 仅输出紧凑索引表 | 只读（含排除表过滤） |
| `intel articles get <id>` | 查单篇完整 `content_markdown` → 覆写物化至 `articles/<id>.md` | 只读（含排除表过滤） |
| `intel reports list [--limit N]` | 调 `ReportsService.listReports` → 写 `reports/index.json` 并输出列表 | 只读 |
| `intel reports pull <reportId>` | 调 `ReportsService.getReport` → 写 `reports/<reportId>.md` 并输出元信息 | 只读 |
| `intel reports create --file <path> --title <t> --type daily\|weekly\|monthly [--docs id1,id2]` | 校验 `canWriteReports` + 读取工作区内文件 → 调 `ReportsService.createAgentReport` → 同步写 `reports/<newId>.md` | **写报告**；触发 `onReportSaved` 更新 `activeReportId` / `activeReportTitle` |
| `intel reports update <reportId> --file <path> [--title <t>] [--instruction <desc>]` | 校验 `canWriteReports` + 读取工作区内文件 → 调 `ReportsService.updateReport(..., "agent")` | **写报告（新版本）**；触发 `onReportSaved` 更新 `activeReportId` / `activeReportTitle` |

#### 精简 System Prompt（[agent.service.ts](../../apps/api/src/agent/agent.service.ts#L569-L604)）

遵循 Pi `< 1000 Token` 原则，System Prompt 仅注入运行时上下文（当前时间、写报告权限、关联报告 ID）、事实红线、6 工具与目录概览、3 份内置 `SKILL.md` 的一句话索引及核心工作习惯；完整命令手册与研报写作/修订规范按需 `read` 加载。

---

### 3.4 多租户安全边界

系统采用**宿主机文件守卫 + 会话级容器沙箱 + 零密钥域桥接**三道防线：

1. **文件工具层（[workspace-guard.ts](../../apps/api/src/agent/workspace/workspace-guard.ts)）**：
   - `resolveReadPath` / `resolveWritePath` 通过 `path.resolve` + 逐级向上 `lstat` / `realpath` 校验封堵 `../` 路径穿越、绝对路径与 Symlink 逃逸；
   - `write` / `edit` 强制白名单前缀 `reports/` 与 `scratch/`，禁止覆盖符号链接，只读区（`skills/`、`meta/`、`articles/`、`WORKSPACE.md`）不可写；
   - 强制校验单文件 2MB、工作区总容量 50MB、总文件数 500 个配额。
2. **命令执行层（[container-sandbox.service.ts](../../apps/api/src/agent/tools/container-sandbox.service.ts)）**：
   - `bash` 工具仅在 Docker（Linux）或 Podman（macOS）拉起的会话专属隔离容器内运行，无宿主机回退；
   - 容器采用 `--read-only` 根文件系统 + 按目录区分 `:ro`（`articles/`、`meta/`、`skills/`、`WORKSPACE.md`）与 `:rw`（`reports/`、`scratch/`）挂载、`--cap-drop=ALL`、`--security-opt=no-new-privileges:true`、内存/CPU/PID 配额限制、Linux 默认 `--network=none`；
   - 容器运行时探测、进程组精确中止、四重垃圾回收、沙箱镜像构建与生产权限配置详见 [Agent 容器沙箱架构设计](./Agent容器沙箱架构设计.md)。
3. **数据访问层（[intel-bridge.service.ts](../../apps/api/src/agent/workspace/intel-bridge.service.ts)）**：
   - `DATABASE_URL`、`SETTINGS_ENCRYPTION_KEY`、OIDC Secret 与 LLM API Key 永不进入容器；所有 SQL 与报告写权限检查均在宿主机进程内执行。

---

### 3.5 兼容性、流式协议与前端交互

1. **数据库零破坏兼容（[postgres.service.ts](../../apps/api/src/data/postgres.service.ts#L271-L294)）**：
   - 沿用 `agent_conversations` 与 `agent_messages` 表结构，`role` 保持 `'user' | 'assistant' | 'tool'`；
   - `metadata` JSONB 保持向后兼容，新增 `runtime: "pi"`、`aborted?: boolean`（及工具消息 `is_error`），`ToolEvent` 扩展 `turn` 与脱敏后 `output`（上限 4,000 字符）；
   - [tool-presenter.ts](../../apps/api/src/agent/tools/tool-presenter.ts) 同时映射新 6 个系统工具（含 `intel` 子命令智能语义识别与 Bearer/Token 脱敏）以及旧 8 个业务工具名，历史对话可 100% 正常渲染与续聊。
2. **API 与 NDJSON 流式协议（[agent.controller.ts](../../apps/api/src/agent/agent.controller.ts)、[types.ts](../../apps/web/app/lib/types.ts#L425-L506)）**：
   - 原有 10 个接口保持不变，新增 **`POST /v1/agent/conversations/:id/abort`**（校验会话归属后触发 `AbortController.abort()`）；
   - NDJSON 事件在原有 `connected` / `status` / `assistant_start` / `assistant_delta` / `assistant_reasoning_delta` / `tool_start` / `tool_result` / `done` / `error` 基础上，新增 **`ping`**（25s 心跳保活）、**`tool_update`**（增量执行进度）以及 `tool_result.output`（脱敏响应输出）。
3. **前端工作台重构（[AgentView.tsx](../../apps/web/app/components/AgentView.tsx)、[AgentProcessFold.tsx](../../apps/web/app/components/AgentProcessFold.tsx)、[processSummary.ts](../../apps/web/app/lib/processSummary.ts)）**：
   - 过程展示重构为默认折叠的极简摘要卡片（统计思考与工具步骤、文件创建/编辑动作识别、实时 shimmer 进度与超过 5 秒后的耗时计时）；
   - 展开后按细线分割时间线呈现各步骤，支持单步展开查看请求参数与脱敏响应代码块、折叠/展开深度思考过程；
   - 流式生成期间提供「停止生成」按钮对接 `/abort`，并完成桌面端与移动端单列响应式适配。

---

## 4. 实际代码与文件清单

```text
deploy/
├── production.env.example                        # 补充 AGENT_RUN_TIMEOUT_MS 与 AGENT_CONTAINER_* 生产配置
└── sandbox/
    └── Dockerfile                                # 基于 node:22-alpine 的轻量沙箱镜像（内置 intel CLI 与分析工具链）

apps/api/
├── package.json                                  # 引入 @earendil-works/pi-agent-core；Jest 启用 --experimental-vm-modules
├── nest-cli.json                                 # assets 拷贝 agent/cli/*.mjs 与 agent/kernel/*.cjs 至 dist
├── src/
│   ├── main.ts                                   # 放宽 server.requestTimeout 与 AGENT_RUN_TIMEOUT_MS 联动
│   ├── llm/llm.service.ts                        # chat / chatStream 支持外部 AbortSignal
│   └── agent/
│       ├── agent-tools.service.ts                # [已移除] 旧 8 个硬编码业务工具
│       ├── agent.module.ts                       # 注册 PiAgentRunner / Workspace / IntelBridge / ContainerSandbox / SystemToolsFactory
│       ├── agent.controller.ts                   # 新增 POST :id/abort 与 25s NDJSON ping 心跳
│       ├── agent.service.ts                      # 薄编排层：会话锁(activeRuns)+Abort+持久化+Pi事件映射+精简 Prompt
│       ├── kernel/
│       │   ├── pi-esm-import.cjs                 # CJS 动态 import() 桥接脚本
│       │   ├── pi-loader.ts                      # 顺序加载 @earendil-works/pi-ai & pi-agent-core 并统一导出类型
│       │   ├── pi-agent-runner.ts                # 封装 runAgentLoop、1h 总超时、AbortSignal 与 finishTurn
│       │   ├── pi-llm-stream-adapter.ts          # LlmService -> Pi StreamFn 适配器
│       │   └── context-compactor.ts              # transformContext (压缩/折叠/原子裁剪) + defaultConvertToLlm
│       ├── workspace/
│       │   ├── workspace.service.ts              # 会话工作区 & .bridges 管理、原地回滚保 inode、TTL 清理
│       │   ├── workspace-guard.ts                # realpath 路径穿越/Symlink 守卫、只读区保护与配额检查
│       │   ├── skills.registry.ts                # 内置 3 份渐进式 SKILL.md 手册
│       │   ├── intel-command-parser.ts           # intel CLI 参数解析器与帮助文档
│       │   └── intel-bridge.service.ts           # UDS + Ephemeral HTTP 双模多租户域桥接服务
│       ├── tools/
│       │   ├── container-sandbox.service.ts      # Docker/Podman 运行时探测、会话容器池、exec/中止与四重 GC
│       │   ├── system-tools.factory.ts           # 组装 read/write/edit/bash/grep/ls 工具集
│       │   ├── read.tool.ts
│       │   ├── write.tool.ts
│       │   ├── edit.tool.ts
│       │   ├── bash.tool.ts                      # 委托 ContainerSandboxService 执行并截断输出
│       │   ├── grep.tool.ts
│       │   ├── ls.tool.ts
│       │   └── tool-presenter.ts                 # 中文标签、参数/输出脱敏与摘要格式化（兼容旧工具名）
│       └── cli/
│           └── intel-cli.mjs                     # 打包进沙箱镜像的双模 intel CLI 客户端
└── test/
    ├── agent-tools.service.spec.ts               # [已移除] 旧业务工具单测
    ├── pi-agent-runner.spec.ts                   # 内核循环、1h 超时、AbortSignal、上下文压缩单测
    ├── workspace-guard.spec.ts                   # 路径穿越、Symlink 逃逸、只读区与配额测试
    ├── system-tools.spec.ts                      # read/write/edit/bash/grep/ls 行为与截断单测
    ├── container-sandbox.spec.ts                 # 容器参数加固、并发锁、LRU、中止清理单测
    ├── intel-bridge.spec.ts                      # 多租户隔离、双模 Token 鉴权、canWriteReports 拦截、报告回写测试
    └── agent.service.spec.ts                     # 会话编排、重试/编辑回滚、私有会话越权（ADR-5）与中止测试

apps/web/
├── next.config.ts                                # experimental.proxyTimeout 放宽至 3_600_000 ms
└── app/
    ├── lib/types.ts                              # 扩展 AgentStreamEvent (ping / tool_update / output) 与 metadata 字段
    ├── lib/processSummary.ts                     # 过程步骤统计汇总、文件动作识别与格式化
    ├── components/AgentProcessFold.tsx           # 默认折叠极简过程卡片、单步请求/响应代码块与实时耗时
    ├── components/AgentView.tsx                  # 对接 AgentProcessFold、停止生成交互与流式状态管理
    └── styles/views.css                          # 过程折叠卡片与移动端响应式样式
```

---

## 5. 验收基线与后续演进方向

### 已通过验收基线
- **静态检查与构建**：`npm run typecheck`、`npm run build` 全通过。
- **自动化测试**：`npm test`（24 suites / 101 tests）全通过，覆盖 Pi 内核循环、超时与中止、上下文压缩、路径与 Symlink 守卫、6 大系统工具、双模 `IntelBridge` 多租户与写权限校验、容器沙箱参数与 GC。
- **端到端实测**：本机 Podman 全链路安全与功能实测通过，桌面端（`1440×900`）与移动端（`390×844`）UI 核验通过。

### 后续可选演进方向
1. **运行中纠偏（Steering）与追问队列（Follow-up）**：内核层 `PiAgentRunner` 已预留 `getSteeringMessages` / `getFollowUpMessages` 钩子，后续可在 `AgentController` 与前端增加运行中插话纠偏交互。
2. **上下文预算可配置化与 Token 统计**：当前 `context-compactor.ts` 按字符预算估算且为常量默认值；后续可按不同模型窗口动态配置并透出 `Usage` Token 统计。
3. **扩展技能库与 Python 数据分析镜像**：借助 `skills/` 渐进式机制，后续新增行业专题、竞品对比或财报速览只需追加 `SKILL.md`；需要表格/图表分析时可衍生带 `pandas`/`openpyxl` 的可选沙箱镜像标签。

---

## 6. 已落地架构决策记录（ADR）

| 编号 | 决策主题 | 最终落地方案 | 决策依据 |
| --- | --- | --- | --- |
| **ADR-1** | Loop 内核选型 | 直接采用官方 **`@earendil-works/pi-agent-core`**（`runAgentLoop`），通过 `streamFn` 桥接 `LlmService` + `pi-esm-import.cjs` 适配 CJS | 完整复用成熟事件状态机、参数校验与钩子体系，同时保持现有加密 DB LLM 配置与 `reasoning_content` 100% 兼容 |
| **ADR-2** | 系统工具范围 | 暴露 **6 个系统工具**（`read`、`write`、`edit`、`bash` + `grep`、`ls`） | 在保持 Pi 极简原语的同时，避免模型为常规文件检索与列目录频繁触发容器 `exec` |
| **ADR-3** | `bash` 隔离机制 | 废弃早期 `restricted`/`bwrap`/`basic` 分级，统一采用 **Docker/Podman 会话级隔离容器** | 既获得内核级多租户强隔离与只读区保护，又彻底解放完整 POSIX / Python / Node 工具链，且契合本地 macOS Podman 与生产 Linux 混合部署形态 |
| **ADR-4** | 任务执行上限 | 取消固定步数上限，改为默认 **1 小时总超时**（`AGENT_RUN_TIMEOUT_MS`）+ 手动中止 + 25s 心跳保活 | 复杂多公众号专题报告常需多轮 `intel` 检索与局部 `edit` 校对，固定轮次易误中断；以总时长 + 随时停止更符合真实研报场景 |
| **ADR-5** | 过程可视化体验 | 前端新增默认折叠极简卡片 `AgentProcessFold` + 单步详情展开 + 停止生成按钮 | 系统工具调用频次高于旧业务工具，默认折叠汇总可保持对话流清爽，同时保留完整可审计的请求/响应与推理轨迹 |
