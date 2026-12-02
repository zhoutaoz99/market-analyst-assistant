# MCP 数字员工数据接入方案（总览）

> **文档状态**：方案（待实施）
> **适用范围**：`apps/api`（MCP Server、Service Token、来源租约）、Octop 数字员工（MCP Client、站点采集）
> **详细设计**：[服务端设计](./服务端设计.md)｜[数字员工包](./数字员工/README.md)

---

## 1. 结论

采用「**数字员工执行抓取、当前项目提供 MCP 数据服务**」的架构：

```text
Octop 数字员工（MCP Client / 执行主体）
        │  ① claim_due_sources / renew_lease
        │  ② 抓取站点（web_fetch / browser_use / 站点技能）
        │  ③ ingest_articles / complete_source_sync / report_source_error
        ▼
当前项目 API（MCP Server / 控制面 + 数据面）
        └── PostgreSQL：sources / bindings / documents / receipts / cursors / outbox
```

三条不可妥协的约束：

1. **租户级 Service Token**：数字员工只能用令牌证明「我是哪个租户」，工具参数里永远不接受 `tenant_id`。
2. **租约式调度**：由当前项目决定「哪个来源、什么时候、归谁抓」，用 `claim_due_sources` + 租约防重复。
3. **幂等入库**：URL 规范化、内容哈希、墓碑、`(source_id, external_id)` 去重全部在服务端完成，数字员工只提交原始抽取结果。

只要这三条成立，MCP 就是稳定的数据契约；否则数字员工会变成第二个事实源，最终仍要回到双系统对账。

---

## 2. 背景与选型

在确定 MCP 方案之前，评估过三条路线：

| 路线 | 做法 | 优点 | 主要问题 | 结论 |
| --- | --- | --- | --- | --- |
| A. 当前项目内做声明式 Provider | 每个站点写 YAML/JSON 抽取规则 + 确定性执行器 | 稳定、可测试、无 LLM 成本 | 站点改版需开发介入；反爬/JS 渲染站点覆盖成本高 | 保留为稳定站点的首选 |
| B. 当前项目内嵌 LLM Agent + Skills | 当前项目自己跑 Agent Loop 抓取 | 一套系统内闭环 | 需要自建 Agent 运行时、工具沙箱、预算与验收；与现有 Pi Agent 定位冲突 | 不采用 |
| C. 数字员工通过 MCP 调用当前项目（本方案） | 数字员工做执行主体，当前项目做 MCP Server 与数据载体 | 复用成熟 Agent 能力；边界清晰；MCP 是数字员工原生接口 | 多一套部署与运维；需要令牌、租约、幂等契约 | **采用** |

**混合策略**：稳定站点（如已有 RSS/稳定 HTML 的食品伙伴网）继续用路线 A 的确定性 Provider；MCP 用于需要浏览器、反爬适配、站点多、改版频繁的长尾数据源。

---

## 3. 职责边界

| 能力 | 当前项目（MCP Server） | 数字员工（MCP Client） |
| --- | --- | --- |
| 来源登记 | ✅ 网站 URL 录入、来源/绑定/租户关联 | ❌ 不直接建来源 |
| 调度决策 | ✅ 到期判断、租约发放、频率与退避 | ❌ 不自带调度器 |
| 网页抓取 | ❌ 不抓网页 | ✅ `web_fetch` / `browser_use` / 站点技能 |
| 内容抽取 | ❌ 不做站点解析 | ✅ RSS/列表/详情页抽取 |
| 站点技能 | ❌ 只保存技能名/版本与站点画像 | ✅ 已有技能直接用；缺失时现场探查、生成、验证 |
| URL 规范化 | ✅ 服务端强制重算 | 可预规范化，但以服务端为准 |
| 去重/墓碑/内容哈希 | ✅ | ❌ |
| 数据存储 | ✅ PostgreSQL 唯一事实源 | ❌ 不写库 |
| 租户隔离 | ✅ 令牌绑定租户 + `tenant_sources` 校验 | 只持有单个租户令牌 |
| 摘要/时间线/报告 | ✅ 入库后异步触发 | ❌ |
| 失败退避 | ✅ 服务端决定 `next_poll_at` | ✅ 上报错误类型，不自行决定 |

> **边界一句话**：数字员工负责「把网页变成结构化文章」，当前项目负责「把文章变成可检索、可追溯、可计费的数据资产」。

### 3.1 明确不做的事

- 当前项目不在 MCP 工具内部发起网页抓取。抓取耗时长，放进工具调用会拖垮 MCP 请求。
- 数字员工不直接连接 PostgreSQL，不持有数据库凭据。
- 数字员工不在工具参数里传 `tenant_id`；来源归属由令牌推导。
- 当前项目不为数字员工生成正文、改写标题或补全缺失内容；正文缺失时按 `partial` 入库并标记。
- 当前项目不生成站点技能；技能文件在数字员工工作区，服务端只保存技能名、版本与站点画像。

---

## 4. 总体架构

### 4.1 组件图

```text
┌────────────────────────────── Octop 数字员工 ──────────────────────────────┐
│  排班（每 20 分钟）→ run（单员工单活跃 run）                                │
│  ├─ 岗位文件：AGENTS.md / SOP.md / POLICY.md                               │
│  ├─ 站点技能：已有直接用 / 缺失现场生成（skills/）                          │
│  ├─ 内置工具：web_fetch / browser_use / search                             │
│  └─ 自定义 MCP：market-analyst（streamable_http + Bearer）                 │
└──────────────────────────────────┬─────────────────────────────────────────┘
                                   │ HTTPS / 内网 HTTP
                                   ▼
┌────────────────────────────── 当前项目 API ────────────────────────────────┐
│  NestJS                                                                     │
│  ├─ McpController  POST /v1/mcp（Streamable HTTP，无状态）                  │
│  ├─ McpAuthGuard   Bearer → service_tokens → tenant + scopes               │
│  ├─ McpTools       8 个核心工具（见服务端设计）                             │
│  ├─ ServiceTokensController  /v1/service-tokens（租户管理）                  │
│  └─ IngestionService / DocumentsService / ArticleSummaryService（复用）     │
│                                                                             │
│  PostgreSQL                                                                 │
│  ├─ sources / source_provider_bindings / tenant_sources                    │
│  ├─ documents / provider_receipts / ingestion_cursors / outbox_events      │
│  └─ service_tokens / mcp_call_logs                                          │
└─────────────────────────────────────────────────────────────────────────────┘
```

### 4.2 一次同步的时序

```text
数字员工                        当前项目
   │  claim_due_sources(limit=5)   │
   │ ─────────────────────────────▶│  SELECT ... FOR UPDATE SKIP LOCKED
   │ ◀─────────────────────────────│  leases[]（source + config + cursor）
   │                               │
   │  web_fetch / browser_use      │
   │  （站点技能抽取正文）          │
   │                               │
   │  renew_lease（长任务分批续租） │
   │ ─────────────────────────────▶│
   │ ◀─────────────────────────────│
   │                               │
   │  ingest_articles(batch≤20)    │
   │ ─────────────────────────────▶│  规范化 + 去重 + 事务入库
   │ ◀─────────────────────────────│  逐条 outcome
   │                               │
   │  complete_source_sync         │
   │ ─────────────────────────────▶│  清租约 + 更新游标 + next_poll_at
   │ ◀─────────────────────────────│
```

失败路径：`report_source_error` 上报 `transient / rate_limited / auth_required / parse_failed / blocked`，服务端按矩阵计算退避，数字员工不自行决定下次抓取时间。

### 4.3 新站点首次同步（端到端）

```text
① 用户在当前项目录入网站 URL
   └─ 创建 sources / bindings / tenant_sources
      provider_config: profile_status=pending, skill=null
      next_poll_at=now()

② 用户把 AGENTS.md、SOP.md、POLICY.md、agent.config.json 导入数字员工

③ 数字员工每轮 run
   a. list_sources 调研
      ├─ sync_state: never_synced / due / error / synced
      ├─ profile_status: pending / ready
      └─ skill / skill_version / skill_origin
   b. claim_due_sources 领取到期来源（租约）
   c. 首次同步或技能缺失：
      ├─ 探查站点：RSS、频道、列表/详情选择器、编码、白名单
      ├─ 生成 skills/<skill>/SKILL.md
      ├─ 验证：1 个列表页 + 3 篇详情
      ├─ update_source_profile 写回画像与技能版本
      └─ 本轮直接使用新技能
   d. 抓取详情 → ingest_articles
   e. complete_source_sync / report_source_error

④ 后续轮次
   ├─ 已有技能：直接使用
   ├─ 技能失效：回退选择器 → 新版本草稿 → 验证 → 版本 +1 → 写回
   └─ 人工技能：只写草稿并创建工作项，不自动覆盖
```

关键顺序：**调研只用于排计划，claim 才是开工凭证；技能生成必须在租约内完成**，避免两个员工同时写同一来源。

---

## 5. 数据链路

MCP 入库与 Mp2RSS、手动导入共用同一套规范化与存储：

```text
数字员工（MCP Client）──→ 站点抓取/抽取 ──→ MCP tools ──→ PostgreSQL
  (web_fetch / browser_use)   (claim → ingest → complete)   (sources / bindings /
                                                             documents / tombstones /
                                                             receipts / cursors / outbox)
                                                                         │
                                                                         ▼
                                                       ArticleSummary / Timeline /
                                                         Reports / Pi Agent (IntelBridge)
```

- PostgreSQL 是唯一业务记录源；MCP 入库后，摘要、时间线、报告与 Agent 直接复用，不感知抓取来源。
- 共享文档 `owner_tenant_id IS NULL`；租户可见性由 `tenant_sources` 与 `tenant_document_exclusions` 控制。
- MCP 来源 `provider = 'mcp'`，现有 `IngestionScheduler` 只处理 `provider = 'mp2rss'`，两者不会互相抢任务。

数据模型、工具契约、调度 SQL、Token 设计与错误码见 [服务端设计](./服务端设计.md)。

---

## 6. 分期计划

| 阶段 | 交付物 | 验收标准 | 预估 |
| --- | --- | --- | --- |
| **P0 契约冻结** | 本文档 + 服务端设计 + 数字员工包 | 工具 schema、错误码、退避矩阵评审通过 | 0.5 天 |
| **P1 令牌与 MCP 骨架** | `service_tokens`、管理 API、`McpAuthGuard`、`/v1/mcp` 握手与 `tools/list` | 完成 `initialize`、`tools/list`；错误令牌 401；scope 不足 403 | 1–2 天 |
| **P2 读工具、画像与领取** | `list_sources`、`get_source`、`update_source_profile`、`claim_due_sources`、`renew_lease` | 两路并发 claim 不重复；租约过期可重领；画像版本冲突与域名校验通过 | 2–3 天 |
| **P3 入库闭环** | `ingest_articles`、`complete_source_sync`、`report_source_error`；复用 `ingestOne` | 重复提交幂等；墓碑生效；退避矩阵逐项验证 | 2–3 天 |
| **P4 Octop 试点** | 数字员工包导入、站点探查与技能现场生成、排班 | 新站点首轮自动生成技能并入库；连续 3 天自动同步；断网/429/改版可恢复 | 3 天 |
| **P5 运维完善** | 审计查询、限流、Dashboard 指标、令牌 UI、告警 | 令牌轮换演练通过；关键指标有面板与阈值 | 2 天 |

---

## 7. 风险与取舍

- **MCP 是请求/响应，不是队列**：抓取必须在数字员工侧完成；工具只做短事务读写。
- **单员工单活跃 run**：Octop 同一员工同时只能有一个 run；来源多时按 `limit` 分批，或拆多个员工。
- **工具审批**：Octop 的 MCP 工具审批若保持开启，定时 run 会在每次工具调用时暂停；必须把本方案的工具设为自动允许。
- **两套系统运维**：部署、日志、备份、升级都要双份；用 `source_id`、`request_id` 贯穿日志。
- **LLM 成本**：数字员工每轮 run 有模型成本；稳定站点优先走确定性 Provider，MCP 只覆盖长尾与难站。
- **契约漂移**：工具 schema 只增不改；新增字段保持可选；破坏性变更提前公告并灰度。
- **共享文档语义**：一个租户删除文章只写 `tenant_document_exclusions`，不影响其他租户；真正全局删除走管理员接口。

---

## 8. 文档索引

| 文档 | 内容 |
| --- | --- |
| [服务端设计](./服务端设计.md) | MCP 传输与握手、Service Token、9 个工具契约、租约调度、入库契约、错误码、NestJS 实现要点、安全与验收 |
| [数字员工包](./数字员工/README.md) | 岗位设计、投放步骤、工具策略、站点技能规范、配置文件说明、验收 |
| [AGENTS.md](./数字员工/AGENTS.md) | 岗位身份、职责、交付标准、边界（可直接放进员工工作区） |
| [SOP.md](./数字员工/SOP.md) | 每轮作业流程、异常处理、报告格式（可直接放进员工工作区） |
| [POLICY.md](./数字员工/POLICY.md) | 授权与合规红线（可直接放进员工工作区） |
| [agent.config.json](./数字员工/agent.config.json) | Agent 创建、MCP 连接、排班、工具审批配置（替换令牌后使用） |
| [skills/foodmate/SKILL.md](./数字员工/skills/foodmate/SKILL.md) | 食品伙伴网站点技能示例 |
