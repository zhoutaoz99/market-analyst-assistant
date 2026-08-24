# 微信公众号市场情报系统 MVP 设计文档

## 1. 文档目标

本文定义微信公众号市场情报助手的 MVP 架构。系统通过标准 RSS / Atom Feed 发现公众号文章，使用自有抓取器解析原文，将规范化数据保存到 PostgreSQL，再向检索、时间线、报告和分析 Agent 提供稳定的数据接口。

设计目标：

- 自动跟踪一组研究来源的新文章。
- 支持文章 URL 手动导入，补充订阅之外的历史资料。
- 保留原始文章、规范化正文、摘要、来源和同步回执。
- 支持按分组、来源、时间和关键词检索。
- 支持日报、周报、月报与专题分析。
- 数据发现服务可替换，不影响文章存储和上层应用。

MVP 不包含：

- 绕过平台验证、授权或访问控制。
- 大规模分布式采集集群。
- 对外公开全文转载服务。
- 多租户权限和计费系统。

## 2. 核心原则

### 2.1 Feed 只负责发现

RSS / Atom Feed 是可替换的 Article Discovery 输入，不是系统数据库，也不是正文的最终来源。

```text
RSS / Atom Feed
      ↓
公众号文章 URL
      ↓
WechatArticleFetcher
      ↓
Canonical Document
```

Feed 中的标题、作者、正文和发布时间可作为发现线索，但规范数据优先采用公众号原文解析结果。

### 2.2 系统拥有自己的数据

文章入库后不依赖 Feed 持续可用。Feed 地址失效、服务迁移或订阅暂停，不影响已有文章的查询、报告和分析。

### 2.3 Agent 不接触采集实现

Agent 和报告模块只通过 `DocumentsService` 查询规范化文档，不直接请求 Feed，也不调用网页抓取器。

### 2.4 手动导入与自动订阅复用正文链路

```text
RSS / Atom ──→ URL ──┐
                     ├──→ WechatArticleFetcher ──→ Normalize / Dedup
手动导入 ───→ URL ──┘
```

这样可以保证相同文章无论从哪里发现，都得到一致的 URL、正文格式、内容哈希和版本规则。

## 3. 总体架构

```text
┌──────────────────────────────────────────────────────────────┐
│                         Web Console                          │
│ 来源管理 │ 文章资料库 │ 时间线 │ 报告 │ 分析 Agent │ 设置 │
└──────────────────────────────┬───────────────────────────────┘
                               │ REST API
┌──────────────────────────────▼───────────────────────────────┐
│                         NestJS API                           │
│ Sources │ Ingestion │ Documents │ Reports │ Agent │ Delivery │
└───────────────┬───────────────────────┬──────────────────────┘
                │                       │
       ┌────────▼────────┐     ┌────────▼─────────┐
       │   RssProvider   │     │ WechatArticle   │
       │ Feed discovery  │────→│ Fetcher / Parser│
       └─────────────────┘     └────────┬─────────┘
                                       │ Canonical Document
                              ┌────────▼─────────┐
                              │   PostgreSQL     │
                              │ Source / Article │
                              │ Receipt / Cursor │
                              │ Report / Agent   │
                              └──────────────────┘
```

### 3.1 Web Console

- 管理来源分组。
- 添加 RSS / Atom 订阅。
- 替换 Feed URL、启停和删除订阅。
- 发起最新同步和历史同步。
- 手动导入单篇或批量文章 URL。
- 查看来源时间线、摘要和同步状态。
- 创建报告计划并查看生成结果。
- 使用多轮分析 Agent 检索和总结文章。

### 3.2 API

API 是唯一业务入口，负责校验、同步编排、事务入库、查询、报告生成和投递。Provider 与 Fetcher 都封装在 API 内部，不向 Web 或 Agent 暴露实现细节。

### 3.3 PostgreSQL

PostgreSQL 是系统记录源，保存：

- 来源及分组。
- Provider Binding 和同步游标。
- 规范化文章及内容版本。
- Provider Receipt 和 Outbox Event。
- 时间线摘要。
- 报告、报告版本和投递结果。
- Agent 会话和消息。
- 加密后的应用设置。

## 4. 领域模型

### 4.1 Source

`Source` 表示一个研究来源，当前平台为 `wechat_mp`。它不等同于具体 Feed 地址。

主要字段：

| 字段 | 含义 |
| --- | --- |
| `id` | 内部稳定 ID |
| `group_id` | 可选研究分组 |
| `platform` | 当前为 `wechat_mp` |
| `name` | 控制台显示名称 |
| `canonical_key` | 来源去重键 |
| `enabled` | 是否参与定时同步 |
| `priority` | 调度优先级，越小越优先 |
| `poll_interval_sec` | 来源同步周期 |
| `next_poll_at` | 下次到期时间 |
| `last_document_at` | 最近文章发布时间 |

手动导入可以创建暂时没有 Binding 的 Source。此类来源仍可查询、分组和生成报告，但不会自动同步。

### 4.2 ProviderBinding

Binding 描述 Source 与外部发现入口之间的关系。

当前唯一自动订阅类型：

```json
{
  "provider": "rss",
  "provider_source_id": "https://example.com/feed.xml",
  "status": "active",
  "provider_config": {
    "feed_title": "示例公众号"
  }
}
```

Provider URL 属于 Binding，而不是 Document。未来替换 Feed 服务时，只更新 Binding，不修改来源和历史文章。

### 4.3 Document

Document 是上层功能使用的规范文章模型。

```json
{
  "id": "doc_xxx",
  "source_id": "src_xxx",
  "document_type": "article",
  "platform": "wechat_mp",
  "title": "文章标题",
  "author": "公众号名称",
  "canonical_url": "https://mp.weixin.qq.com/s/xxxx",
  "published_at": "2026-08-24T01:00:00.000Z",
  "content_html": "<p>...</p>",
  "content_markdown": "...",
  "content_hash": "sha256:...",
  "content_version": 1,
  "status": "ready"
}
```

Document 不保存特定 Feed 服务的内部字段。发现渠道的原始信息只进入 Receipt。

### 4.4 ProviderReceipt

Receipt 用于幂等同步和排错，记录：

- Binding。
- Provider 名称。
- Feed Item ID。
- 原始载荷哈希和精简 JSON。
- 抓取时间。

Receipt 不是业务查询接口，不能替代 Document。

### 4.5 IngestionCursor

Cursor 记录最近成功轮询时间、最近看到的发布时间、连续失败次数和错误时间。当前 RSS Provider 每次直接读取 Feed，Cursor 主要用于可观测性和后续增量策略演进。

## 5. Provider 与 Fetcher 契约

### 5.1 ContentProvider

Provider 层提供稳定接口：

```ts
interface ContentProvider {
  capabilities(): ProviderCapabilities;
  healthCheck(): Promise<ProviderHealth>;
  resolveSource(query: string): Promise<ProviderSource[]>;
  listLatest(sourceId: string, limit: number, options?: ProviderListOptions): Promise<ProviderFetchResult>;
  listHistory(sourceId: string, since: Date, maxPages: number, options?: ProviderHistoryOptions): Promise<ProviderFetchResult>;
}
```

`RssProvider` 的 `sourceId` 是完整 Feed URL。`resolveSource()` 会验证 URL、解析 Feed 标题并返回标准来源候选。

### 5.2 Feed 解析规则

- 支持 RSS `channel/item` 和 Atom `feed/entry`。
- 支持 `link` 文本或 Atom `href`。
- 使用 `guid` / `id` 作为 Provider Item ID，缺失时使用规范 URL。
- 只接受 HTTP / HTTPS Feed URL。
- 只保留 `mp.weixin.qq.com` 原文链接。
- Feed 内按规范 URL 去重。
- Feed 大小和请求时长受环境变量限制。

### 5.3 WechatArticleFetcher

Fetcher 的职责是从已知文章 URL 获取规范正文：

1. 校验 URL 主机和路径。
2. 优先使用普通 HTTP 请求。
3. 识别删除页、验证页、访问限制和不完整页面。
4. 从 DOM 或页面内嵌数据解析标题、作者、来源、发布时间、正文和图片。
5. 普通请求无法得到完整页面时，可选使用 Playwright 回退。
6. 输出 HTML、Markdown、规范 URL 和抓取方式。

Fetcher 不负责发现公众号，也不管理订阅。

## 6. 关键业务流程

### 6.1 添加 RSS 订阅

```text
用户输入 Feed URL
  → RssProvider.resolveSource
  → 校验并解析 Feed
  → 创建 Source
  → 创建 RSS Binding
  → 创建 Cursor
  → next_poll_at = now()
```

创建过程使用事务。Feed 无效、无法访问或已被使用时不会写入半成品来源。

### 6.2 最新同步

```text
手动请求或调度器触发
  → 同源并发检查
  → Binding = syncing
  → 获取 Feed 前 50 条候选链接
  → 并发抓取公众号原文
  → Normalize / Dedup / Version
  → 事务写入 Document、Receipt、Outbox、Cursor
  → Binding = active
  → 设置 next_poll_at
  → 事务提交后生成摘要
```

单篇文章被删除、受限或解析失败时跳过该条，不阻断整个 Feed。Feed 本身请求或解析失败时，本次同步失败并进入退避。

### 6.3 历史同步

`week` 映射到最近 7 天和最多 200 个 Feed 候选；`month` 映射到最近 30 天和最多 700 个候选。实际可回溯范围取决于 Feed 保留的条目。

### 6.4 手动导入

```text
用户提交公众号文章 URL
  → WechatArticleFetcher
  → 根据来源标识或名称查找 Source
  → 必要时创建无 Binding 的 Source
  → 按 canonical_url 幂等写入 Document
  → 生成摘要
```

批量接口最多接受 50 个 URL，逐条返回成功或失败，不因单条失败回滚整批。

### 6.5 删除订阅

删除 Source 会级联删除 Binding、Cursor、Receipt 和本地文章，并清理对应 Outbox Event。RSS 是无状态发现入口，不需要向外部服务发送取消订阅请求。

## 7. 去重与版本策略

### 7.1 URL 规范化

`canonical_url` 是全局文章身份。入库前移除无关查询参数并规范化 URL，数据库以唯一索引防止重复。

### 7.2 内容版本

内容哈希由标题、HTML 和 Markdown 共同计算：

- URL 不存在：创建 `content_version=1`。
- URL 已存在且哈希变化：更新正文并递增版本。
- URL 和哈希均相同：记为重复，不改版本。
- 内容变化时将摘要状态重置为待生成。

### 7.3 删除墓碑

用户删除单篇文章时写入 `document_tombstones`。后续订阅再次发现相同 URL 时记为 `ignored`，不会自动恢复。手动导入相同 URL 可以显式移除墓碑并重新导入。

## 8. 调度、并发与退避

### 8.1 调度

调度器默认每 60 秒扫描一次，只选择一个已启用且到期的来源：

```sql
ORDER BY priority, next_poll_at
LIMIT 1
```

成功后：

```text
next_poll_at = now + poll_interval_sec + jitter
jitter = 0 ～ min(300, poll_interval_sec × 10%)
```

### 8.2 并发

- `syncingSourceIds` 防止同一 Source 并行同步。
- 调度器 `running` 标志防止定时任务重入。
- 单个 Feed 的文章抓取默认并发为 3，限制在 1～8。
- 当前锁为进程内锁，多实例部署需要数据库级协调。

### 8.3 错误与退避

| 错误 | Binding 状态 | 退避 |
| --- | --- | ---: |
| 网络、超时、Feed HTTP 错误 | `degraded` | 15 分钟 |
| URL、协议或 Feed 格式无效 | `degraded` | 15 分钟 |
| 明确限流错误 | `rate_limited` | 2 小时 |
| 明确授权错误 | `auth_required` | 6 小时 |

RSS Provider 不需要账号授权，也不主动把单篇原文失败推断为 Feed 限流。

详细同步行为见 [RSS 订阅同步与流控机制](./SYNC_MECHANISM.md)。

## 9. API 设计

### 9.1 来源

| 方法与路径 | 用途 |
| --- | --- |
| `GET /v1/groups` | 查询分组 |
| `POST /v1/groups` | 创建分组 |
| `GET /v1/sources` | 查询来源及同步状态 |
| `POST /v1/sources/rss` | 添加 RSS / Atom 订阅 |
| `PATCH /v1/sources/:id` | 修改名称、分组、启停、优先级和周期 |
| `PATCH /v1/sources/:id/bindings/rss` | 替换 Feed URL |
| `DELETE /v1/sources/:id` | 删除来源和本地文章 |
| `POST /v1/sources/:id/sync` | 最新同步 |
| `POST /v1/sources/:id/history-sync` | 历史同步 |
| `GET /v1/sources/:id/timeline` | 来源时间线 |

### 9.2 文章

| 方法与路径 | 用途 |
| --- | --- |
| `GET /v1/documents` | 按来源、分组、时间和关键词查询 |
| `GET /v1/documents/:id` | 获取文章详情 |
| `POST /v1/documents/import` | 手动导入一篇文章 |
| `POST /v1/documents/import/batch` | 批量导入文章 |
| `DELETE /v1/documents/:id` | 删除文章并写入墓碑 |

### 9.3 Provider 状态

| 方法与路径 | 用途 |
| --- | --- |
| `GET /v1/providers/rss/capabilities` | RSS Provider 能力 |
| `GET /v1/providers/rss/health` | RSS Provider 进程级健康状态 |

健康接口不代表每一个用户配置的 Feed 都可访问；Feed 可用性在添加或同步时单独验证。

## 10. 报告与 Agent 边界

### 10.1 DocumentsService 是读取边界

报告和 Agent 只读取 Canonical Document：

```text
Agent / Reports
      ↓
DocumentsService
      ↓
PostgreSQL
```

禁止上层模块读取 Provider Receipt 来拼装文章，也禁止为了生成报告临时请求 Feed 或原文页面。

### 10.2 报告

- 支持日报、周报和月报计划。
- 按分组、来源和时间范围选择文章。
- 使用 OpenAI-compatible 模型生成 Markdown。
- 保留报告版本。
- 通过 SMTP 和 Webhook 投递。

### 10.3 Agent

Agent 工具包括分组查询、来源查询和文章检索。生成结论前必须先检索文章，回答应基于数据库中的文档内容和链接。

## 11. 安全设计

### 11.1 凭据

LLM API Key、SMTP 密码和 Webhook Token 使用 AES-256-GCM 加密后保存。服务端返回设置时只返回是否已配置，不回传明文。

### 11.2 Feed URL 安全

服务端会主动请求用户配置的 HTTP / HTTPS Feed URL。MVP 假定控制台只对可信用户开放；面向不可信用户时必须增加：

- DNS 与解析后 IP 检查。
- 内网、环回、链路本地和云元数据地址拦截。
- 重定向目标重复校验。
- 出站网络白名单或独立抓取网络。

### 11.3 内容安全

- 限制 Feed 和网页体积。
- HTTP 请求设置超时。
- 不绕过验证页或访问控制。
- 展示 HTML 时必须经过安全渲染策略。
- 项目不应作为公开全文转载服务。

## 12. 部署

MVP Compose 组件：

```text
┌──────────────┐       ┌──────────────┐
│     Web      │──────→│     API      │
│    :3000     │       │    :3001     │
└──────────────┘       └──────┬───────┘
                              │
                       ┌──────▼───────┐
                       │ PostgreSQL   │
                       │    :5432     │
                       └──────────────┘
                              │
                    outbound HTTP / HTTPS
                              │
                    RSS Feed 与公众号原文
```

PostgreSQL 和 API 默认只绑定本机端口；Web 可按部署需求对局域网开放。生产环境应通过反向代理提供 TLS 和访问控制。

主要环境变量：

| 参数 | 默认值 | 用途 |
| --- | ---: | --- |
| `DATABASE_URL` | — | PostgreSQL 连接 |
| `SETTINGS_ENCRYPTION_KEY` | — | 设置加密密钥 |
| `SCHEDULER_ENABLED` | `true` | 启用来源调度 |
| `SCHEDULER_TICK_MS` | `60000` | 调度扫描周期 |
| `RSS_FETCH_TIMEOUT_MS` | `20000` | Feed 请求超时 |
| `RSS_MAX_BYTES` | `5242880` | Feed 体积上限 |
| `RSS_ARTICLE_CONCURRENCY` | `3` | 原文抓取并发 |
| `WECHAT_HTTP_TIMEOUT_MS` | `20000` | 原文 HTTP 超时 |
| `WECHAT_BROWSER_FALLBACK_ENABLED` | `true` | 是否允许浏览器回退 |

## 13. 可观测性与运维

MVP 通过数据库状态和应用日志观察同步：

- Binding `status`、`last_success_at`、`last_error_at`、`last_error`。
- Cursor 最近成功轮询和连续失败数。
- Source `next_poll_at` 与 `last_document_at`。
- 同步接口返回的发现、新建、更新、重复、忽略和摘要统计。
- Dashboard Provider 告警数量。

建议后续补充：

- 按 Provider 和错误类型统计的指标。
- 同步耗时与 Feed 条目数量直方图。
- 连续失败告警。
- 原文抓取失败率与失败 URL 采样。
- Outbox 消费延迟。

## 14. 测试策略

### 14.1 单元测试

- RSS / Atom 解析。
- URL 校验、规范化和 Feed 内去重。
- 非公众号链接过滤。
- 微信文章 HTML 解析。
- 内容哈希、版本和墓碑规则。
- 错误分类与退避时间。

### 14.2 集成测试

- 添加有效和无效 Feed。
- 最新同步与历史时间过滤。
- 同源并发冲突。
- 单篇抓取失败不阻断 Feed。
- 重复同步不产生重复 Document。
- 内容变化后版本和摘要重置。
- 删除订阅的级联行为。

### 14.3 端到端测试

- 添加 RSS 订阅后在资料库看到文章。
- 手动同步、暂停、启用和删除。
- 手动 URL 导入与订阅文章去重。
- 时间线摘要生成。
- 报告生成和投递。
- Agent 按分组和来源检索文章。

## 15. 演进路线

### Phase 1：MVP 稳定性

- 完善 RSS / Atom 兼容性。
- 增加 Feed URL SSRF 防护。
- 改进原文失败的可观测性。
- 为同步状态和退避补齐集成测试。

### Phase 2：可靠任务执行

- 将进程内锁升级为数据库任务抢占。
- 支持多 API 实例。
- 将文章抓取和摘要生成拆为可重试任务。
- 增加同步任务历史表和取消能力。

### Phase 3：更多通用发现入口

- 支持普通网页或 JSON Feed，但仍输出相同 Provider Contract。
- 支持 OPML 批量导入和导出。
- 支持一个 Source 的备用 Feed Binding 与故障切换。
- 通过条件请求头、ETag 和 Last-Modified 降低 Feed 流量。

任何新 Provider 都必须遵守以下边界：

```text
Discovery Provider
       ↓ ProviderDocument / URL
Canonical Ingestion
       ↓
Document Store
       ↓
Reports / Agent
```

不得把外部服务的专属 ID、状态字段或响应格式泄漏到 Document、报告或 Agent 层。

## 16. MVP 验收标准

- [ ] 可通过任意有效 RSS / Atom URL 创建订阅。
- [ ] Feed 中的公众号链接可以自动抓取并入库。
- [ ] 相同文章不会重复创建。
- [ ] 手动导入与订阅同步共享正文解析和去重规则。
- [ ] 可按分组、来源、时间和关键词查询文章。
- [ ] 可查看单来源时间线和摘要。
- [ ] 可执行最新同步和近一周/近一个月历史同步。
- [ ] Feed 故障不会影响已有文章查询。
- [ ] 报告和 Agent 不直接访问 Feed 或网页抓取器。
- [ ] Compose 只部署 Web、API 和 PostgreSQL。
- [ ] 环境配置中不存在专属采集服务凭据。
- [ ] 类型检查、构建和核心测试通过。

## 17. 结论

MVP 的关键不是绑定某个公众号聚合服务，而是建立清晰、可替换的数据边界：

1. RSS / Atom 负责发现文章 URL。
2. 自有 Fetcher 负责正文抓取与解析。
3. PostgreSQL 保存规范化、可版本化的业务数据。
4. DocumentsService 为报告和 Agent 提供稳定读取契约。
5. Provider、抓取器、报告和 Agent 可以在边界内独立演进。

只要 Canonical Document 和 Ingestion Contract 保持稳定，未来更换 Feed 服务、增加发现入口或扩展 Agent 能力，都不需要重构整个系统。
