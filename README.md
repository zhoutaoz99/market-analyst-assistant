# 市场分析助手 MVP

面向微信公众号研究场景的私有化市场情报助手。系统通过 WeRSS 发现公众号文章，将内容标准化保存到自己的 PostgreSQL，再由 API 内部独立的报告模块生成日报、周报、月报并定时投递。

## 已实现能力

- 独立 Web 控制台（Next.js 16）；
- 公众号搜索、添加、启停、删除订阅、手动同步、近一周/近一个月历史同步和按研究主题分组；按 URL 导入创建的手动来源可原地关联为 WeRSS 订阅；
- WeRSS Provider Adapter，业务与报告模块不依赖 WeRSS 字段；
- 标准 RSS/Atom 订阅 Adapter：Feed 仅负责发现微信公众号原文链接，正文始终复用现有微信文章解析器；每个来源可配置独立 Feed URL，支持替换 WeChatRSS 或其他 RSS 服务；
- 公众号文章 URL 手动导入，独立 HTTP/DOM 解析并按需使用 Playwright 回退，不依赖 WeRSS；
- 单公众号文章时间线；手动导入和自动同步后由已配置的大模型生成时间线摘要；
- 标准化 Article Store、URL/内容哈希去重、正文更新版本和可持续删除文章；
- 独立采集游标、错峰轮询、错误分类与退避；
- `document.created` / `document.updated` Outbox；
- OpenAI-compatible LLM 网页配置、连通测试和加密存储；
- 独立多轮对话式分析 Agent，可按分组、公众号、关键词和任意时间段检索文章，并按定制要求生成日报、周报和专题报告；
- Agent 可在后续对话中读取原报告并调用编辑工具微调，版本自动留存；报告以 Markdown 预览并支持 `.md` 下载；
- 最近一条用户消息支持重试或原地修改后重新执行；重试始终基于当前保存的用户消息，操作会清理该轮旧回复与工具轨迹，但不会删除已经归档的报告或报告版本；
- Agent 回答采用流式输出，实时展示分析阶段、模型显式返回的思考内容、工具名称、安全参数摘要与执行结果；生成完成后过程自动折叠并随消息持久化，相关助手工具消息和显式思考会继续作为后续对话上下文；
- API 内部 `ReportsModule` 通过稳定的 `DocumentsService` 读取文章，支持日报/周报/月报手动生成、定时计划和报告归档；
- SMTP 邮件和通用 JSON Webhook 投递；
- WeRSS、PostgreSQL、API、Web 一键 Docker Compose 部署。

## 一键启动

要求：Docker Desktop / Docker Engine + Compose v2。

```bash
cp .env.example .env
```

启动前务必修改 `.env` 中的：

```text
WERSS_PASSWORD
SETTINGS_ENCRYPTION_KEY
POSTGRES_PASSWORD
```

建议生成加密密钥：

```bash
openssl rand -hex 32
```

然后启动：

```bash
docker compose up -d --build
```

访问地址：

- 市场分析控制台：<http://localhost:3000>
- WeRSS 管理端（仅绑定本机）：<http://localhost:8001>
- API 健康检查：<http://localhost:3001/health>

首次使用顺序：

1. 访问 WeRSS 管理端，用 `.env` 中的管理员账号登录并完成微信扫码授权；
2. 在 WeRSS 的 Access Key 管理中创建专用 AK/SK；
3. 打开市场分析控制台 →「系统配置」，填写 WeRSS AK/SK 并执行健康检查；
4. 配置一个 OpenAI-compatible LLM 并执行测试；
5. 在「公众号管理」创建分组、搜索并添加公众号；首次采集由 WeRSS 后台执行，页面会显示“采集中”并自动刷新状态；
6. 在「公众号时间线」选择来源查看最近文章与大模型摘要；
7. 在「智能报告助手」中通过多轮对话生成、微调并下载报告；也可在「报告中心」使用固定模板生成报告或创建邮件/Webhook 定时计划。

> WeRSS 镜像固定到经过验证的 GHCR 多架构摘要（上游未发布与 GitHub Release 同名的容器标签）。其自身全局定时任务默认关闭，由本系统按 Source 独立调度。`THREADS=1`、`MAX_PAGE=1` 仅用于平滑 MVP 负载，不代表能够规避平台限制。遇到授权失效或限频时系统会停止/退避并显示告警。

## 本地开发

要求 Node.js 22+ 与 PostgreSQL 16。

```bash
npm install
npx playwright install chromium
docker compose stop api web
docker compose up -d postgres werss
npm run dev
```

上述 Compose 命令只运行 PostgreSQL 与 WeRSS；Web 与 API 均由本机 Node.js dev 模式启动。默认端口为 Web `3000`、API `3001`，PostgreSQL 与 WeRSS 仅绑定本机 `5432`、`8001`。统一启动脚本会加载根目录 `.env`。

文章资料库中的“手动导入公众号文章”直接请求文章 URL，并解析标题、公众号、发布时间、正文和懒加载图片。只有普通 HTTP 返回的页面结构不完整时才启动 Playwright；微信验证页、访问限制或删除页会明确报错，不会尝试绕过限制。本地首次开发需执行一次 `npx playwright install chromium`。

文章正文只持久化 `content_html` 和 `content_markdown`：前者保留清理后的原文结构、内联样式与图片并在沙箱阅读器中展示，后者移除所有图片内容，供搜索、报告和纯文本阅读使用。

文章新增或内容版本变化后，API 会使用「系统配置」中的 OpenAI-compatible LLM 生成 2 至 3 句时间线摘要，并记录模型、内容版本与生成状态。LLM 未配置或调用失败不会回滚文章入库；摘要会标记为失败，并在该文章下次手动导入或来源同步时重试。

`WERSS_BASE_URL` 是运行时覆盖项：本地 dev 使用 `http://localhost:8001`，Compose 内的 API 使用 `http://werss:8001`，因此两种模式可以安全共用同一份 PostgreSQL 数据。

同步保护参数默认无需修改：`INITIAL_SOURCE_SYNC_DELAY_SEC=240` 为 WeRSS 首次采集预留时间，`WERSS_INITIAL_IMPORT_WAIT_MS=60000` 控制首次导入额外等待，`WERSS_SYNC_WAIT_MS=240000` 和 `WERSS_SYNC_POLL_MS=5000` 控制手动刷新后的缓存轮询。历史同步会为近一周采集 2 个发布页、为近一个月采集 7 个发布页，再按实际发布时间过滤；`WERSS_HISTORY_SYNC_WAIT_MS=1800000` 是最长等待时间，`WERSS_HISTORY_SETTLE_MS=30000` 是缓存稳定判定时间。系统同一时间只允许一个微信刷新任务；空缓存等待超时后会进入 2 小时限流冷却，避免连续点击加重微信风控。

完整的首次采集、手动同步、定时调度、并发控制和退避规则见 [公众号同步与流控机制](docs/SYNC_MECHANISM.md)。

常用校验：

```bash
npm run typecheck
npm test
npm run build
docker compose config
```

## 关键架构边界

```text
WeRSS -> Provider Adapter -> Normalize/Dedup -> PostgreSQL Article Store
                                  |                         |
                         DocumentsModule             ReportsModule
                                  \_________ API __________/
                                             |
                                          Delivery
```

- `sources` 表示逻辑信息源，`source_provider_bindings` 保存 Provider 映射；
- `documents` 不包含 WeRSS ID，Provider 原始字段只进入短期排错用的 Receipt；
- 采集游标仅在文章事务成功提交后推进；
- 报告模块只通过 `DocumentsService` 读取 Canonical Document，不调用 WeRSS；
- 报告模块保留独立模块边界和并发限制，后续可无损提取成独立 Worker；
- 后续接入其它 Provider 时，只需新增 Adapter 与 Binding，不改变报告模块。

MVP 按设计文档的规模假设不引入 Redis/Kafka，PostgreSQL 同时承担 Article Store、轻量调度状态与 Outbox。

## REST API 摘要

| API | 用途 |
| --- | --- |
| `GET/POST /v1/groups` | 公众号分组 |
| `GET/POST/PATCH /v1/sources` | 来源管理 |
| `POST /v1/sources/rss` | 添加 RSS/Atom 订阅，请求体包含 `feedUrl`，可选 `name`、`groupId`、`pollIntervalSec` |
| `PATCH /v1/sources/:id/bindings/rss` | 为已有 RSS 来源切换 Feed URL；保留已入库文章并立即安排下一次轮询 |
| `POST /v1/sources/:id/sync` | 手动同步 |
| `POST /v1/sources/:id/history-sync` | 同步历史数据，请求体为 `{"range":"week"}` 或 `{"range":"month"}` |
| `POST /v1/sources/:id/bindings/werss` | 将手动来源原地关联为 WeRSS 订阅并保留已有文章 |
| `GET /v1/sources/:id/timeline` | 按发布时间倒序获取单个公众号的文章时间线与大模型摘要 |
| `GET /v1/documents` | 稳定文章列表 API |
| `GET /v1/documents/:id` | 文章完整正文 |
| `POST /v1/documents/import` | 按公众号文章 URL 抓取并幂等导入，请求体为 `{"url":"https://mp.weixin.qq.com/s/xxxx"}` |
| `POST /v1/documents/import/batch` | 批量抓取并幂等导入公众号文章，单批最多 50 条，请求体为 `{"urls":["https://mp.weixin.qq.com/s/xxxx"]}`；逐条返回成功或失败结果 |
| `GET /v1/events` | Document Outbox 事件 |
| `GET/PUT /v1/settings/*` | Provider、LLM、投递配置 |
| `GET/POST /v1/agent/conversations` | 查询或创建 Agent 多轮会话 |
| `GET/DELETE /v1/agent/conversations/:id` | 读取或删除 Agent 会话 |
| `POST /v1/agent/conversations/:id/messages` | 发送消息并执行文章检索、报告生成或报告编辑工具 |
| `POST /v1/agent/conversations/:id/messages/stream` | 以 NDJSON 流返回分析进度、工具调用和回答增量 |
| `POST /v1/agent/conversations/:id/messages/:messageId/retry` | 重试指定轮次并重新执行 Agent 工具链 |
| `PATCH /v1/agent/conversations/:id/messages/:messageId` | 修改用户消息并从该轮重新执行 |
| `POST /v1/reports/generate` | 手动生成日报/周报/月报 |
| `PATCH /v1/reports/:id` | 保存报告的新 Markdown 版本 |
| `DELETE /v1/reports/:id` | 删除报告及其版本、投递记录 |
| `GET /v1/reports/:id/versions` | 查询报告编辑版本 |
| `GET/POST /v1/report-schedules` | 定时报告计划 |

## 安全与合规

- WeRSS 和 API 在 Compose 中仅绑定 `127.0.0.1`，只有控制台端口默认对局域网开放；
- LLM Key、AK/SK、SMTP 密码和 Webhook Token 使用 AES-256-GCM 加密存储，浏览器只会收到“是否已配置”；
- `SETTINGS_ENCRYPTION_KEY` 丢失后无法解密已保存密钥，请妥善备份且不要提交到 Git；
- 本项目面向个人私有研究用途。公众号内容的采集、保存与使用应遵守平台规则、版权要求及当地法律，不应作为公开全文转载服务。

## 项目结构

```text
apps/api/   NestJS API、Provider、采集调度、报告生成与投递
apps/web/   Next.js 独立控制台
deploy/     WeRSS 本地持久化目录
```

原始需求与架构依据保留在 [Project-Skeleton.md](./Project-Skeleton.md) 和 [WeRSS_MVP_DataLayer_Agent_Architecture_Design.md](./WeRSS_MVP_DataLayer_Agent_Architecture_Design.md)。
