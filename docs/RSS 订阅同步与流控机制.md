# RSS 订阅同步与流控机制

本文档描述当前代码中已经实现的聚合 RSS 首次同步、手动同步、历史同步、定时同步、并发控制、错误退避和数据入库机制。文档以当前实现为准。

## 1. 机制总览

| 场景 | 触发方式 | Feed 读取范围 | 完成后的下次调度 |
| --- | --- | --- | --- |
| 添加订阅 | `POST /v1/sources/rss` | 添加时验证 Feed；调度器随后执行首次同步 | 创建后立即到期 |
| 手动最新同步 | 控制台“同步”或 `POST /v1/sources/:id/sync` | Feed 中最多前 50 条公众号文章链接 | `poll_interval_sec + jitter` |
| 手动历史同步 | 控制台“历史同步”或 `POST /v1/sources/:id/history-sync` | 近一周或近一个月，按发布时间过滤 | `poll_interval_sec + jitter` |
| 定时同步 | NestJS 调度器 | Feed 中最多前 50 条公众号文章链接 | `poll_interval_sec + jitter` |

所有入口最终进入同一条链路：

```text
读取聚合 RSS Feed
  → 以每个 item > author 创建或匹配公众号
  → 提取并规范化 mp.weixin.qq.com 原文链接
  → 使用 WechatArticleFetcher 获取正文
  → URL 去重、内容版本判断
  → PostgreSQL 事务写入文章、Receipt、Outbox、Cursor 和调度时间
  → Binding 进入 active 或 degraded
```

Feed 只承担 Article Discovery；`item > author` 作为公众号名称和稳定匹配键。文章标题、署名、规范 URL 和正文以原文解析结果为准，不直接采用 Feed 正文。

## 2. 添加订阅与首次同步

控制台提交聚合 RSS URL 后，`SourcesService.createRssSource()` 会：

1. 校验 URL 仅使用 HTTP 或 HTTPS。
2. 请求并解析 Feed，确认其中存在 RSS `item`，且每个 `item` 都包含非空 `author`。
3. 读取 Feed 标题作为订阅容器的默认名称，也允许用户指定订阅名称；该名称不会作为公众号名称。
4. 创建 `sources`、`source_provider_bindings` 和 `ingestion_cursors`。
5. Binding 初始状态写为 `active`，`next_poll_at` 设置为当前时间。

调度器默认每 60 秒扫描一次，因此新订阅通常会在下一次扫描时执行首次同步。用户也可以立即点击“同步”。

Feed URL 在 `canonical_key` 和 Binding 中保存。同一个 Feed 不能重复添加；可以通过以下接口替换已有订阅地址：

```http
PATCH /v1/sources/:id/bindings/rss
Content-Type: application/json

{"feedUrl":"https://example.com/feed.xml"}
```

替换前会验证新 Feed，成功后清除 Binding 错误并将来源重新设为立即到期。

## 3. 最新同步

```http
POST /v1/sources/:id/sync
```

同步步骤如下：

1. 请求完整 Feed。
2. 按 Feed 顺序提取最多 50 条链接。
3. 只保留主机名为 `mp.weixin.qq.com` 的文章。
4. 规范化 URL，并在 Feed 内去重。
5. 以默认 3 个并发任务抓取原文；单篇被删除、受限或解析失败不会阻断整个 Feed。
6. 将成功解析的文章交给统一入库事务。

请求参数 `refresh=false` 仍可传入，但 RSS Provider 每次同步都会直接请求 Feed，不存在独立的上游刷新或缓存触发动作。

## 4. 历史同步

入口：

```http
POST /v1/sources/:id/history-sync
Content-Type: application/json

{"range":"week"}
```

也可以使用 `{"range":"month"}`。时间窗口为从当前时刻向前滚动 7×24 小时或 30×24 小时，不按自然周或自然月计算。

历史同步仍读取当前 Feed，因此可回溯范围由 Feed 自身保留的条目决定：

| `range` | 时间窗口 | 最大候选条目 |
| --- | ---: | ---: |
| `week` | 最近 7 天 | 200 |
| `month` | 最近 30 天 | 700 |

Provider 会优先使用条目的 `pubDate`、`published` 或 `updated` 进行窗口过滤；没有有效 Feed 时间的条目仍会尝试抓取，再以原文发布时间入库。候选数量只是安全上限，并不保证 Feed 提供相应数量的历史文章。

## 5. 定时同步

`IngestionScheduler` 默认每 `SCHEDULER_TICK_MS=60000` 毫秒扫描一次。候选来源必须满足：

```sql
enabled = true AND next_poll_at <= now()
```

每次扫描只选择一个来源：

```sql
ORDER BY priority, next_poll_at
LIMIT 1
```

因此：

- `priority` 数值越小越优先。
- 相同优先级下，逾期更早的来源优先。
- 每轮最多处理一个来源；上一次定时同步未结束时跳过新的 tick。
- `SCHEDULER_ENABLED=false` 会关闭订阅定时同步。

成功同步后：

```text
next_poll_at = 当前时间 + poll_interval_sec + jitter
jitter = 0 ～ min(300, poll_interval_sec × 10%) 之间的随机整数
```

默认间隔为 3600 秒，正常情况下约每 60～65 分钟更新一次。来源从暂停切换为启用时，会把 `next_poll_at` 提前到不晚于当前时间。

## 6. 并发与资源限制

### 6.1 API 进程

`IngestionService` 使用 `syncingSourceIds` 内存锁，防止同一个来源同时运行最新同步和历史同步；重复请求返回 `409 Conflict`。锁在 `finally` 中释放。

调度器使用独立的 `running` 标志，确保单个 API 进程同一时刻最多执行一个定时同步。不同来源的手动同步可以并行。

这些锁仅对单个 Node.js 进程有效。多实例部署需要增加 PostgreSQL advisory lock、任务抢占表或分布式锁。

### 6.2 原文抓取并发

每个 Feed 内的原文抓取并发由 `RSS_ARTICLE_CONCURRENCY` 控制，默认 3，代码限制在 1～8 之间。提高并发会缩短大 Feed 的同步时间，也会增加目标站点压力。

控制台在当前页面存在同步请求时会临时禁用同步控件。这是交互层保护，不是服务端安全边界。

## 7. 错误状态与退避

| 情况 | Provider 分类 | 默认下次调度 |
| --- | --- | ---: |
| 同步成功 | — | `poll_interval_sec + jitter` |
| Feed HTTP 错误、网络错误或超时 | `transient` | 15 分钟后 |
| Feed 过大、URL/协议无效、没有 RSS/Atom 条目 | `invalid_response` | 15 分钟后 |
| Provider 明确返回 `rate_limited` | `rate_limited` | 2 小时后 |
| Provider 明确返回 `auth_required` | `auth_required` | 6 小时后 |

当前 RSS Provider 不需要账号授权，也不主动推断微信限流。单篇公众号原文抓取失败会被跳过；只有 Feed 请求或解析整体失败才会使本次同步失败。

失败时 Binding 进入 `degraded`，记录 `last_error_at` 和最多 1000 字符的 `last_error`，同时递增 `ingestion_cursors.consecutive_failures`。成功提交后 Binding 回到 `active`，连续失败数清零。

应用重启时，带有 `sync_started_at` 的中断任务会被标记为 `degraded`，用户或调度器可以重新发起同步。

## 8. 统一入库与去重

最新同步、历史同步和定时同步共享相同事务：

1. 规范化文章 URL，以 `canonical_url` 全局唯一索引去重。
2. 使用标题、HTML 和 Markdown 正文计算 SHA-256 内容哈希。
3. URL 不存在时创建文章，记为 `created`。
4. URL 已存在但内容哈希变化时更新文章并增加 `content_version`，记为 `updated`。
5. URL 和内容都相同时记为 `duplicated`。
6. URL 命中 `document_tombstones` 时记为 `ignored`，不重新导入用户已删除的文章。
7. `provider_receipts` 按 Binding 和 Feed Item ID 幂等保存发现回执。
8. 新建或更新文章时写入 `document.created` / `document.updated` Outbox 事件。
9. 推进 Cursor、Binding 状态、最近文章时间和 `next_poll_at`。

文章、Cursor、Binding 和调度时间位于同一个 PostgreSQL 事务中；任一步失败都会回滚本次数据库变更。事务提交后，系统为需要更新的文章生成时间线摘要。

同步结果包含 `discovered`、`created`、`updated`、`duplicated`、`ignored`、`summarized` 和 `summary_failed` 等统计字段。

## 9. 配置参数

| 参数 | 默认值 | 说明 |
| --- | ---: | --- |
| `SCHEDULER_ENABLED` | `true` | 是否启用定时同步 |
| `SCHEDULER_TICK_MS` | `60000` | 到期来源扫描周期 |
| `poll_interval_sec` | `3600` | 单来源同步间隔，可设 300～86400 秒 |
| `RSS_FETCH_TIMEOUT_MS` | `20000` | 单次 Feed HTTP 请求超时 |
| `RSS_MAX_BYTES` | `5242880` | Feed 最大字节数 |
| `RSS_ARTICLE_CONCURRENCY` | `3` | 单个 Feed 内的原文抓取并发数 |
| Web API 代理超时 | `120000` | Web 到 API 的代理请求上限 |

环境变量示例见 [`.env.example`](../.env.example)，Compose 配置见 [`docker-compose.yml`](../docker-compose.yml)。

## 10. 当前边界与运维注意事项

1. **历史范围受 Feed 保留策略限制。** Feed 没有提供的旧文章无法通过历史同步恢复。
2. **Feed 时间并非总是可靠。** 缺失或错误的条目时间可能影响历史候选过滤，最终文章时间以原文解析优先。
3. **单篇失败不会拖垮整个订阅。** 这提高了可用性，但同步结果可能少于 Feed 条目数，应结合日志排查长期缺失的文章。
4. **内存锁不是分布式锁。** 多实例部署需要数据库级或分布式协调。
5. **调度器每轮只处理一个来源。** 大量来源同时到期时，延迟会按扫描周期累积。
6. **Feed URL 必须由部署者信任。** 当前服务端会主动请求用户配置的 HTTP/HTTPS 地址，公网部署应额外考虑 SSRF 网络隔离策略。

## 11. 主要实现位置

- RSS 来源创建与 Feed 替换：[`apps/api/src/sources/sources.service.ts`](../apps/api/src/sources/sources.service.ts)
- 手动同步 API：[`apps/api/src/ingestion/ingestion.controller.ts`](../apps/api/src/ingestion/ingestion.controller.ts)
- 同步编排、状态、退避与入库：[`apps/api/src/ingestion/ingestion.service.ts`](../apps/api/src/ingestion/ingestion.service.ts)
- 定时来源扫描：[`apps/api/src/ingestion/ingestion.scheduler.ts`](../apps/api/src/ingestion/ingestion.scheduler.ts)
- Feed 解析、过滤与原文抓取：[`apps/api/src/providers/rss.provider.ts`](../apps/api/src/providers/rss.provider.ts)
- 微信文章抓取器：[`apps/api/src/fetchers/wechat/wechat-article-fetcher.ts`](../apps/api/src/fetchers/wechat/wechat-article-fetcher.ts)
- 控制台订阅与同步操作：[`apps/web/app/components/SourcesView.tsx`](../apps/web/app/components/SourcesView.tsx)
- 数据表与游标结构：[`apps/api/src/data/postgres.service.ts`](../apps/api/src/data/postgres.service.ts)
