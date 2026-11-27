# Mp2RSS 公众号订阅接入方案

> **参考文档**：[Mp2RSS Open API 文档](https://mp2rss.bugcode.dev/docs/api/)
> **适用范围**：全面接入 Mp2RSS Open API 替代项目原有聚合 RSS 订阅逻辑；老 RSS 订阅链路彻底废弃，手动 URL 导入文章功能保留并复用统一文档库。

---

## 1. 背景与已确认的核心决策

项目原先采用「聚合 RSS 容器（`canonical_key = 'rss_feed:...'`）发现链接 → `item.author` 派生公众号 → `WechatArticleFetcher` 逐篇抓微信原文」的架构，存在以下痛点：
- `sources` 表混存容器与实际公众号，查询、统计和 Agent 工具层到处需要 `NOT LIKE 'rss_feed:%'` 过滤；
- 以公众号名称（`item.author`）作为匹配键，公众号改名即发生来源分裂；
- 订阅增删无法在系统内闭环管理；
- 每篇文章均需直连微信抓页面，速度慢、依赖 Playwright 且易触发微信访问限制。

切换到 **Mp2RSS Open API** 后，确认以下 **4 项核心落地口径**：

| 决策项 | 确认方案 |
| --- | --- |
| **1. 正文获取策略** | 默认直接采用 Mp2RSS 返回的 `contentMarkdown`（经去图规范化后写入 `documents.content_markdown`），不主动抓取微信原文 HTML；`provider_receipts.raw_payload_json` 仅保留轻量元数据，不重复存储正文。 |
| **2. URL 订阅行为** | 通过文章 URL 订阅公众号时，**仅完成 Mp2RSS 远端订阅登记与本地来源落库**，不顺带抓取该示例文章入库；同时提供「从 Mp2RSS 同步订阅列表」功能一键导入远端已有订阅。 |
| **3. 删除来源联动** | 删除绑定了 `mp2rss` 的公众号时，**默认同时调用 `DELETE /open-api/subscriptions/{mpId}` 取消远端订阅**（释放 Mp2RSS 订阅配额，24h 内重订不占新配额），再删除本地来源及关联文档。 |
| **4. 本地文章副本** | **继续在本地 PostgreSQL `documents` 表保存文章副本**，作为跨号全文检索、时间线、AI 摘要缓存、定时日报/周报/月报、Agent 工具以及与手动导入历史文章融合的唯一数据底座。 |

---

## 2. 总体架构与数据链路

切换后，系统回归**「一公众号一 Source + 一 Binding」**的原生数据模型，取消虚拟聚合容器层：

```text
                       ┌──────────────────────────┐
                       │       Web Console        │
                       │ 设置(Feed Key) / 公众号管理 │
                       └────────────┬─────────────┘
                                    │ REST API (/v1/*)
                       ┌────────────▼─────────────┐
                       │        NestJS API        │
                       │ Settings / Sources /     │
                       │ Ingestion / Documents    │
                       └─────┬──────────────┬─────┘
                             │              │
         订阅 CRUD & 文章拉取 │              │ 手动/批量历史导入 & 重复订阅名称反查
                             ▼              ▼
                  ┌──────────────────┐  ┌────────────────────────┐
                  │  Mp2RssProvider  │  │  WechatArticleFetcher  │
                  │  (Open API JSON) │  │ (HTTP + Playwright)    │
                  └────────┬─────────┘  └───────────┬────────────┘
                           │ contentMarkdown        │ HTML + Markdown
                           └───────────┬────────────┘
                                       ▼
                        Normalize / Dedup / Versioning
                                       ▼
                       ┌──────────────────────────────┐
                       │          PostgreSQL          │
                       │ sources / bindings / cursors │
                       │ documents / tombstones /     │
                       │ receipts / outbox / settings │
                       └──────────────┬───────────────┘
                                      ▼
                       ArticleSummary / Timeline /
                         Reports / AgentTools
```

### 架构边界原则

1. **PostgreSQL 是系统记录源**：上层 `DocumentsService`、时间线、报告、Agent 只读取本地规范化 `documents`，不直接请求 Mp2RSS API；即使 Mp2RSS 会员到期、临时故障或退订换号，已有数据与报告溯源不受影响。
2. **Mp2RSS 作为独立 Provider 封装**：仅在 `providers`、`sources`、`ingestion`、`settings` 层感知 Mp2RSS 协议，外部字段（`mpId`、`articleId`、`mpLastArticleAt` 等）不泄漏到 `documents` 主表及上层业务。
3. **保留 `WechatArticleFetcher`**：继续服务「文章资料库 → URL 单条/批量手动导入」（用于补录 Mp2RSS 不回溯的历史文章），并在重复订阅反查公众号名时作为兜底解析器。

---

## 3. Mp2RSS Open API 契约梳理与适配要点

- **默认 Base URL**：`https://mp2rss.bugcode.dev`（可在设置页/环境变量配置）
- **鉴权方式**：`Authorization: Bearer <feed_key>`（控制台「账户设置」中的 Feed 密钥，重置后旧凭据即时失效）
- **信息源过滤**：本次仅接入公众号（`sourceType = "mp"`），业务主键为整数 `mpId`

### 3.1 使用到的 4 个端点

| 端点 | 用途 | 关键参数与返回 |
| --- | --- | --- |
| `GET /open-api/subscriptions` | 凭据测活、拉取远端全量公众号列表、预检更新、`POST` 后反查 `mpId` | Query: `sourceType=mp`, `q`, `page`, `pageSize`(最大 50)<br>返回: `{ items: [{ sourceType: "mp", mpId, mpName, mpAvatarUrl, createdAt, mpLastArticleAt }], total, page, pageSize }` |
| `POST /open-api/subscriptions` | 通过公众号文章 URL 登记订阅 | Body: `{ "articleUrl": "https://mp.weixin.qq.com/s/..." }`<br>成功返回 **`204 No Content`**（幂等，无响应体） |
| `DELETE /open-api/subscriptions/{mpId}` | 取消订阅公众号 | Path: `mpId`（正整数）<br>成功返回 **`204 No Content`**（幂等，24h 内重订不占新配额） |
| `GET /open-api/subscriptions/{mpId}/articles` | 分页拉取已订阅公众号文章 | Query: `page`, `pageSize`(默认/最大 100)<br>返回: `{ items: [{ mpId, articleId, title, summary, coverImageUrl, originalUrl, contentMarkdown, publishedAt, updatedAt }] }`；按 `publishedAt DESC` 排序，**无 `total`**，按 `items.length < pageSize` 判末页 |

### 3.2 关键契约约束与应对策略

#### 1) `POST /open-api/subscriptions` 返回 `204` 无响应体，如何定位 `mpId`？
由于写接口不返回新建订阅的 `mpId` 和 `mpName`，采用**「前后快照差集 + 重复订阅名称兜底」**策略：
1. 校验 `articleUrl` 为合法的 `https://mp.weixin.qq.com/s...` 链接；
2. 订阅前分页拉取远端已有 MP 订阅，记录 `beforeIds: Set<number>`；
3. 调用 `POST /open-api/subscriptions` 提交 `articleUrl`；
4. 再次拉取远端 MP 订阅列表 `afterItems`，计算差集 `added = afterItems.filter(item => !beforeIds.has(item.mpId))`：
   - 若 `added.length === 1`：全新订阅，直接精准拿到 `{ mpId, mpName, mpAvatarUrl, mpLastArticleAt }`，零额外微信页面请求；
   - 若 `added.length === 0`（说明该号已在 Mp2RSS 订阅过，`POST` 幂等返回 204）：调用 `WechatArticleFetcher.fetch(articleUrl)` 获取公众号名称 `sourceName`，在 `afterItems` 中精确匹配 `mpName === sourceName`（若仍未命中，返回明确提示引导用户点击「同步 Mp2RSS 订阅列表」）。

#### 2) 首次订阅不回溯历史文章，空列表为正常态
- Mp2RSS 只从订阅成功时刻起收录后续新发布的文章，从发文到 API 可见平均延迟 **2–3 小时**。
- 拉取文章返回 `items: []` 属于完全正常状态：**不抛 `no_content` 异常**，Binding 状态保持 `active`，同步结果返回 `discovered: 0`。

#### 3) 正文格式映射与存储去冗余
- `documents.content_markdown`：直接取 `stripMarkdownImages(item.contentMarkdown ?? "")`（与现有去图规则保持一致）。
- `documents.content_html`：置空字符串 `""`；文章阅读器（`ArticlesView.tsx`）在 `content_html` 为空时已自动切换为 Markdown 渲染模式。
- `documents.status`：`contentMarkdown` 非空记为 `ready`，若 Mp2RSS 返回 `contentMarkdown: null` 则记为 `partial`（待远端后续补全 `updatedAt` 变化时自动升级为 `ready`）。
- `documents.author`：Mp2RSS 文章项不含单篇作者字段，统一使用公众号名称 `source.name`。
- `documents.metadata`：存入 `{ mp2rss_summary: item.summary || null, cover_image_url: item.coverImageUrl ?? null, mp2rss_updated_at: item.updatedAt }`；**不覆盖** `documents.summary`（仍由 `ArticleSummaryService` 生成高质量 AI 市场情报摘要）。
- `provider_receipts.raw_payload_json`：仅保存轻量元数据（`mpId`、`articleId`、`title`、`summary`、`coverImageUrl`、`originalUrl`、`publishedAt`、`updatedAt`），**明确剔除 `contentMarkdown`**，避免与 `documents` 表双份存储正文。

#### 4) 错误码分类与退避映射

所有非 2xx 响应解析 `{ "errorMessage": "..." }` 与 `Retry-After` 响应头，映射规则如下：

| HTTP 状态码 | 场景 | `ProviderErrorKind` | Binding 状态 | 退避时长 / 前端处理 |
| --- | --- | --- | --- | --- |
| `401` | Feed 密钥缺失、无效或已重置 | `auth_required` | `auth_required` | 退避 6 小时；提示前往「设置」更新 Feed 密钥 |
| `403` | Mp2RSS 会员已过期 | `auth_required` | `auth_required` | 退避 6 小时；`last_error` 明确标注「Mp2RSS 会员已过期，请续费」 |
| `404`（拉文章） | `MP account is not subscribed` | `invalid_response` | `degraded` | 退避 6 小时（或暂停重试提示）；提示该公众号在远端已取消订阅 |
| `404`（订阅） | 文章 URL 无法识别到公众号 | `invalid_response` | — | 直接向前端返回可读错误提示 |
| `400`（订阅） | URL 格式错误 / 达到订阅上限 | `invalid_response` | — | 透传 `errorMessage`（如订阅数已达套餐上限） |
| `429` | 触发服务端限流 | `rate_limited` | `rate_limited` | 优先解析 `Retry-After`（秒数或 HTTP-date），兜底 15 分钟～2 小时 |
| `500` / `503` / 超时 | 远端临时不可用或网络超时 | `transient` | `degraded` | 退避 15 分钟 |

---

## 4. 数据模型与存量迁移设计

### 4.1 现有表结构复用约定（零破坏性 DDL）

复用 [postgres.service.ts](file:///Users/tao/work/market-analyst-assistant/apps/api/src/data/postgres.service.ts) 中现有表：

- **`app_settings`**：新增 `key = 'mp2rss'`，AES-256-GCM 加密存储 `{ baseUrl, feedKey }`。
- **`sources`**：
  - `platform = 'wechat_mp'`
  - `name = mpName`
  - `canonical_key = 'mp2rss:<mpId>'`（若复用已有手动导入来源，则保留其既有 `canonical_key`，通过 binding 唯一约束保证一个 `mpId` 仅绑定一个本地来源）
  - `poll_interval_sec` 默认值由 `300` 调整为 **`1800`**（30 分钟，支持配置 300～86400 秒）
- **`source_provider_bindings`**：
  - `provider = 'mp2rss'`
  - `provider_source_id = String(mpId)`（受现有 `UNIQUE(provider, provider_source_id)` 保护）
  - `provider_config`：
    ```json
    {
      "mp_id": 2234567,
      "mp_name": "公众号 A",
      "mp_avatar_url": null,
      "mp_last_article_at": 1776854096000
    }
    ```
- **`ingestion_cursors`**：
  - `cursor_type = 'published_at'`
  - `last_seen_published_at` 记录已入库最新文章发布时间，用于增量拉取与更新预检。
- **`provider_receipts`**：
  - `provider = 'mp2rss'`
  - `provider_item_id = article.articleId`（缺失时兜底 `canonicalUrl`）。

### 4.2 与存量手动导入公众号的自动合并

当通过文章 URL 订阅或「同步 Mp2RSS 订阅列表」写入 `mpId` 时，事务内按以下顺序查找来源：
1. 先查 `source_provider_bindings WHERE provider = 'mp2rss' AND provider_source_id = String(mpId)`：
   - 已存在：更新 `sources.name = mpName` 与 `provider_config`（自动同步公众号改名与头像），不重复建表；
2. 不存在时，再查 `sources` 中 `platform = 'wechat_mp' AND lower(name) = lower(mpName)` 且**尚未绑定 `mp2rss`** 的存量来源：
   - 找到：直接复用该 `source_id`，挂载 `mp2rss` binding 与 cursor（**无损继承原分组和手动导入的历史文章**）；
   - 未找到：新建 `sources` + `source_provider_bindings` + `ingestion_cursors`。

### 4.3 老 RSS 存量数据安全清理（防误删历史文章）

> **注意**：`documents.source_id` 对 `sources(id)` 存在 `ON DELETE CASCADE` 外键约束，**严禁无条件执行 `DELETE FROM sources WHERE canonical_key LIKE 'rss_feed:%'`**。

在 `PostgresService.migrate()` 中执行幂等安全清理：
1. 删除 `source_provider_bindings WHERE provider = 'rss'`（级联清理对应的旧 `ingestion_cursors` 和 `provider_receipts`）；
2. 仅删除**没有关联任何文章**的旧 RSS 容器行：
   ```sql
   DELETE FROM sources s
   WHERE s.canonical_key LIKE 'rss_feed:%'
     AND NOT EXISTS (SELECT 1 FROM documents d WHERE d.source_id = s.id);
   ```
3. 将 `sources.poll_interval_sec` 列默认值更新为 `1800`。

---

## 5. 后端模块改造明细

### 5.1 Settings 模块（`apps/api/src/settings/`）
- [settings.types.ts](file:///Users/tao/work/market-analyst-assistant/apps/api/src/settings/settings.types.ts)：新增 `Mp2RssSettings { baseUrl: string; feedKey: string }`。
- [settings.service.ts](file:///Users/tao/work/market-analyst-assistant/apps/api/src/settings/settings.service.ts)：
  - `defaults.mp2rss = { baseUrl: process.env.MP2RSS_BASE_URL || "https://mp2rss.bugcode.dev", feedKey: process.env.MP2RSS_FEED_KEY || "" }`；
  - `secretFields.mp2rss = ["feedKey"]`，`publicView` 返回 `hasFeedKey: boolean` 与 `feedKey: ""`；
  - 读取配置时，若数据库中未配置 `feedKey` 可兜底读取环境变量 `MP2RSS_FEED_KEY`。
- [settings.dto.ts](file:///Users/tao/work/market-analyst-assistant/apps/api/src/settings/settings.dto.ts)：新增 `UpdateMp2RssSettingsDto`（校验 `baseUrl` 仅允许 `http/https`，`feedKey` 可选）。
- [settings.controller.ts](file:///Users/tao/work/market-analyst-assistant/apps/api/src/settings/settings.controller.ts)：
  - `GET /v1/settings/mp2rss`
  - `PUT /v1/settings/mp2rss`（留空 `feedKey` 保持原值）
  - `POST /v1/settings/mp2rss/test`（校验配置并返回 `{ status, message, totalSubscriptions? }`）

### 5.2 Providers 模块（`apps/api/src/providers/`）
- **删除**：`rss.provider.ts`。
- **新增**：`mp2rss.provider.ts`（实现 `ContentProvider`）：
  - `capabilities()`：`{ provider: "mp2rss", supportsIncremental: true, supportsBackfill: true, supportsFullContent: true, supportsSourceSearch: false, supportsPush: false }`
  - `healthCheck()`：调用 `GET /open-api/subscriptions?sourceType=mp&page=1&pageSize=1` 验证密钥与会员状态
  - `listSubscriptions(query?)`：自动分页（`pageSize=50`）拉取当前账户所有 `sourceType=mp` 订阅
  - `subscribeByArticleUrl(articleUrl: string)`：执行「快照前拉 → `POST /open-api/subscriptions` → 差集/兜底匹配」并返回 `Mp2RssSubscription`
  - `unsubscribe(mpId: string)`：调用 `DELETE /open-api/subscriptions/{mpId}`
  - `listLatest(providerSourceId, limit, options)`：拉取 `GET /open-api/subscriptions/{mpId}/articles?page=1&pageSize=Math.min(100, limit)`，将每条文章映射为 `ProviderDocument`
  - `listHistory(providerSourceId, since, maxPages)`：循环分页（`page=1..maxPages`, `pageSize=100`），遇 `items.length < pageSize` 或末条 `publishedAt < since` 时提前停止，过滤 `publishedAt >= since` 返回
- [provider.types.ts](file:///Users/tao/work/market-analyst-assistant/apps/api/src/providers/provider.types.ts)：`ProviderError` 增加可选字段 `retryAfterSec?: number`；清理不再使用的 `refreshStatus: "rate_limited"` 等历史冗余语义（或保持兼容）。
- [providers.controller.ts](file:///Users/tao/work/market-analyst-assistant/apps/api/src/providers/providers.controller.ts)：移除 `/providers/rss/*`，改为 `GET /v1/providers/mp2rss/capabilities`、`GET /v1/providers/mp2rss/health`。
- [providers.module.ts](file:///Users/tao/work/market-analyst-assistant/apps/api/src/providers/providers.module.ts)：导入 `SettingsModule` 与 `FetchersModule`，注册并导出 `Mp2RssProvider`。

### 5.3 Sources 模块（`apps/api/src/sources/`）
- **废弃并删除**：
  - `GET /v1/sources/rss`
  - `POST /v1/sources/rss`
  - `POST /v1/sources/rss/stream`
  - `PATCH /v1/sources/:id/bindings/rss`
  - `CreateRssSourceDto`、`UpdateRssBindingDto`
  - `SourcesService.listRssSources()`、`createRssSource()`、`updateRssBinding()`
- **新增与改造**：
  - `POST /v1/sources/mp2rss`（DTO：`CreateMp2RssSourceDto { articleUrl, groupId?, pollIntervalSec?, priority? }`）：
    - 调用 `Mp2RssProvider.subscribeByArticleUrl(dto.articleUrl)`；
    - 事务写入/合并 `sources` + `source_provider_bindings(provider='mp2rss')` + `ingestion_cursors`；
    - 仅完成订阅登记与落库（不抓取该示例文章入库）；如远端已有历史文章，可在返回前按需触发一次轻量拉取或设 `next_poll_at = now()` 交由调度器同步（推荐直接返回创建结果并将 `next_poll_at = now()`，响应快且不阻塞，或仅做 1 次 `listLatest` 毫秒级拉取）。
  - `POST /v1/sources/mp2rss/sync-subscriptions`（DTO：`{ groupId?, pollIntervalSec? }`）：
    - 调用 `Mp2RssProvider.listSubscriptions()` 获取远端所有 `mp` 订阅；
    - 批量与本地 `sources` 对齐（新增未导入的、合并同名手动来源、更新改名与 `mpLastArticleAt`），返回 `{ total, created, linked, updated }`。
  - `DELETE /v1/sources/:id`：
    - 若目标来源绑定了 `provider = 'mp2rss'`，**先调用 `Mp2RssProvider.unsubscribe(provider_source_id)` 取消远端订阅**，成功后再在事务中删除本地 `sources`、`outbox_events` 与级联文档；
    - 返回 `{ deleted: true, id, name, deleted_documents, provider_deleted: true | null }`。
  - `GET /v1/sources` 与 `GET /v1/groups`：移除 `COALESCE(s.canonical_key, '') NOT LIKE 'rss_feed:%'` 过滤条件；同步清理 [dashboard.service.ts](file:///Users/tao/work/market-analyst-assistant/apps/api/src/dashboard/dashboard.service.ts) 和 [agent-tools.service.ts](file:///Users/tao/work/market-analyst-assistant/apps/api/src/agent/agent-tools.service.ts) 中的同类过滤。

### 5.4 Ingestion 与调度模块（`apps/api/src/ingestion/`）
- [ingestion.service.ts](file:///Users/tao/work/market-analyst-assistant/apps/api/src/ingestion/ingestion.service.ts)：
  - `providerFor()` 移除 `"rss"`，仅保留 `"mp2rss"`；
  - 删除 `onApplicationBootstrap()` 中重置 `rss_feed:%` 来源的旧迁移 SQL；
  - 移除 `resolveDocumentSource()` 中从 `item.sourceIdentifier` 派生新公众号的逻辑，文章直接写入 `binding.source_id`；
  - `ingestOne()`：
    - 使用 `canonicalizeUrl(item.url)` 去重和墓碑检查；
    - `contentMarkdown = stripMarkdownImages(item.contentMarkdown?.trim() || "")`，`contentHtml = ""`；
    - `documents.metadata` 写入 Mp2RSS 轻量元数据（`mp2rss_summary`、`cover_image_url`、`mp2rss_updated_at`）；
    - `provider_receipts.raw_payload_json` 只写不含正文的轻量 `item.raw`；
  - 退避逻辑优先使用 `error.retryAfterSec`（对 `429` 设合理上下限保护，如 60s～7200s），否则沿用默认退避（`auth_required`: 6h，`rate_limited`: 2h，其他: 15m）。
- [ingestion.scheduler.ts](file:///Users/tao/work/market-analyst-assistant/apps/api/src/ingestion/ingestion.scheduler.ts)：
  - **基于 `mpLastArticleAt` 的轻量预检调度**：
    1. 每轮 tick 检查是否存在已启用且到期的 `mp2rss` 来源；
    2. 若有到期来源，先调用一次 `Mp2RssProvider.listSubscriptions()`（每页 50 条，100 个号仅需 2 次请求），构建 `Map<mpId, Mp2RssSubscription>`；
    3. 对到期来源逐一比对：
       - 若远端列表中已找不到该 `mpId`：将 Binding 标记为 `degraded`（`last_error = "该公众号在 Mp2RSS 中已取消订阅"`）并推迟下次检查；
       - 若远端 `mpLastArticleAt` 为 `null`，或未晚于本地已记录的 `mp_last_article_at` 且之前已成功同步过：说明无新文章，直接更新 `last_success_at = now()`、`next_poll_at = now() + poll_interval_sec + jitter`，**跳过 `/articles` 请求**；
       - 若有更新（或首次从未同步过）：调用 `ingestion.syncSource(sourceId)` 拉取最新文章并更新 `provider_config.mp_last_article_at`；
    4. 每轮 tick 对有更新的来源串行或小批量执行（例如单轮最多同步 5 个有更新的公众号），兼顾吞吐量与限流安全。
  - 手动触发 `POST /v1/sources/:id/sync` 与 `POST /v1/sources/:id/history-sync` 仍直接调用对应公众号的 `/articles` 接口，保证用户点击即强一致拉取。

---

## 6. 前端界面改造明细（`apps/web`）

1. **设置页（[SettingsView.tsx](file:///Users/tao/work/market-analyst-assistant/apps/web/app/components/SettingsView.tsx)）**：
   - 顶部新增 **「Mp2RSS 数据源」** 配置卡片（与 LLM、报告投递卡片风格一致）：
     - `API Base URL`（默认 `https://mp2rss.bugcode.dev`）
     - `Feed 密钥`（密码输入框，已配置时显示 `已配置` 标签，留空保存不变）
     - 「测试连接」按钮（调用 `POST /v1/settings/mp2rss/test`，成功展示当前远端已订阅公众号数量）
     - 简短说明引导：前往 `mp2rss.bugcode.dev` 控制台「账户设置」获取 Feed 密钥。
2. **公众号管理页（[SourcesView.tsx](file:///Users/tao/work/market-analyst-assistant/apps/web/app/components/SourcesView.tsx)）**：
   - **废弃移除**：聚合 RSS 表单、`RssImportProgress` 流式进度组件、「RSS 订阅管理」独立表格、`redactFeedUrl`。
   - **新增订阅区**：
     - 「通过文章链接订阅公众号」表单：公众号文章 URL（`https://mp.weixin.qq.com/s/...`）+ 归入分组 + 同步频率 + 「添加订阅」按钮；
     - 标题栏右侧提供 **「从 Mp2RSS 同步订阅」** 次级按钮（一键拉取并导入远端已有公众号）；
     - 底部提示文案：Mp2RSS 首次订阅仅收录后续新文章（平均延迟 2–3 小时），如需补录历史文章可使用文章资料库的批量导入功能。
   - **统一「已管理公众号」主表**：
     - 合并管理所有公众号（Mp2RSS 自动订阅 + 手动来源）；
     - 列信息：公众号名称（含 Mp2RSS/手动标识）、分组下拉、同步频率下拉（仅 Mp2RSS 来源可调，默认 30 分钟）、文章数、最近同步时间、状态徽标（悬浮显示 `last_error`；`rate_limited` 文案改为「接口限流」）、操作区：
       - Mp2RSS 来源：`同步`、`历史同步（近 7 天 / 近 30 天）`、`时间线`、`暂停/启用`、`删除`（确认弹窗明确提示“将同时在 Mp2RSS 取消订阅并删除本地 N 篇文章”）；
       - 手动来源：`时间线`、`删除来源`。
3. **类型与零星文案更新**：
   - [types.ts](file:///Users/tao/work/market-analyst-assistant/apps/web/app/lib/types.ts)：移除 `RssSubscription`，`Source` 保持 `provider` / `provider_source_id` / `provider_status` / `last_success_at` / `last_error` / `poll_interval_sec` 等字段。
   - [ArticlesView.tsx](file:///Users/tao/work/market-analyst-assistant/apps/web/app/components/ArticlesView.tsx)、[DashboardView.tsx](file:///Users/tao/work/market-analyst-assistant/apps/web/app/components/DashboardView.tsx)、[globals.css](file:///Users/tao/work/market-analyst-assistant/apps/web/app/globals.css)：清理残留的 “RSS” / “微信限流” 文案与 `.rss-*` 废弃样式。

---

## 7. 配置项与废弃清单

### 7.1 环境变量变更

**移除**（`.env.example`、`deploy/production.env.example`）：
- `RSS_FETCH_TIMEOUT_MS`
- `RSS_MAX_BYTES`
- `RSS_ARTICLE_CONCURRENCY`

**新增（均可选，优先以设置页加密配置为准）**：
- `MP2RSS_BASE_URL=https://mp2rss.bugcode.dev`
- `MP2RSS_FEED_KEY=`（可选兜底，留空则在控制台「设置」页配置）
- `MP2RSS_FETCH_TIMEOUT_MS=20000`

### 7.2 老逻辑删除与保留总览

| 操作 | 目标 |
| --- | --- |
| **删除文件** | `apps/api/src/providers/rss.provider.ts`、`apps/api/test/rss.provider.spec.ts` |
| **删除接口** | `GET/POST /v1/sources/rss`、`POST /v1/sources/rss/stream`、`PATCH /v1/sources/:id/bindings/rss`、`GET /v1/providers/rss/*` |
| **清理逻辑** | 所有 `rss_feed:%` 过滤补丁、`resolveDocumentSource` 派生逻辑、`RssImportProgress` 与 `.rss-*` 样式 |
| **保留复用** | `apps/api/src/fetchers/wechat/*`（手动导入 + 重复订阅兜底）、`DocumentsService`、`ArticleSummaryService`、`Reports`、`Agent`、`Timeline` |

---

## 8. 测试与验收标准

### 8.1 单元测试更新
- **新增 `apps/api/test/mp2rss.provider.spec.ts`**：
  - Bearer 鉴权头、Base URL 拼接、`401` / `403` / `404` / `429`（含秒数和 HTTP-date 两种 `Retry-After`）/ `503` 错误分类；
  - `listSubscriptions` 自动翻页合并与 `sourceType=mp` 过滤；
  - `subscribeByArticleUrl` 新增差集命中 + 幂等 204 走 `WechatArticleFetcher` 名称匹配兜底；
  - `listLatest` 空列表正常返回、`contentMarkdown` 为空时安全降级、`raw` 不包含正文副本；
  - `listHistory` 按 `since` 截断与末页终止。
- **更新既有测试**：
  - `sources.service.spec.ts`：覆盖创建 Mp2RSS 订阅、同步远端订阅列表、合并存量手动来源、删除时联动调用 `DELETE /open-api/subscriptions/{mpId}`；
  - `ingestion.service.spec.ts`：覆盖 `mp2rss` 直接归属 `binding.source_id`、空列表成功、`Retry-After` 退避、去图与 `raw_payload_json` 精简；
  - `ingestion.scheduler.spec.ts`：覆盖 `mpLastArticleAt` 预检跳过无更新来源、远端取消订阅标 `degraded`、有更新触发 `syncSource`；
  - `agent-tools.service.spec.ts`：确认清理 `rss_feed:%` 过滤后查询正常。

### 8.2 验收检查项
- [ ] 设置页可保存加密的 Mp2RSS Feed 密钥并测试连接成功，密钥不明文返回浏览器。
- [ ] 可通过粘贴公众号文章 URL 完成 Mp2RSS 订阅登记并入库（不额外抓该示例文章）。
- [ ] 可一键「从 Mp2RSS 同步订阅列表」，并与本地同名手动公众号无损合并。
- [ ] 新订阅拉取返回空列表时状态保持 `active`，不报同步异常。
- [ ] 同步文章直接采用 `contentMarkdown` 入库并生成 AI 摘要，文章库、时间线、报告、Agent 均可正常检索阅读。
- [ ] 删除 Mp2RSS 公众号时联动调用远端取消订阅并清理本地数据。
- [ ] 定时调度通过 `mpLastArticleAt` 跳过无更新来源，遇 429 按 `Retry-After` 退避。
- [ ] 老 RSS 代码、接口、环境变量与单元测试全部清理，`npm test`、`npm run typecheck`、`npm run build` 全部通过。
