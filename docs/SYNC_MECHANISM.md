# 公众号同步与流控机制

本文档描述当前代码中已经实现的公众号首次采集、手动同步、历史同步、定时同步、并发控制、限流退避和数据入库机制。文档以当前实现为准，不描述规划中的分布式任务系统。

## 1. 机制总览

| 场景 | 触发方式 | 是否触发 WeRSS 微信采集 | 读取范围 | 完成后的下次调度 |
| --- | --- | --- | --- | --- |
| 添加公众号 | `POST /v1/sources` | 是，由 WeRSS 注册公众号时启动首次采集 | 当前配置为 1 个发布页 | 添加后默认约 4～5 分钟由本系统首次导入 |
| 手动最新同步 | 控制台“同步”或 `POST /v1/sources/:id/sync` | 默认是；首次采集阶段除外 | 最多读取 WeRSS 缓存中的最新 50 篇 | `poll_interval_sec + jitter` |
| 手动缓存导入 | `POST /v1/sources/:id/sync?refresh=false` | 否 | 最多读取最新 50 篇缓存 | `poll_interval_sec + jitter` |
| 手动历史同步 | 控制台“历史同步”或 `POST /v1/sources/:id/history-sync` | 是 | 近一周或近一个月，按发布时间精确过滤 | `poll_interval_sec + jitter` |
| 定时同步 | NestJS 调度器 | 是；首次导入阶段不重复触发 | 最新 50 篇缓存 | `poll_interval_sec + jitter` |

所有同步入口最终都进入同一个入库流程：

```text
触发同步
  → 检查同源/全局刷新并发
  → Binding 状态改为 syncing
  → 调用 WeRSS 或读取 WeRSS 缓存
  → 标准化、URL 去重、内容版本判断
  → 在一个 PostgreSQL 事务中写入文章、Receipt、Outbox、Cursor 和调度时间
  → Binding 进入 active / rate_limited / auth_required / degraded
```

## 2. 添加公众号与首次采集

### 2.1 添加时发生的操作

控制台添加公众号后，`SourcesService.createSource()` 会：

1. 调用 WeRSS `POST /mps` 注册公众号，并保存 WeRSS 返回的内部订阅 ID（通常以 `MP_WXS_` 开头）。
2. WeRSS 在注册新公众号时启动自己的首次后台采集。
3. 在本系统中创建 `sources`、`source_provider_bindings` 和 `ingestion_cursors`。
4. Binding 初始状态写为 `syncing`。
5. `next_poll_at` 设置为当前时间加 `INITIAL_SOURCE_SYNC_DELAY_SEC`，默认 240 秒，且代码保证最少 60 秒。

Compose 中 WeRSS 的 `MAX_PAGE=1`，因此首次后台采集默认只取 1 个发布页。

### 2.2 首次数据导入时间

本系统调度器默认每 60 秒扫描一次。按默认参数计算：

```text
添加时间
  + 240 秒首次延迟
  + 0～不足 60 秒的调度扫描等待
  ≈ 添加后 4～5 分钟首次导入
```

首次导入识别条件是：Binding 状态为 `syncing`，并且 `last_success_at` 为空。此时本系统不会再次触发 WeRSS 更新，而是等待并读取注册阶段产生的缓存。

如果本地还没有任何文章，最多等待 `WERSS_INITIAL_IMPORT_WAIT_MS`，默认 60 秒；等待期间每隔 `WERSS_SYNC_POLL_MS`，默认 5 秒，检查一次缓存。等待结束仍为空时，按限流处理并进入 2 小时冷却。

首次采集未完成时，历史同步会返回 `409 Conflict`，避免与首次后台采集重叠。

## 3. 手动最新同步

### 3.1 入口

```http
POST /v1/sources/:id/sync
```

默认行为等价于 `refresh=true`：

1. 调用 WeRSS `/mps/update/:providerSourceId` 触发最新页采集。
2. 读取 WeRSS 缓存中的最新 50 篇文章。
3. 缓存摘要缺少正文时，逐篇尝试读取详情；详情失败不会丢弃标题级文章。
4. 将读取结果交给统一入库事务。

也可以只导入现有缓存而不触发微信采集：

```http
POST /v1/sources/:id/sync?refresh=false
```

控制台当前没有暴露 `refresh=false`，它主要用于接口调用或排错。

### 3.2 缓存等待规则

- 本地没有文章时：设置 `requireContent=true`，最多等待 `WERSS_SYNC_WAIT_MS`，默认 240 秒，直到 WeRSS 缓存出现文章。
- 本地已有文章时：不等待 WeRSS 的异步刷新完成，触发更新后立即读取当前缓存。

因此，对已有文章的公众号点击“同步”时，本次响应可能只导入刷新前的缓存；WeRSS 后台稍后采集到的新文章，会在下一次手动或定时同步时进入本地数据库。

### 3.3 WeRSS 限流时的降级

只有 WeRSS 返回 HTTP 429，或业务消息明确包含频率、频繁、限流、风控、rate、risk、环境异常等限流信号时，Provider 才判定为限流。此时不会立即放弃，而是继续读取已有缓存：

- 缓存中有文章：正常入库缓存数据，返回 `status=rate_limited`，Binding 进入 `rate_limited`，下次调度延后 2 小时。
- 本地和缓存都为空：等待窗口结束后抛出限流错误，同样进入 2 小时退避。

前一种情况被视为“缓存导入成功但刷新限流”：`last_success_at` 和成功轮询时间会更新，Cursor 的连续失败数会清零。

如果 WeRSS 更新请求正常完成但等待窗口结束后缓存仍为空，不能据此证明微信限流。Provider 会抛出 `no_content`，在错误中保留 WeRSS 返回的 `total`、`list`、`time_span`、`sync_time`、`updated_at` 等可用诊断字段；Binding 进入 `degraded`，15 分钟后重试。

## 4. 手动历史同步

### 4.1 入口与范围

```http
POST /v1/sources/:id/history-sync
Content-Type: application/json

{"range":"week"}
```

或：

```json
{"range":"month"}
```

范围映射如下：

| `range` | 时间窗口 | WeRSS 发布页数 | 最小观察时间 |
| --- | ---: | ---: | ---: |
| `week` | 当前时刻往前 7×24 小时 | 2 页 | 40 秒 |
| `month` | 当前时刻往前 30×24 小时 | 7 页 | 140 秒 |

时间窗口是滚动时间，不是按自然周或自然月计算。

### 4.2 历史采集完成判定

WeRSS 的多页更新在后台执行，当前接口不返回可靠的任务完成状态。因此应用采用以下组合判定：

1. 触发前读取公众号的 `sync_time/updated_at` 标记。
2. 调用 `/mps/update/:id?start_page=0&end_page=N`。
3. 每隔 `WERSS_SYNC_POLL_MS` 读取来源标记和历史缓存。
4. 必须先观察到 WeRSS 来源标记变化，确认后台任务已经启动。
5. 必须达到 `页数 × 20 秒` 的最小观察时间。
6. 缓存文章 ID、更新时间和正文长度连续 `WERSS_HISTORY_SETTLE_MS`（默认 30 秒）不再变化，才认为本次可导入数据已经稳定。
7. 总等待超过 `WERSS_HISTORY_SYNC_WAIT_MS`（默认 30 分钟）时，抛出瞬时错误并进入 15 分钟退避。

这是基于缓存稳定性的完成推断，不是 WeRSS 任务状态回调。

### 4.3 历史数据读取与过滤

- 每次从 WeRSS 缓存按 100 篇分页读取。
- 最多检查 500 篇缓存文章。
- 读取顺序按 WeRSS 的发布时间倒序结果处理；看到早于时间窗口的文章后停止继续翻页。
- 最终只保留 `published_at >= since` 的文章。
- 没有有效发布时间的文章不会进入本次历史同步结果。

如果历史更新触发时直接被限流，应用跳过稳定等待，只导入 WeRSS 当前已经缓存且位于时间窗口内的数据，然后进入 2 小时冷却。

## 5. 定时同步

### 5.1 调度器扫描

调度器由 `IngestionScheduler` 提供，默认每 `SCHEDULER_TICK_MS=60000` 毫秒执行一次。满足以下条件的来源才会进入候选集合：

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
- 多个来源同时到期时不会一次全部执行，而是每轮最多处理一个。
- 当前同步未结束时，调度器的后续 tick 会直接跳过。
- 手动最新同步或历史同步正在占用 WeRSS 微信刷新通道时，调度器会跳过本轮，下一轮再检查；这种资源占用属于正常延后，不记录为同步失败。
- `SCHEDULER_ENABLED=false` 会完全关闭本系统的公众号定时同步。

Compose 中 `ENABLE_JOB=False` 会关闭 WeRSS 自身的全局定时任务，避免 WeRSS 和本系统同时独立调度。

### 5.2 正常同步间隔与错峰

每个来源的 `poll_interval_sec` 默认是 3600 秒，允许范围为 300～86400 秒。一次成功同步后：

```text
next_poll_at = 当前时间 + poll_interval_sec + jitter
jitter = 0 ～ min(300, poll_interval_sec × 10%) 之间的随机整数（不含上界）
```

默认 3600 秒间隔对应 0～299 秒随机抖动，即正常情况下约每 60～65 分钟更新一次。

手动最新同步和手动历史同步也会重新计算 `next_poll_at`，所以手动同步会顺延下一次定时同步。

来源从暂停切换为启用时，会把 `next_poll_at` 提前到不晚于当前时间，通常会在下一次调度 tick 被选中。

### 5.3 定时同步的读取范围

定时同步调用的是最新同步，不会自动执行近一周或近一个月历史回溯。普通 WeRSS 更新没有显式页参数，使用 WeRSS 默认的 1 个发布页；随后本系统最多读取最新 50 篇缓存文章。

## 6. 并发与流控

当前共有三层控制。

### 6.1 控制台层

- 同一个浏览器页面存在同步请求时，所有公众号的最新同步和历史同步控件都会被禁用。
- 首次采集状态为 `syncing` 且预定首次导入时间尚未到达时，禁用同步操作。
- 状态为 `rate_limited` 且 `next_poll_at` 尚未到达时显示“冷却中”并禁用同步。
- 任一来源处于 `syncing` 时，页面每 5 秒刷新一次来源列表。

这只是交互层保护，不是服务端安全边界。直接调用 API 可以绕过按钮禁用和冷却提示。

### 6.2 API 进程层

`IngestionService` 使用两个内存锁：

| 锁 | 作用 |
| --- | --- |
| `syncingSourceIds` | 同一个公众号不能同时运行最新同步、缓存导入或历史同步；重复请求返回 `409 Conflict` |
| `refreshOwnerSourceId` | 同一时刻只允许一个公众号进入“触发 WeRSS 微信采集”的代码段；其它公众号返回 `409 Conflict` |

此外，调度器自身使用 `running` 标志，防止上一次定时同步未结束时再次启动定时任务；发现刷新通道已被手动任务占用时会直接延后，检查与真正启动之间偶发的并发冲突也按正常延后处理。

所有锁都会在 `finally` 中释放，即使同步失败也不会永久占用。

这些都是单个 Node.js/NestJS 进程内的内存锁。如果将 API 扩容为多个进程或多个实例，实例之间不会共享锁；届时需要 PostgreSQL advisory lock、任务表抢占或分布式锁。

### 6.3 WeRSS 配置层

当前 Compose 参数：

| 参数 | 当前值 | 作用 |
| --- | --- | --- |
| `ENABLE_JOB` | `False` | 关闭 WeRSS 自身全局定时任务 |
| `THREADS` | `1` | 降低 WeRSS 队列并行度 |
| `MAX_PAGE` | `1` | WeRSS 注册公众号及其默认任务的采集页数；当前首次采集为 1 页 |

本系统的普通最新同步调用 WeRSS 更新接口时不传页数，使用该接口默认的 1 页。历史同步显式传入 2 页或 7 页，不受 Compose 中 `MAX_PAGE=1` 的首次采集配置限制。

需要注意：WeRSS 更新接口本身会启动后台采集。对已有本地文章的普通同步不会等待后台采集完成，因此 API 内存锁可能先于 WeRSS 后台任务释放；这些配置和锁能降低重叠概率，但目前不能构成跨进程、覆盖整个 WeRSS 后台生命周期的强互斥保证。

## 7. 错误分类、状态与退避

### 7.1 Provider 错误分类

| 情况 | Provider 分类 |
| --- | --- |
| HTTP 401 / 403，或业务消息含登录、授权、session、auth | `auth_required` |
| HTTP 429，或业务消息含频率、频繁、限流、风控、rate、risk、环境异常 | `rate_limited` |
| WeRSS 更新成功，但等待结束后缓存仍无文章 | `no_content` |
| HTTP 5xx、网络错误、请求超时 | `transient` |
| 其它非成功响应、业务错误、非 JSON 响应 | `invalid_response` |

Controller 会把 Provider 错误转换为 HTTP `502 Bad Gateway`；并发冲突保持 HTTP `409 Conflict`。

### 7.2 Binding 状态

| 状态 | 含义 |
| --- | --- |
| `syncing` | 正在采集，或新增来源尚未完成首次导入 |
| `active` | 最近一次同步成功 |
| `rate_limited` | 微信/WeRSS 限流，进入冷却 |
| `auth_required` | WeRSS 或微信授权不可用 |
| `degraded` | 瞬时错误、无效响应或其它同步异常 |

来源的 `enabled=false` 是独立的暂停标志；暂停不会重写 Binding 状态，控制台统一显示“已暂停”。

### 7.3 退避时间

| 结果 | 下次允许定时同步的时间 |
| --- | ---: |
| 成功 | `poll_interval_sec + jitter` |
| 刷新限流但缓存导入成功 | 2 小时后 |
| 抛出的 `rate_limited` 错误 | 2 小时后 |
| `auth_required` | 6 小时后 |
| `no_content`、`transient` 或 `invalid_response` | 15 分钟后 |

抛出错误时会记录 `last_error_at`、最多 1000 字符的 `last_error`，并递增 `ingestion_cursors.consecutive_failures`。成功提交时会把连续失败数归零。

服务端当前不会检查手动请求是否处于 `next_poll_at` 冷却期。控制台会禁用按钮，但直接调用同步 API 仍会进入 Provider；WeRSS 可能再次返回频率限制。

## 8. 统一入库与去重

最新同步、历史同步和定时同步共享相同的入库事务：

1. 规范化文章 URL，并以 `canonical_url` 全局唯一索引去重。
2. 使用标题和纯文本正文计算 SHA-256 内容哈希。
3. URL 不存在时创建文章，记为 `created`。
4. URL 已存在但内容哈希变化时更新文章并增加 `content_version`，记为 `updated`。
5. URL 和内容都相同时记为 `duplicated`。
6. URL 命中 `document_tombstones` 时记为 `ignored`，不会重新导入用户已经删除的文章。
7. 无正文文章以 `partial` 状态保存；有正文时为 `ready`。
8. `provider_receipts` 按 Binding 和 Provider Item ID 幂等更新原始回执。
9. 新建或更新文章时写入 `document.created` / `document.updated` Outbox 事件。
10. 成功提交后推进 `last_seen_published_at`、`last_successful_poll_at`、Binding 状态和 `next_poll_at`。

文章写入、Cursor、Binding 状态和下次调度时间位于同一个 PostgreSQL 事务中；其中任何一步失败都会回滚本次同步的数据库变更。

同步接口返回以下统计：

| 字段 | 含义 |
| --- | --- |
| `discovered` | 本次 Provider 返回并参与入库判断的文章数 |
| `created` | 新建文章数 |
| `updated` | 内容变化并升级版本的文章数 |
| `duplicated` | 已存在且内容未变化的文章数 |
| `ignored` | 用户已删除并由删除标记阻止重新导入的文章数 |

## 9. 配置参数

| 参数 | 默认值 | 说明 |
| --- | ---: | --- |
| `SCHEDULER_ENABLED` | `true` | 是否启用公众号定时同步 |
| `SCHEDULER_TICK_MS` | `60000` | 到期来源扫描周期 |
| `INITIAL_SOURCE_SYNC_DELAY_SEC` | `240` | 添加来源后首次导入延迟，代码最小值 60 秒 |
| `WERSS_INITIAL_IMPORT_WAIT_MS` | `60000` | 首次导入等待空缓存的最长时间 |
| `WERSS_SYNC_WAIT_MS` | `240000` | 普通同步在本地无文章时等待空缓存的最长时间 |
| `WERSS_SYNC_POLL_MS` | `5000` | WeRSS 缓存轮询间隔 |
| `WERSS_HISTORY_SYNC_WAIT_MS` | `1800000` | 历史同步总等待上限，默认 30 分钟 |
| `WERSS_HISTORY_SETTLE_MS` | `30000` | 历史缓存连续不变化的稳定时间 |
| WeRSS `requestTimeoutMs` | `30000` | 单次 WeRSS HTTP 请求超时，可在系统配置中修改 |
| Next API 代理超时 | 历史同步上限 + 60 秒 | 当前默认 31 分钟，避免长时间历史同步被 Web 代理提前中断 |
| `poll_interval_sec` | `3600` | 单个来源正常同步间隔，可设 300～86400 秒 |
| WeRSS `MAX_PAGE` | `1` | 注册公众号及 WeRSS 默认任务的采集页数；普通更新接口自身也默认 1 页 |
| WeRSS `THREADS` | `1` | WeRSS 队列线程数 |

环境变量示例见 [`.env.example`](.env.example)，Compose 默认值见 [`docker-compose.yml`](docker-compose.yml)。

## 10. 当前边界与运维注意事项

1. **普通同步不是强一致刷新。** 已有本地文章时，应用触发 WeRSS 后立即读取缓存，可能需要下一次同步才能看到刚采集的新文章。
2. **历史完成状态是推断值。** 当前依靠来源启动标记、最小等待时间和缓存稳定时间，没有 WeRSS 任务完成回调；后台线程中的错误也不一定出现在最初的 HTTP 响应中。
3. **历史扫描最多 500 篇。** 极高频公众号在一个月内超过此数量时，窗口数据可能不完整。
4. **内存锁不是分布式锁。** 当前单进程开发部署有效，多实例部署需要新增数据库级或分布式协调。
5. **前端冷却可以被 API 绕过。** 自动调度会遵守 `next_poll_at`，但服务端手动同步接口没有冷却期拦截。
6. **调度器每轮只处理一个来源。** 大量来源同时到期时，实际延迟会按 60 秒扫描粒度累积。
7. **微信风控仍由上游决定。** `THREADS=1`、页数限制、错峰和退避只能降低频率，不能保证不触发平台限制。

## 11. 主要实现位置

- 首次延迟、来源启停：[`apps/api/src/sources/sources.service.ts`](apps/api/src/sources/sources.service.ts)
- 手动同步 API：[`apps/api/src/ingestion/ingestion.controller.ts`](apps/api/src/ingestion/ingestion.controller.ts)
- 同步编排、状态、退避与入库：[`apps/api/src/ingestion/ingestion.service.ts`](apps/api/src/ingestion/ingestion.service.ts)
- 定时来源扫描：[`apps/api/src/ingestion/ingestion.scheduler.ts`](apps/api/src/ingestion/ingestion.scheduler.ts)
- WeRSS 更新、缓存轮询与历史过滤：[`apps/api/src/providers/werss.provider.ts`](apps/api/src/providers/werss.provider.ts)
- 控制台按钮、冷却提示和状态轮询：[`apps/web/app/components/SourcesView.tsx`](apps/web/app/components/SourcesView.tsx)
- 数据表与游标结构：[`apps/api/src/data/postgres.service.ts`](apps/api/src/data/postgres.service.ts)
