# Mp2RSS 公众号订阅设计

> 本文档描述当前基于 [Mp2RSS Open API](https://mp2rss.bugcode.dev/docs/api/) 实现的微信公众号订阅、文章拉取、数据存储与定时预检调度机制。整体系统数据链路见 [文档中心](../README.md)。

---

## 1. 核心设计原则

1. **一公众号一绑定**：每个订阅公众号在 `sources` 表中独立对应一条记录，挂载一条 `source_provider_bindings(provider = 'mp2rss')`，以 Mp2RSS 整数 `mpId` 作为稳定业务主键（不受公众号改名影响）。
2. **直用结构化 Markdown**：同步文章直接采用 Mp2RSS 返回的 `contentMarkdown`（去图后写入 `documents.content_markdown`，`content_html` 置空），不主动抓取微信原文 HTML；前端阅读器在 `content_html` 为空时自动使用 Markdown 视图。
3. **本地沉淀规范化副本**：所有文章均写入本地 PostgreSQL `documents` 表，保障跨公众号检索、时间线、AI 摘要缓存、定时报告与 Agent 溯源在远端退订或会员变动时依然可用。
4. **仅登记订阅**：通过文章 URL 新增订阅时，仅完成 Mp2RSS 远端登记与本地来源落库，不顺带抓取该示例文章入库（历史文章补录见 [手动导入公众号文章方案](./手动导入公众号文章.md)）。
5. **删除联动退订**：删除已绑定 `mp2rss` 的公众号时，先调用 `DELETE /open-api/subscriptions/{mpId}` 取消远端订阅以释放配额，再删除本地来源与关联文档。

---

## 2. Mp2RSS Open API 契约与适配

- **默认地址**：`https://mp2rss.bugcode.dev`（可配置）
- **鉴权方式**：`Authorization: Bearer <feed_key>`（取自控制台「账户设置」中的 Feed 密钥，重置后旧凭据即时失效）
- **信息源过滤**：仅接入公众号（`sourceType = "mp"`）

### 2.1 调用的远端端点

| 端点 | 用途 | 关键契约 |
| --- | --- | --- |
| `GET /open-api/subscriptions` | 测活、全量对齐订阅、定时预检、`POST` 后定位 `mpId` | `sourceType=mp`，`pageSize` 最大 50；返回 `{ items: [{ mpId, mpName, mpAvatarUrl, createdAt, mpLastArticleAt }], total }` |
| `POST /open-api/subscriptions` | 通过公众号文章 URL 登记订阅 | Body `{ articleUrl }`；成功返回 **`204 No Content`**（幂等、无响应体） |
| `DELETE /open-api/subscriptions/{mpId}` | 取消订阅公众号 | 成功返回 **`204 No Content`**（幂等；24h 内重订不占新配额） |
| `GET /open-api/subscriptions/{mpId}/articles` | 分页拉取已订阅公众号文章 | `pageSize` 最大 100；按 `publishedAt DESC` 排序，**无 `total`**，以 `items.length < pageSize` 判末页 |

### 2.2 关键边界处理

- **204 无响应体定位 `mpId`**：`subscribeByArticleUrl()` 先校验 `https://mp.weixin.qq.com/s...`，在 `POST` 前后各分页拉取一次远端 MP 列表取差集定位新增 `mpId`；若因该号早已订阅导致差集为空（幂等 204），则回退调用 [WechatArticleFetcher](./手动导入公众号文章.md) 提取公众号名称，在远端列表中按名称匹配。
- **新订阅空窗期**：Mp2RSS 首次订阅不回溯历史文章，发文到 API 可见平均延迟 **2–3 小时**。拉取返回 `items: []` 视为正常成功（`discovered: 0`），Binding 保持 `active`。
- **Receipt 去冗余**：`provider_receipts.raw_payload_json` 只保存轻量元数据（`mp_id`、`article_id`、`title`、`summary`、`cover_image_url`、`original_url`、`published_at`、`updated_at`），**不重复存储 `contentMarkdown`**。
- **摘要归属**：Mp2RSS 自带的 `summary` 存入 `documents.metadata.mp2rss_summary`；`documents.summary` 仍由 `ArticleSummaryService` 生成 AI 市场情报摘要。

### 2.3 错误分类与退避策略

非 2xx 响应统一解析 `{ errorMessage }` 与 `Retry-After` 头（支持整数秒与 HTTP-date）：

| HTTP 状态码 | 场景 | `ProviderErrorKind` | Binding 状态 | 退避时长 |
| --- | --- | --- | --- | --- |
| `401` | Feed 密钥缺失、无效或已重置 | `auth_required` | `auth_required` | 6 小时 |
| `403` | Mp2RSS 会员已过期 | `auth_required` | `auth_required` | 6 小时 |
| `404`（拉文章） | 远端未订阅或已取消订阅 | `invalid_response` | `degraded` | 6 小时 |
| `404` / `400`（订阅） | 链接无法识别 / 参数错 / 达套餐上限 | `invalid_response` | — | 直接返回 400 中文提示 |
| `429` | 服务端限流 | `rate_limited` | `rate_limited` | 优先取 `Retry-After`（夹紧 60s～7200s），默认 2 小时 |
| `5xx` / 超时 | 远端临时故障 | `transient` | `degraded` | 15 分钟 |

---

## 3. 本系统 API 接口

| 方法与路径 | 用途 |
| --- | --- |
| `GET /v1/settings/mp2rss` | 读取脱敏后的 Mp2RSS 配置（`baseUrl`、`hasFeedKey`） |
| `PUT /v1/settings/mp2rss` | AES-256-GCM 加密保存配置（`feedKey` 留空则保持原值） |
| `POST /v1/settings/mp2rss/test` | 测试 Feed 密钥与连通性，返回远端已订阅公众号总数 |
| `GET /v1/providers/mp2rss/capabilities` | 查询 Provider 能力声明 |
| `GET /v1/providers/mp2rss/health` | 查询 Mp2RSS 健康状态 |
| `GET / POST / PATCH / DELETE /v1/groups` | 来源分组管理 |
| `GET /v1/sources` | 查询全部公众号来源、同步状态与文章统计 |
| `POST /v1/sources/mp2rss` | 通过文章 URL 登记单个公众号订阅（`{ articleUrl, groupId?, pollIntervalSec?, priority? }`） |
| `POST /v1/sources/mp2rss/sync-subscriptions` | 一键拉取 Mp2RSS 账户全部 MP 订阅并对齐本地来源 |
| `PATCH /v1/sources/:id` | 修改名称、分组、同步频率（300～86400s）、优先级或启停状态 |
| `DELETE /v1/sources/:id` | 取消远端订阅并级联删除本地来源及关联文档 |
| `POST /v1/sources/:id/sync` | 手动拉取最新文章（最多 50 篇） |
| `POST /v1/sources/:id/history-sync` | 历史分页同步（`{"range":"week"}` 近 7 天最多 2 页；`{"range":"month"}` 近 30 天最多 7 页，受远端订阅后收录范围限制） |
| `GET /v1/sources/:id/timeline` | 单来源时间线查询 |

---

## 4. 存储模型与来源合并

PostgreSQL 表结构在 [`apps/api/src/data/postgres.service.ts`](../../apps/api/src/data/postgres.service.ts) 中以幂等 SQL 维护：

- **`app_settings`**：`key = 'mp2rss'`，AES-256-GCM 加密存储 `{ baseUrl, feedKey }`；未保存或留空时回退环境变量。
- **`sources`**：`platform = 'wechat_mp'`，`canonical_key = 'mp2rss:<mpId>'`（复用存量手动来源时保留原键），默认 `poll_interval_sec = 1800`（30 分钟）。
- **`source_provider_bindings`**：`provider = 'mp2rss'`，`provider_source_id = String(mpId)`（唯一约束防重），`provider_config` 记录 `{ mp_id, mp_name, mp_avatar_url, mp_last_article_at }`。
- **`ingestion_cursors`**：记录 `last_seen_published_at`、`last_successful_poll_at`、`consecutive_failures`。
- **`documents` & `document_tombstones`**：按 `canonical_url` 全局唯一去重，按 `sha256(title + html + markdown)` 判断内容变更并递增 `content_version`；命中 `document_tombstones` 的已删文章自动记为 `ignored` 不再重入。

### 与存量手动来源合并

新增订阅或同步远端列表时，事务内按优先级处理：
1. 已存在 `(provider = 'mp2rss', provider_source_id = String(mpId))` → 直接更新名称与头像配置（单条新增时抛 `409 Conflict`）；
2. 存在同名且未绑定 `mp2rss` 的存量手动来源（`platform = 'wechat_mp' AND lower(name) = lower(mpName)`）→ 复用该 `source_id` 挂载 Binding 与 Cursor，保留原有分组与历史文章；
3. 均不存在 → 新建 `sources`、`source_provider_bindings` 与 `ingestion_cursors`。

---

## 5. 定时调度与预检流控

[`IngestionScheduler`](../../apps/api/src/ingestion/ingestion.scheduler.ts) 默认每 `SCHEDULER_TICK_MS`（60 秒）执行一轮扫描，利用列表接口的 `mpLastArticleAt` 避免全量轮询触发限流：

1. 查询最多 50 个已启用且到期（`next_poll_at <= now()`）的 `mp2rss` 来源；无到期来源时不发任何远端请求。
2. 调用一次 `listSubscriptions()` 获取远端全量 MP 清单与各号 `mpLastArticleAt`：
   - **远端已退订**（`mpId` 不在清单中）：将 Binding 标为 `degraded` 并推迟 6 小时。
   - **无新文章**（此前已成功同步过，且 `mpLastArticleAt` 为空或未晚于本地记录的 `mp_last_article_at`）：直接推进 `next_poll_at = now + poll_interval_sec + jitter`，更新名称/头像并**跳过 `/articles` 请求**。
   - **有新文章或首次同步**：执行 `IngestionService.syncSource()` 并在成功后刷新本地 `mp_last_article_at`；单轮最多同步 5 个有更新来源，遇 `401`/`403`/`429` 立即中止本轮。
3. **预检本身失败**：将到期来源统一标记对应异常状态（`auth_required` / `rate_limited` / `degraded`）并按退避规则推迟调度，确保 Dashboard 及时告警。
4. **并发保护**：`IngestionService` 通过内存 `syncingSourceIds` 防止同源重入（冲突返回 `409`）；调度器通过 `running` 标志防止 tick 重叠；应用重启时自动将遗留的 `syncing` 任务恢复为 `degraded`。

---

## 6. 环境配置与源码索引

### 环境变量

| 参数 | 默认值 | 说明 |
| --- | ---: | --- |
| `MP2RSS_BASE_URL` | `https://mp2rss.bugcode.dev` | Mp2RSS API 地址（设置页保存值优先） |
| `MP2RSS_FEED_KEY` | 空 | 可选环境变量兜底；推荐在控制台「设置」页加密保存 |
| `MP2RSS_FETCH_TIMEOUT_MS` | `20000` | 单次 Mp2RSS API 请求超时（毫秒） |
| `SCHEDULER_ENABLED` | `true` | 是否启用定时订阅同步 |
| `SCHEDULER_TICK_MS` | `60000` | 定时调度扫描周期（毫秒） |

### 核心文件

- 配置存储与接口：[`settings.service.ts`](../../apps/api/src/settings/settings.service.ts)、[`settings.controller.ts`](../../apps/api/src/settings/settings.controller.ts)
- Open API 适配器：[`mp2rss.provider.ts`](../../apps/api/src/providers/mp2rss.provider.ts)、[`providers.controller.ts`](../../apps/api/src/providers/providers.controller.ts)
- 订阅管理：[`sources.service.ts`](../../apps/api/src/sources/sources.service.ts)、[`sources.controller.ts`](../../apps/api/src/sources/sources.controller.ts)
- 采集入库与预检调度：[`ingestion.service.ts`](../../apps/api/src/ingestion/ingestion.service.ts)、[`ingestion.scheduler.ts`](../../apps/api/src/ingestion/ingestion.scheduler.ts)
- 前端配置与管理界面：[`SettingsView.tsx`](../../apps/web/app/components/SettingsView.tsx)、[`SourcesView.tsx`](../../apps/web/app/components/SourcesView.tsx)
- 单元测试：[`mp2rss.provider.spec.ts`](../../apps/api/test/mp2rss.provider.spec.ts)、[`sources.service.spec.ts`](../../apps/api/test/sources.service.spec.ts)、[`ingestion.service.spec.ts`](../../apps/api/test/ingestion.service.spec.ts)、[`ingestion.scheduler.spec.ts`](../../apps/api/test/ingestion.scheduler.spec.ts)
