# MCP 数字员工数据接入方案（总览）

> **文档状态**：方案（待实施）
> **适用范围**：`apps/api`（MCP Server、Service Token、来源调度）、Octop 数字员工（MCP Client、站点采集）
> **详细设计**：[服务端设计](./服务端设计.md)｜[数字员工包](./数字员工/README.md)

---

## 1. 结论

采用「**数字员工执行抓取、当前项目提供 MCP 数据服务**」的架构：

```text
Octop 数字员工（租户部署 / MCP Client / 执行主体）
        │  ① list_sources(due_only=true) 纯只读获取到期来源
        │  ② start_source_sync(source_ids) 批量标记本轮实际开工来源
        │  ③ 抓取站点列表/RSS → check_known_urls 批量过滤新链接
        │  ④ 仅抓新文章详情页（web_fetch / browser_use / 站点技能）
        │  ⑤ ingest_articles / complete_source_sync / report_source_error
        ▼
当前项目 API（MCP Server / 控制面 + 数据面）
        └── PostgreSQL：sources / bindings / documents / tenant_document_tombstones /
                        receipts / cursors / outbox / service_tokens / mcp_call_logs
```

四条不可妥协的约束：

1. **租户级 Service Token 与租户私有归属**：每个租户各自部署数字员工，只能用令牌证明「我是哪个租户」，工具参数里永远不接受 `tenant_id`；MCP 来源、站点画像与入库文档均归属本租户私有（`owner_tenant_id = tenant_id`），彻底杜绝跨租户配置污染、文档投毒与技能工作区失同步。
2. **集中式到期与退避调度**：由当前项目通过 `next_poll_at` 统一决定「哪个来源何时到期与退避」，员工通过 `list_sources(due_only=true)` 发现到期来源；并发互斥由 Octop 单员工单活跃 run + 服务端幂等入库与画像乐观锁（`expected_version`）共同保障，无需额外的服务端租约状态机。
3. **先查重再抓详情**：发现候选链接后先调用 `check_known_urls` 过滤已入库与已删除文章，只对新链接抓详情页，避免多频道乱序漏抓与重复抓详情烧 Token。
4. **幂等入库**：URL 规范化、HTML→Markdown 统一转换、内容哈希、租户级墓碑、`(binding_id, provider_item_id)` 与 `(owner_tenant_id, canonical_url)` 去重全部在服务端完成，数字员工只提交抽取结果。

只要这四条成立，MCP 就是稳定、隔离的数据契约；否则数字员工会变成第二个事实源，最终仍要回到双系统对账。

---

## 2. 背景与选型

在确定 MCP 方案之前，评估过三条路线：

| 路线 | 做法 | 优点 | 主要问题 | 结论 |
| --- | --- | --- | --- | --- |
| A. 当前项目内做声明式 Provider | 每个站点写 YAML/JSON 抽取规则 + 确定性执行器 | 稳定、可测试、无 LLM 成本 | 站点改版需开发介入；反爬/JS 渲染站点覆盖成本高 | 远期按需评估，本期不开发 |
| B. 当前项目内嵌 LLM Agent + Skills | 当前项目自己跑 Agent Loop 抓取 | 一套系统内闭环 | 需要自建 Agent 运行时、工具沙箱、预算与验收；与现有 Pi Agent 定位冲突 | 不采用 |
| C. 租户数字员工通过 MCP 调用当前项目（本方案） | 租户在 Octop 部署数字员工做执行主体，当前项目做 MCP Server 与数据载体 | 复用成熟 Agent 能力；租户完全隔离；覆盖长尾/改版/动态站；MCP 是数字员工原生接口 | 多一套部署与运维；需要令牌、幂等与退避契约 | **采用** |

**落地策略**：本期**统一采用路线 C**，暂不引入混合调度器，所有新增网站数据源均由租户数字员工通过 MCP 采集入库；通过 `check_known_urls` 增量过滤、首步直调 `list_sources(due_only=true)`（减少空转）以及服务端自动 HTML→Markdown 转换来控制成本与保证原文质量。

---

## 3. 职责边界

| 能力 | 当前项目（MCP Server） | 数字员工（MCP Client） |
| --- | --- | --- |
| 来源登记 | ✅ 网站 URL 录入、来源/绑定/租户关联 | ❌ 不直接建来源 |
| 调度决策 | ✅ 到期判断（`next_poll_at`）、频率与退避 | ❌ 不自带调度器 |
| 网页抓取 | ❌ 不抓网页 | ✅ `web_fetch` / `browser_use` / 站点技能 |
| 内容抽取 | ❌ 不做站点解析 | ✅ RSS/列表/详情页抽取 |
| 站点技能 | ❌ 只保存技能名/版本与站点画像 | ✅ 已有技能直接用；缺失时现场探查、生成、验证 |
| URL 规范化 | ✅ 服务端强制重算 | 可预规范化，但以服务端为准 |
| 去重/墓碑/内容哈希 | ✅（`check_known_urls` + 租户级墓碑） | ❌ |
| 数据存储 | ✅ PostgreSQL 唯一事实源（租户私有文档） | ❌ 不写库 |
| 租户隔离 | ✅ 令牌绑定租户 + 来源/文档租户独占 | 只持有单个租户令牌 |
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
│  排班（每 30 分钟）→ run（单员工单活跃 run，租户各自部署）                   │
│  ├─ 岗位文件：AGENTS.md / SOP.md / POLICY.md                               │
│  ├─ 站点技能：已有直接用 / 缺失现场生成（skills/<skill>/SKILL.md）          │
│  ├─ 内置工具：web_fetch / browser_use / search                             │
│  └─ 自定义 MCP：market-analyst（streamable_http + Bearer）                 │
└──────────────────────────────────┬─────────────────────────────────────────┘
                                   │ HTTPS / 内网 HTTP
                                   ▼
┌────────────────────────────── 当前项目 API ────────────────────────────────┐
│  NestJS                                                                     │
│  ├─ McpController  POST /v1/mcp（Streamable HTTP，无状态）                  │
│  ├─ McpAuthGuard   Bearer → service_tokens → tenant + scopes               │
│  ├─ McpTools       8 个核心工具 + 2 个可选读工具（见服务端设计）            │
│  ├─ ServiceTokensController  /v1/service-tokens（租户管理）                  │
│  └─ DocumentIngestWriter / DocumentsService / ArticleSummaryService（复用） │
│                                                                             │
│  PostgreSQL                                                                 │
│  ├─ sources / source_provider_bindings / tenant_sources                    │
│  ├─ documents / tenant_document_tombstones / provider_receipts             │
│  └─ ingestion_cursors / outbox_events / service_tokens / mcp_call_logs     │
└─────────────────────────────────────────────────────────────────────────────┘
```

### 4.2 一次同步的时序

```text
数字员工                        当前项目
   │  list_sources(due_only=true)  │
   │ ─────────────────────────────▶│  纯只读查询已启用且 next_poll_at <= now() 的来源
   │ ◀─────────────────────────────│  sources[]（含 provider_config + cursor）
   │                               │
   │  start_source_sync(source_ids)│
   │ ─────────────────────────────▶│  无锁标记本轮实际开工来源为「采集中」（30m 超时）
   │ ◀─────────────────────────────│  started[] / skipped[]
   │                               │
   │  抓 RSS / 列表页得到候选链接   │
   │                               │
   │  check_known_urls(urls≤100)   │
   │ ─────────────────────────────▶│  规范化 + 查 documents / 租户墓碑 / receipts
   │ ◀─────────────────────────────│  new_urls[] / existing / tombstoned
   │                               │
   │  仅对 new_urls 抓详情页        │
   │  （web_fetch / browser_use）  │
   │                               │
   │  ingest_articles(batch≤20)    │
   │ ─────────────────────────────▶│  规范化 + HTML转MD + 去重 + 租户私有入库
   │ ◀─────────────────────────────│  逐条 outcome
   │                               │
   │  complete_source_sync         │
   │ ─────────────────────────────▶│  更新游标 + 统计 + 推进 next_poll_at
   │ ◀─────────────────────────────│
```

失败路径：`report_source_error` 上报 `transient / rate_limited / auth_required / parse_failed / blocked`，服务端按矩阵计算退避，数字员工不自行决定下次抓取时间。

### 4.3 新站点首次同步（端到端）

```text
① 用户在当前项目录入网站入口 URL（支持全站或细分栏目）
   └─ 创建本租户独占的 sources / bindings / tenant_sources
      canonical_key = web:<tenant_id>:<host><normalized_path>
      provider_config: profile_status=pending, skill=null
      next_poll_at=now()

② 用户把 AGENTS.md、SOP.md、POLICY.md、agent.config.json 导入本租户的 Octop 数字员工

③ 数字员工每轮 run
   a. 直接调用 list_sources({ due_only: true, limit: 6 }) 获取到期来源（空数组直接结束，减少空转）
      └─ 已包含 first_sync / profile_status / skill / provider_config / cursor
         （仅在人工排障或明确需要全量盘点时调用不带 due_only 的 list_sources）
   b. 首次同步或工作区技能缺失：
      ├─ 探查站点：RSS、频道、列表/详情选择器、编码、白名单
      ├─ 生成 skills/<skill>/SKILL.md
      ├─ 验证：1 个列表页 + 3 篇详情
      ├─ update_source_profile 写回画像与技能版本（expected_version 乐观锁）
      └─ 本轮直接使用新技能
   c. 抓列表/RSS → check_known_urls 过滤出新链接 → 仅抓新文章详情 → ingest_articles
   d. 全部入库与返工收口后再调用 complete_source_sync / report_source_error

④ 后续轮次
   ├─ 已有技能：直接使用
   ├─ 技能失效：回退选择器 → 新版本草稿 → 验证 → 版本 +1 → 写回
   └─ 人工技能：只写草稿并创建工作项，不自动覆盖
```

关键顺序：**`list_sources(due_only=true)` 直接定位到期来源，画像写回靠 `expected_version` 乐观锁防覆盖，文章入库天然按 URL 幂等，单来源全部入库/返工完成后再由 `complete_source_sync` 推进 `next_poll_at`。**

---

## 5. 数据链路

MCP 入库与 Mp2RSS、手动导入共用同一套规范化与存储：

```text
数字员工（MCP Client）──→ 站点抓取/抽取 ──→ MCP tools ──→ PostgreSQL
  (web_fetch / browser_use)   (list → ingest → complete)   (sources / bindings /
                                                             documents / tombstones /
                                                             receipts / cursors / outbox)
                                                                         │
                                                                         ▼
                                                       ArticleSummary / Timeline /
                                                         Reports / Pi Agent (IntelBridge)
```

- PostgreSQL 是唯一业务记录源；MCP 入库后，摘要、时间线、报告与 Agent 直接复用，不感知抓取来源。
- **租户私有语义**：MCP 来源归创建它的租户独占（`canonical_key = 'web:<tenant_id>:<host><path>'`），入库文档设置 `owner_tenant_id = tenant_id`，租户删除文章时物理删文档并写 `tenant_document_tombstones`（防止下一轮重抓，且不影响其他租户）。
- MCP 来源 `provider = 'mcp'`，现有 `IngestionScheduler` 只处理 `provider = 'mp2rss'`，两者不会互相抢任务。

数据模型、工具契约、调度 SQL、Token 设计与错误码见 [服务端设计](./服务端设计.md)。

---

## 6. 分期计划

| 阶段 | 交付物 | 验收标准 | 预估 |
| --- | --- | --- | --- |
| **P0 契约冻结** | 本文档 + 服务端设计 + 数字员工包 | 工具 schema、错误码、退避矩阵评审通过 | 0.5 天 |
| **P1 令牌与 MCP 骨架** | `service_tokens`、管理 API、`McpAuthGuard`、`/v1/mcp` 握手与 `tools/list` | 完成 `initialize`、`tools/list`；错误令牌 401；scope 不足 403 | 1–2 天 |
| **P2 读工具、画像与查重** | `list_sources`（含 `due_only`）、`get_source`、`update_source_profile`、`check_known_urls` | `due_only` 准确过滤到期来源并附带完整配置与游标；批量 URL 查重与画像版本/域名校验通过 | 2–3 天 |
| **P3 入库闭环** | `ingest_articles`、`complete_source_sync`、`report_source_error`；抽出 `DocumentIngestWriter` 与 `tenant_document_tombstones` | 重复提交幂等；仅传 HTML 自动转 Markdown；租户级墓碑生效；退避矩阵逐项验证 | 2–3 天 |
| **P4 Octop 试点** | 数字员工包导入、站点探查与技能现场生成、排班 | 新站点首轮自动生成技能并入库；连续 3 天自动同步；断网/429/改版可恢复 | 3 天 |
| **P5 运维完善** | 审计查询与定时清理、限流、Dashboard 指标、令牌与网站来源 UI、告警 | 令牌轮换演练通过；关键指标有面板与阈值 | 2 天 |

---

## 7. 风险与取舍

- **MCP 是请求/响应，不是队列**：抓取必须在数字员工侧完成；工具只做短事务读写。
- **单员工单活跃 run**：Octop 同一员工同时只能有一个 run；来源多时按 `limit` 分批，或拆多个员工。
- **工具审批**：Octop 的 MCP 工具审批若保持开启，定时 run 会在每次工具调用时暂停；必须把本方案的 8 个核心工具全部设为自动允许。
- **两套系统运维**：部署、日志、备份、升级都要双份；用 `source_id`、`request_id` 贯穿日志。
- **LLM 成本控制**：本期全部网站统一由数字员工通过 MCP 采集；通过 `check_known_urls` 前置过滤、定时首步直调 `list_sources(due_only=true)`（取消空转调研）、合理排班间隔（30 分钟起）及只传 HTML/Markdown 单字段来降低 Token 消耗；待网站规模扩大后再按需引入服务端确定性拉取器分流。
- **契约漂移**：工具 schema 只增不改；新增字段保持可选；破坏性变更提前公告并灰度。
- **租户私有与隔离语义**：MCP 来源、站点画像、文档与墓碑全部租户私有；同一网站被多个租户录入时各自独立维护与采集，不存在跨租户投毒或技能工作区失同步问题。

---

## 8. 文档索引

| 文档 | 内容 |
| --- | --- |
| [服务端设计](./服务端设计.md) | MCP 传输与握手、Service Token、8 个核心工具 + 2 个可选读工具契约、到期调度与退避、入库契约、错误码、NestJS 实现要点、安全与验收 |
| [数字员工包](./数字员工/README.md) | 岗位设计、投放步骤、工具策略、站点技能规范、配置文件说明、验收 |
| [AGENTS.md](./数字员工/AGENTS.md) | 岗位身份、职责、交付标准、边界（可直接放进员工工作区） |
| [SOP.md](./数字员工/SOP.md) | 每轮作业流程、异常处理、报告格式（可直接放进员工工作区） |
| [POLICY.md](./数字员工/POLICY.md) | 授权与合规红线（可直接放进员工工作区） |
| [agent.config.json](./数字员工/agent.config.json) | Agent 创建、MCP 连接、排班、工具审批配置（替换令牌后使用） |
| [skills/foodmate/SKILL.md](./数字员工/skills/foodmate/SKILL.md) | 食品伙伴网站点技能示例 |
