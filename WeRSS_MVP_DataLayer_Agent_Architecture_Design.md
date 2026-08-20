# 微信公众号市场情报系统 MVP 设计文档
## —— WeRSS app/web 数据获取层 + 可插拔 Provider + Agent 层解耦架构

> 文档版本：v0.1  
> 日期：2026-08-20  
> 阶段：MVP / Architecture Design  
> 初始数据源：WeRSS `app` + `web`  
> 后续候选数据源：Mp2RSS、标准 RSS、其它公众号聚合服务、官方 API/自有授权数据源  
> 核心目标：**数据获取层可替换，Agent 层零感知或近零改动**

---

## 1. 背景

系统需要持续监控一组指定微信公众号的新文章，并将文章作为市场情报输入提供给 Agent，用于：

- 公司动态跟踪；
- 行业供需变化分析；
- 资本开支、扩产、订单、价格等事件提取；
- 政策、产业链、竞争格局分析；
- 日报、周报和专题分析；
- 后续与公告、财报、新闻、行情等多数据源交叉验证。

MVP 首先使用自托管 WeRSS 的 `app` 模式发现公众号文章，并使用 `web` 模式获取/修正正文。

但是微信公众号数据入口具有较强的不确定性：

- 微信后台接口可能变化；
- 登录 Session 可能失效；
- WeRSS 本身可能升级或调整 API；
- 可能出现访问频率限制、环境异常；
- 后续可能发现 Mp2RSS 或其它 Provider 更稳定；
- Mp2RSS 与 WeRSS 的历史回溯能力不同；
- 未来可能出现更合规、更稳定的官方或授权数据源。

因此，从第一版开始就必须避免：

```text
Agent
  ↓
直接调用 WeRSS API
  ↓
把 WeRSS JSON 当成 Agent 数据结构
```

而采用：

```text
WeRSS / Mp2RSS / RSS / Future Provider
                  ↓
             Provider Adapter
                  ↓
          Canonical Data Model
                  ↓
             Article Store
                  ↓
             Stable Data API
                  ↓
               Agent
```

---

# 2. 设计目标

## 2.1 MVP 目标

第一阶段至少完成：

1. 部署 WeRSS；
2. 完成微信公众号后台扫码授权；
3. 添加指定公众号；
4. 支持有限历史文章回填；
5. 定时发现最新文章；
6. 获取文章标题、发布时间、来源、URL 和正文；
7. 将数据标准化到自有 PostgreSQL；
8. 去重；
9. 通过稳定 REST API 提供给 Agent；
10. Agent 可获知“有新文章”；
11. WeRSS 登录失效时报警；
12. Data Layer 与 Agent Layer 完全隔离；
13. 为未来增加 Mp2RSSProvider 预留标准接口。

---

## 2.2 非目标

MVP 暂不追求：

- 秒级实时性；
- 高频轮询；
- 数千公众号大规模采集；
- IP 池、账号池或绕过平台风控；
- Kafka/Flink 等复杂流平台；
- Kubernetes；
- Elasticsearch 集群；
- 多 Agent 编排平台；
- 复杂知识图谱；
- 自动交易；
- Agent 直接操作微信或 WeRSS。

---

# 3. 总体架构

系统逻辑上只有两层：

```mermaid
flowchart TB

    subgraph DATA["Layer 1 — Data Layer"]
        W["WeRSS"]
        M["Mp2RSS\nFuture"]
        R["RSS\nFuture"]
        O["Other Provider\nFuture"]

        PR["Provider Router"]
        PA["Provider Adapter"]
        NR["Normalizer"]
        DD["Deduplicator"]
        AS["Article Store\nPostgreSQL"]
        OB["Outbox / Event"]
        API["Stable Data API"]

        W --> PA
        M --> PA
        R --> PA
        O --> PA
        PR --> PA
        PA --> NR
        NR --> DD
        DD --> AS
        AS --> OB
        AS --> API
    end

    subgraph AGENT["Layer 2 — Agent Layer"]
        IC["Intelligence Agent"]
        EV["Market Event Extraction"]
        SG["Signal Analysis"]
        MA["Market Analyst"]
        RP["Report / Alert / Brief"]

        IC --> EV
        EV --> SG
        SG --> MA
        MA --> RP
    end

    API --> IC
    OB --> IC
```

两层之间的稳定边界是：

```text
Source
Document / Article
Attachment（后续）
DocumentEvent
```

而不是：

```text
WeRSSFeed
WeRSSArticle
Mp2RSSItem
WechatFakeId
Cookie
Token
```

---

# 4. 最重要的架构原则

## 4.1 Agent 永远不能依赖 Provider

以下字段不得出现在 Agent 核心逻辑中：

```text
werss_mp_id
werss_article_id
mp2rss_feed_id
faker_id
appmsgpublish
wechat_cookie
wechat_token
```

Agent 只能看到：

```text
source_id
document_id
title
published_at
canonical_url
content_html
content_markdown
source_type
source_name
```

---

## 4.2 WeRSS 是 Provider，不是系统数据库

禁止：

```text
Agent → 直接连接 WeRSS SQLite/MySQL
```

也禁止：

```text
自己的 Data API → 直接 SELECT WeRSS 表
```

MVP 必须通过：

```text
WeRSS API
   ↓
WeRSSProvider Adapter
   ↓
自己的 PostgreSQL
```

这样 WeRSS 将来整个删除，都不会破坏已有数据。

---

## 4.3 自有 Article Store 是系统事实来源

系统中真正的 Source of Truth：

```text
PostgreSQL / Article Store
```

而不是：

```text
WeRSS
Mp2RSS
RSS Feed
```

Provider 只是“发现/获取数据的方法”。

---

# 5. Data Layer 内部架构

虽然对外只有 Data Layer 和 Agent Layer 两层，但 Data Layer 内部建议拆为以下模块：

```mermaid
flowchart LR
    SR["Source Registry"]
    PB["Provider Binding"]
    SC["Scheduler"]
    RT["Provider Router"]
    AD["Adapter"]
    IG["Ingestion"]
    NM["Normalizer"]
    DP["Dedup"]
    ST["Article Store"]
    EV["Outbox"]
    API["Data API"]

    SR --> PB
    PB --> SC
    SC --> RT
    RT --> AD
    AD --> IG
    IG --> NM
    NM --> DP
    DP --> ST
    ST --> EV
    ST --> API
```

---

# 6. Provider Adapter 设计

## 6.1 统一 Provider 接口

Provider 应抽象为：

```python
class ContentProvider:

    def health_check(self) -> ProviderHealth:
        ...

    def resolve_source(self, query_or_url: str) -> ProviderSource:
        ...

    def list_latest(
        self,
        binding: ProviderBinding,
        cursor: ProviderCursor | None,
        limit: int
    ) -> list[ProviderItem]:
        ...

    def get_document(
        self,
        binding: ProviderBinding,
        provider_item_id: str
    ) -> ProviderDocument:
        ...

    def backfill(
        self,
        binding: ProviderBinding,
        request: BackfillRequest
    ) -> BackfillBatch:
        ...

    def capabilities(self) -> ProviderCapabilities:
        ...
```

注意：

**不是要求所有 Provider 都实现所有能力。**

---

## 6.2 ProviderCapabilities

例如：

```json
{
  "provider": "werss",
  "supports_incremental": true,
  "supports_backfill": true,
  "supports_full_content": true,
  "supports_source_search": true,
  "supports_push": false
}
```

Mp2RSS：

```json
{
  "provider": "mp2rss",
  "supports_incremental": true,
  "supports_backfill": false,
  "supports_full_content": true,
  "supports_source_search": false,
  "supports_push": false
}
```

这样业务逻辑不需要通过：

```python
if provider == "mp2rss":
```

判断能力。

应该通过：

```python
if provider.capabilities().supports_backfill:
```

判断。

---

# 7. Source 与 ProviderBinding 必须分离

这是实现快速切换的关键。

## 7.1 Source

Source 表示“逻辑信息源”。

例如：

```json
{
  "id": "src_01JXXX",
  "platform": "wechat_mp",
  "name": "某半导体研究公众号",
  "canonical_key": "wechat_mp:xxxx",
  "enabled": true
}
```

---

## 7.2 ProviderBinding

Source 与具体 Provider 的映射独立保存。

例如：

```text
Source
某半导体研究公众号
    │
    ├── WeRSS Binding
    │       provider_source_id = xxx
    │       priority = 10
    │
    └── Mp2RSS Binding
            provider_source_id = yyy
            priority = 20
```

数据库：

```text
source_provider_binding
──────────────────────────────────────────────
source_id
provider
provider_source_id
priority
enabled
status
provider_config
last_success_at
last_error_at
```

切换 Provider 只需要：

```text
WeRSS priority = 20
Mp2RSS priority = 10
```

不需要修改 Source，更不需要修改 Agent。

---

# 8. Canonical Document Model

这是整个系统最重要的数据结构。

## 8.1 Document

推荐定义：

```json
{
  "id": "doc_01JXXX",
  "source_id": "src_01JXXX",

  "document_type": "article",
  "platform": "wechat_mp",

  "title": "某公司宣布新建先进封装产线",
  "author": "某产业研究公众号",

  "canonical_url": "https://mp.weixin.qq.com/s/xxxx",

  "published_at": "2026-08-20T08:30:00+08:00",
  "first_seen_at": "2026-08-20T09:02:16+08:00",
  "ingested_at": "2026-08-20T09:02:22+08:00",

  "content_html": "...",
  "content_markdown": "...",

  "content_hash": "sha256:...",
  "content_version": 1,

  "language": "zh-CN",

  "status": "ready",

  "metadata": {
    "original_author": null
  }
}
```

---

## 8.2 Provider 字段不得污染 Document

以下内容应保存到独立表：

```text
provider_receipt
```

而不是 Document：

```text
WeRSS ID
Mp2RSS ID
Provider raw payload
Provider fetch timestamp
Provider error
```

---

# 9. ProviderReceipt

用于记录“这篇 Document 是怎么得到的”。

```text
provider_receipt
────────────────────────────────────
id
document_id
source_binding_id
provider
provider_item_id
provider_source_id
fetched_at
raw_payload_hash
raw_payload_json
```

例如同一篇文章可能：

```text
doc_123
  ├── WeRSS receipt
  │      09:12 获取
  │
  └── Mp2RSS receipt
         11:41 获取
```

Agent 仍然只看到：

```text
doc_123
```

---

# 10. MVP 的 WeRSS 集成模式

## 10.1 推荐配置角色

MVP 建议：

```text
WeRSS：
    负责微信后台登录
    负责公众号发现
    负责文章列表查询
    负责正文抓取

Data Service：
    负责调度
    负责数据同步
    负责去重
    负责自己的历史状态
    负责 Provider 健康检查
    负责 Agent API
```

即：

```text
WeRSS ≠ Scheduler of Record
WeRSS ≠ Database of Record
WeRSS ≠ Agent API
```

---

# 11. 为什么 MVP 建议关闭 WeRSS 自己的大范围定时调度

MVP 推荐 Data Layer 自己掌握“什么时候更新哪个公众号”。

原因：

1. 避免 Data Layer 与 WeRSS 两套 Scheduler 重复抓取；
2. 可以对每个 Source 分散调度；
3. 可以明确记录每次任务成功/失败；
4. 可以方便实现 Provider failover；
5. 可以独立计算数据延迟；
6. 后续切换 Mp2RSS 时 Scheduler 不需要重写；
7. 已有 WeRSS issue 报告大量订阅时可能出现队列饥饿；
8. 已有 issue 报告采集失败情况下内部同步游标可能提前推进。

因此推荐：

```yaml
ENABLE_JOB: false
```

然后由 Data Layer：

```text
Scheduler
  ↓
WeRSSProvider.refresh(source)
```

控制更新。

---

# 12. WeRSS MVP 配置建议

以当前上游配置为基础，MVP 建议：

```yaml
GATHER:
  MODEL: app
  CONTENT: true
  CONTENT_MODE: web

ENABLE_JOB: false

THREADS: 1

MAX_PAGE: 1

EXPORT_MARKDOWN: false
EXPORT_PDF: false

DEBUG: false
```

说明：

### `GATHER.MODEL=app`

MVP 使用公众号后台登录会话进行公众号文章发现。

### `GATHER.CONTENT_MODE=web`

正文处理采用 web 模式。

### `ENABLE_JOB=false`

由我们的 Scheduler 控制抓取。

### `THREADS=1`

MVP 不追求吞吐，优先减少并发和行为突发。

### `MAX_PAGE=1`

尤其在批量新增 Source 阶段，避免一次添加后立即产生较多历史页请求。

**注意：没有任何参数可以被认为是“保证不会触发平台风控”的安全值。**

---

# 13. WeRSS API Adapter

当前 WeRSS 使用 FastAPI，并提供：

```text
/api/docs
/api/redoc
/api/openapi.json
```

以及 AK/SK API 认证。

建议 Adapter 配置：

```yaml
providers:
  werss:
    type: werss
    base_url: http://werss:8001
    api_base_path: /api/v1/wx
    access_key_env: WERSS_ACCESS_KEY
    secret_key_env: WERSS_SECRET_KEY
```

认证头：

```text
Authorization: AK-SK <access_key>:<secret_key>
```

**api_base_path 必须配置化，不能硬编码。**

---

# 14. WeRSS Adapter 使用的核心操作

当前上游可用能力可抽象为：

```text
搜索公众号
GET .../mps/search/{keyword}

公众号列表
GET .../mps

手动刷新公众号
GET .../mps/update/{mp_id}

文章列表
GET .../articles

文章详情
GET .../articles/{article_id}
```

Adapter 对外必须隐藏这些 URL。

例如：

```python
class WeRSSProvider(ContentProvider):

    def list_latest(...):
        # internally:
        # GET /articles?mp_id=...
        pass
```

将来 WeRSS 改路径，只修改：

```text
providers/werss.py
```

---

# 15. 新增公众号流程

不要让 Agent 管理公众号。

新增 Source 应由 Data Layer Admin API 或后台完成。

流程：

```mermaid
sequenceDiagram
    participant U as Admin
    participant D as Data Layer
    participant W as WeRSS
    participant DB as PostgreSQL

    U->>D: 添加公众号名称/文章URL
    D->>W: resolve/search
    W-->>D: WeRSS mp_id + source info
    D->>DB: 创建 Source
    D->>DB: 创建 WeRSS ProviderBinding
    D->>DB: 创建 BackfillJob
    D-->>U: source_id
```

---

# 16. 初次历史回填策略

MVP 需要历史上下文，因此 WeRSS 的历史回填价值较高。

但是不建议：

```text
一次添加 100 个公众号
每个 MAX_PAGE=50
```

推荐：

```text
新增 Source
  ↓
只拉最新 1 页
  ↓
Source 可立即进入增量监控
  ↓
后台低优先级 BackfillJob
  ↓
逐页补历史
```

---

## 16.1 BackfillJob

```text
backfill_job
────────────────────────────────────
id
source_id
binding_id
target_from_date
current_page
max_pages
status
documents_found
started_at
last_success_at
last_error
```

状态：

```text
PENDING
RUNNING
PAUSED
COMPLETED
FAILED
CANCELLED
```

---

## 16.2 Backfill 算法

伪代码：

```python
while job.running:

    batch = provider.backfill(
        source,
        page=current_page,
        page_size=provider_page_size
    )

    ingest(batch)

    if batch.earliest_published_at <= target_from_date:
        complete()

    elif batch.is_end:
        complete()

    else:
        current_page += 1
        schedule_next_batch()
```

Backfill 与实时 Poll 必须是两个独立任务。

---

# 17. 实时增量采集策略

## 17.1 MVP 建议

对于市场分析而非超低延迟交易：

```text
每个公众号 30～120 分钟检查一次
```

具体频率可以按 Source 等级配置：

```text
Tier A：30 min
Tier B：60 min
Tier C：120 min
```

不要所有 Source 在整点同时触发。

推荐 phase staggering：

```text
10:03 Source A
10:07 Source B
10:11 Source C
...
```

目的是平滑系统负载，而不是规避平台限制。

---

# 18. Incremental Poll 流程

```mermaid
sequenceDiagram
    participant S as Scheduler
    participant P as Provider Router
    participant W as WeRSS Adapter
    participant D as Deduplicator
    participant DB as Article Store
    participant O as Outbox

    S->>P: poll(source_id)
    P->>W: refresh latest
    W-->>P: ProviderItems

    loop each ProviderItem
        P->>D: normalize + dedup
        alt new document
            D->>DB: INSERT Document
            DB->>O: document.created
        else changed document
            D->>DB: UPDATE Document/version
            DB->>O: document.updated
        else duplicate
            D->>DB: receipt only
        end
    end
```

---

# 19. 不完全依赖 WeRSS 内部 Cursor

MVP 自己维护：

```text
ingestion_cursor
```

例如：

```text
source_binding_id
last_successful_poll_at
last_seen_published_at
last_seen_provider_item_id
last_document_id
last_error_at
consecutive_failures
```

重点：

> Data Layer 的 cursor 只在本轮数据已经成功写入自己的 Article Store 后推进。

Provider 返回失败时：

```text
不要推进自己的 cursor
```

---

# 20. Overlap Window

为了处理：

- Provider 数据延迟；
- 时间戳异常；
- 更新时任务中断；
- 网络超时；
- 同一文章稍后补正文；

每次 Poll 不应该只查询：

```text
published_at > last_seen
```

而建议逻辑上使用：

```text
last_seen - overlap_window
```

例如：

```text
上次已同步到 10:00
下一轮重新覆盖 09:00～现在
```

由去重保证不会重复入库。

这也是为什么“强去重”是低耦合数据层的基础能力。

---

# 21. 去重策略

采用多级判定：

```text
Level 1：canonical_url
        ↓
Level 2：platform canonical article key
        ↓
Level 3：source_id + normalized_title + published_at
        ↓
Level 4：content_hash
```

---

## 21.1 canonical_url 规范化

应该去除无业务意义的参数，并统一 URL。

例如：

```text
https://mp.weixin.qq.com/s/XXXX
```

应映射到唯一 canonical URL。

---

## 21.2 content_hash

生成：

```text
SHA256(
    normalized_title
    + "\n"
    + normalized_content_html
    + "\n"
    + normalized_content_markdown
)
```

用途：

- 发现正文补全；
- 发现 Provider 返回内容更新；
- 防止不同 Provider 重复入库。

---

# 22. Document Version

文章正文首次可能不完整。

例如：

```text
v1：只有标题 + URL
v2：完整正文到达
v3：正文清洗规则修正
```

因此：

```text
content_version = 1,2,3...
```

当 hash 发生变化：

```text
document.updated
```

Agent 可以决定是否重新分析。

---

# 23. 数据库设计

MVP 推荐 PostgreSQL。

原因：

- 关系结构清晰；
- JSONB 可以保存 Provider metadata；
- 唯一索引方便去重；
- 后续可加 pgvector；
- 能承担轻量任务队列；
- 暂时无需 Redis/Kafka。

---

## 23.1 sources

```sql
CREATE TABLE sources (
    id                  VARCHAR(32) PRIMARY KEY,
    platform            VARCHAR(32) NOT NULL,
    name                TEXT NOT NULL,
    canonical_key       TEXT,
    enabled             BOOLEAN NOT NULL DEFAULT TRUE,
    priority            INTEGER NOT NULL DEFAULT 100,
    poll_interval_sec   INTEGER NOT NULL DEFAULT 3600,
    created_at          TIMESTAMPTZ NOT NULL,
    updated_at          TIMESTAMPTZ NOT NULL
);
```

---

## 23.2 source_provider_bindings

```sql
CREATE TABLE source_provider_bindings (
    id                  VARCHAR(32) PRIMARY KEY,
    source_id           VARCHAR(32) NOT NULL REFERENCES sources(id),

    provider            VARCHAR(32) NOT NULL,
    provider_source_id  TEXT NOT NULL,

    priority            INTEGER NOT NULL DEFAULT 100,
    enabled             BOOLEAN NOT NULL DEFAULT TRUE,

    status              VARCHAR(32) NOT NULL DEFAULT 'active',
    provider_config     JSONB NOT NULL DEFAULT '{}',

    last_success_at     TIMESTAMPTZ,
    last_error_at       TIMESTAMPTZ,
    last_error          TEXT,

    created_at          TIMESTAMPTZ NOT NULL,
    updated_at          TIMESTAMPTZ NOT NULL,

    UNIQUE(provider, provider_source_id)
);
```

---

## 23.3 documents

```sql
CREATE TABLE documents (
    id                  VARCHAR(32) PRIMARY KEY,
    source_id           VARCHAR(32) NOT NULL REFERENCES sources(id),

    document_type       VARCHAR(32) NOT NULL,
    platform            VARCHAR(32) NOT NULL,

    title               TEXT NOT NULL,
    author              TEXT,
    canonical_url       TEXT NOT NULL,

    published_at        TIMESTAMPTZ,
    first_seen_at       TIMESTAMPTZ NOT NULL,
    ingested_at         TIMESTAMPTZ NOT NULL,

    content_html        TEXT,
    content_markdown    TEXT,

    content_hash        VARCHAR(80),
    content_version     INTEGER NOT NULL DEFAULT 1,

    language            VARCHAR(16),
    status              VARCHAR(32) NOT NULL DEFAULT 'ready',

    metadata            JSONB NOT NULL DEFAULT '{}',

    created_at          TIMESTAMPTZ NOT NULL,
    updated_at          TIMESTAMPTZ NOT NULL
);

CREATE UNIQUE INDEX ux_documents_canonical_url
ON documents(canonical_url);
```

---

## 23.4 provider_receipts

```sql
CREATE TABLE provider_receipts (
    id                    VARCHAR(32) PRIMARY KEY,
    document_id           VARCHAR(32) REFERENCES documents(id),
    binding_id            VARCHAR(32) NOT NULL REFERENCES source_provider_bindings(id),

    provider              VARCHAR(32) NOT NULL,
    provider_item_id      TEXT,

    fetched_at            TIMESTAMPTZ NOT NULL,

    raw_payload_hash      VARCHAR(80),
    raw_payload_json      JSONB,

    UNIQUE(binding_id, provider_item_id)
);
```

---

## 23.5 ingestion_cursors

```sql
CREATE TABLE ingestion_cursors (
    binding_id              VARCHAR(32) PRIMARY KEY
                            REFERENCES source_provider_bindings(id),

    cursor_type             VARCHAR(32),
    cursor_value            JSONB,

    last_seen_published_at  TIMESTAMPTZ,
    last_successful_poll_at TIMESTAMPTZ,
    last_error_at           TIMESTAMPTZ,

    consecutive_failures    INTEGER NOT NULL DEFAULT 0,

    updated_at              TIMESTAMPTZ NOT NULL
);
```

---

## 23.6 outbox_events

```sql
CREATE TABLE outbox_events (
    id              VARCHAR(32) PRIMARY KEY,
    event_type      VARCHAR(64) NOT NULL,
    aggregate_id    VARCHAR(32) NOT NULL,
    payload         JSONB NOT NULL,

    created_at      TIMESTAMPTZ NOT NULL,
    delivered_at   TIMESTAMPTZ,
    attempts        INTEGER NOT NULL DEFAULT 0
);
```

---

# 24. 为什么使用 Outbox

不要：

```text
INSERT document
   ↓
立即 HTTP 调 Agent
```

因为：

```text
Document 已入库
Agent HTTP 调用失败
```

会导致事件丢失。

推荐：

```text
同一 DB Transaction：

INSERT documents
INSERT outbox_events
COMMIT
```

然后：

```text
Outbox Worker
   ↓
通知 Agent
```

MVP 不需要 Kafka。

---

# 25. Data Layer 对 Agent 提供的稳定 API

Agent 不允许调用 WeRSS。

Agent 只能调用：

```text
GET /v1/sources
GET /v1/documents
GET /v1/documents/{document_id}
GET /v1/events
```

---

## 25.1 GET /v1/documents

示例：

```http
GET /v1/documents?
    published_after=2026-08-20T00:00:00+08:00
    &source_id=src_xxx
    &limit=100
```

返回：

```json
{
  "items": [
    {
      "id": "doc_001",
      "source_id": "src_001",
      "document_type": "article",
      "platform": "wechat_mp",
      "title": "...",
      "author": "...",
      "canonical_url": "https://mp.weixin.qq.com/s/xxx",
      "published_at": "2026-08-20T08:00:00+08:00",
      "content_version": 1,
      "status": "ready"
    }
  ],
  "next_cursor": "..."
}
```

---

## 25.2 GET /v1/documents/{id}

返回完整正文：

```json
{
  "id": "doc_001",
  "source_id": "src_001",
  "title": "...",
  "published_at": "...",
  "canonical_url": "...",
  "content_html": "...",
  "content_markdown": "...",
  "content_hash": "...",
  "content_version": 1
}
```

---

# 26. Data Event Contract

第一版只需要两个事件：

```text
document.created
document.updated
```

Payload：

```json
{
  "event_id": "evt_001",
  "event_type": "document.created",

  "document_id": "doc_001",
  "source_id": "src_001",

  "content_version": 1,

  "occurred_at": "2026-08-20T09:15:00+08:00"
}
```

不要把整篇正文塞进 Event。

Agent 收到后：

```text
document.created
      ↓
GET /v1/documents/doc_001
      ↓
开始分析
```

---

# 27. Agent Layer 数据边界

Agent Layer 自己维护：

```text
MarketEvent
Signal
Thesis
Analysis
Report
```

这些对象不要回写到 Data Layer 的 documents 表中。

推荐：

```text
Data Layer DB
    documents
    sources

Agent DB
    market_events
    signals
    theses
    reports
    agent_runs
```

逻辑：

```mermaid
flowchart LR
    D["Document"] --> I["Intelligence Agent"]
    I --> E["MarketEvent"]
    E --> S["Signal"]
    S --> T["Thesis"]
    T --> R["Report"]
```

---

# 28. Agent 幂等

Agent 应使用：

```text
(document_id, content_version, pipeline_version)
```

作为分析幂等键。

例如：

```text
doc_001 / v1 / pipeline_3
```

已经处理过则跳过。

当正文更新：

```text
doc_001 / v2
```

允许重新运行。

---

# 29. Provider Router

Provider Router 决定当前使用哪一个数据源。

例如：

```yaml
routing:
  default_strategy: priority

sources:
  src_001:
    bindings:
      - provider: werss
        priority: 10
        enabled: true

      - provider: mp2rss
        priority: 20
        enabled: false
```

MVP：

```text
WeRSS = enabled
Mp2RSS = 尚未实现
```

---

# 30. 后续 Failover 模式

第二阶段增加：

```text
Primary / Secondary
```

例如：

```text
WeRSS
 priority 10
 status active

Mp2RSS
 priority 20
 status active
```

Router：

```text
尝试 Primary
    ↓
成功 → 使用
    ↓
失败
    ↓
根据失败类型判断是否降级
    ↓
Secondary
```

---

# 31. Circuit Breaker

不要发生：

```text
WeRSS Session 已失效
 ↓
每分钟重试 100 次
```

定义 ProviderBinding 状态：

```text
ACTIVE
DEGRADED
AUTH_REQUIRED
RATE_LIMITED
DISABLED
```

当检测：

```text
Session invalid
登录态失效
需要重新扫码
```

进入：

```text
AUTH_REQUIRED
```

系统：

1. 暂停该 Provider；
2. 发管理员告警；
3. 不进行高频重复登录；
4. 等待人工重新授权；
5. 有 Secondary 时切 Secondary。

---

# 32. 风控相关设计原则

MVP 明确禁止：

- IP 代理池自动轮换；
- 多公众号账号轮转绕过限制；
- Cookie 池；
- 绕验证码；
- 遇到明确限制后强行继续请求；
- 高频并发批量回填。

遇到：

```text
frequency control
环境异常
登录异常
验证码
```

处理：

```text
Provider degraded
   ↓
停止/退避
   ↓
告警
```

而不是“换身份继续”。

---

# 33. Retry Policy

错误分三类。

## 33.1 Transient

例如：

```text
HTTP timeout
502
连接断开
```

可以指数退避。

---

## 33.2 Authentication

例如：

```text
Invalid Session
Auth Required
```

不要无限 Retry：

```text
→ AUTH_REQUIRED
→ Alert
```

---

## 33.3 Rate / Risk Control

例如 Provider 明确返回频率限制：

```text
→ RATE_LIMITED
→ 延长退避
→ 不切 IP/账号绕过
```

---

# 34. Scheduler

MVP Scheduler 不需要 Celery。

可以：

```text
FastAPI process
+
APScheduler
```

或者独立：

```text
scheduler-worker
```

推荐生产结构：

```text
data-api
scheduler-worker
outbox-worker
```

共用 PostgreSQL。

---

# 35. 调度优先级

每个 Source：

```text
priority
poll_interval_sec
next_poll_at
```

调度：

```sql
SELECT *
FROM sources
WHERE enabled = true
  AND next_poll_at <= now()
ORDER BY priority ASC, next_poll_at ASC
LIMIT 1
FOR UPDATE SKIP LOCKED;
```

然后更新：

```text
next_poll_at = now + poll_interval
```

从设计上避免固定顺序导致后面的 Source 长期得不到调度。

---

# 36. MVP 部署拓扑

```mermaid
flowchart TB
    WX["微信公众平台"]

    W["WeRSS Container\n:8001"]
    D["Data API\nFastAPI"]
    S["Scheduler Worker"]
    O["Outbox Worker"]

    PG[("PostgreSQL")]

    A["Agent Service"]

    WX --> W

    S --> W
    S --> PG

    D --> PG
    O --> PG

    O --> A
    A --> D
```

---

# 37. Docker Compose 逻辑组成

MVP 推荐：

```yaml
services:

  werss:
    image: ghcr.io/rachelos/we-mp-rss:<pinned-version>

  postgres:
    image: postgres:<pinned-version>

  data-api:
    build: ./data-service

  scheduler-worker:
    build: ./data-service

  outbox-worker:
    build: ./data-service

  agent:
    build: ./agent-service
```

不要长期使用：

```text
latest
```

生产环境建议固定经过验证的 WeRSS image tag / digest。

---

# 38. 网络安全

推荐：

```text
Internet
   │
   X
   │
WeRSS 不直接公开
```

只在 Docker internal network：

```text
data-service → werss:8001
```

外部真正开放：

```text
Data API
```

并通过：

```text
API Key / JWT / private network
```

认证。

---

# 39. WeRSS 安全初始化

必须：

1. 修改 WeRSS 默认管理员密码；
2. 创建专用 AK/SK；
3. Data Service 只使用 AK/SK；
4. 密钥通过环境变量/secret store；
5. 不把 AK/SK 写入 Git；
6. WeRSS 不直接暴露公网；
7. 记录授权过期告警；
8. 生产不要使用重要业务公众号作为工具身份。

---

# 40. 可观测性

至少记录：

```text
provider_poll_total
provider_poll_success_total
provider_poll_failure_total

provider_auth_failure_total
provider_rate_limit_total

documents_discovered_total
documents_created_total
documents_updated_total
documents_deduplicated_total

provider_fetch_latency
discovery_latency

source_last_success_timestamp
source_lag_seconds

outbox_pending_total
agent_delivery_failure_total
```

---

# 41. 最重要的业务指标：Discovery Latency

定义：

```text
discovery_latency =
first_seen_at - published_at
```

例如：

```text
文章发布时间：09:00
Data Layer 首次发现：09:21

latency = 21 min
```

以后同时跑：

```text
WeRSS
Mp2RSS
```

就可以真正比较：

```text
Provider   P50   P95   failure rate
WeRSS      ...
Mp2RSS     ...
```

再决定主数据源。

---

# 42. 数据质量指标

每个 Provider 每日统计：

```text
新文章数量
重复数量
空正文数量
失败数量
正文长度异常
发布时间异常
URL 失效
Source 长时间无更新
```

---

# 43. 防止“静默漏数据”

“接口返回 200”不等于数据一定完整。

需要 Source-level freshness monitor：

```text
source
  expected_activity
  last_document_at
  last_successful_poll_at
```

例如一个每天都会更新的源：

```text
3 天没有文章
```

应标记：

```text
SUSPICIOUS
```

而不是认为“只是没有内容”。

---

# 44. Mp2RSS Adapter 的未来实现

后续新增：

```text
providers/mp2rss.py
```

实现同一个：

```python
ContentProvider
```

Mp2RSS 的不同点：

```text
Incremental：支持
Backfill：不支持订阅前历史回溯
API Auth：Bearer Feed Token
```

因此：

```python
supports_backfill = False
```

切换时已有 WeRSS 历史文章仍保留在 Article Store。

---

# 45. 从 WeRSS 切 Mp2RSS 的正确流程

不要：

```text
关 WeRSS
→ 开 Mp2RSS
→ 希望 Mp2RSS 把以前历史补回来
```

推荐：

```text
阶段 1
WeRSS Primary

阶段 2
WeRSS Primary
Mp2RSS Shadow

阶段 3
比较 7～14 天：
    覆盖率
    延迟
    正文完整度
    稳定性

阶段 4
Mp2RSS Primary
WeRSS Secondary

阶段 5
如果稳定
可停掉 WeRSS Incremental

Article Store 历史数据完全保留
```

---

# 46. Shadow Provider

这是推荐第二阶段必须实现的能力。

```text
公众号
   │
   ├── WeRSS
   │
   └── Mp2RSS
         ↓
       Normalize
         ↓
       Dedup
         ↓
    same Document
```

ProviderReceipt 会记录两边。

这样可以统计：

```text
谁先发现
谁漏文章
谁正文更完整
谁更稳定
```

---

# 47. Provider 切换不影响 Agent 的原因

切换前：

```text
WeRSS
  ↓
WeRSSAdapter
  ↓
Document
  ↓
Agent
```

切换后：

```text
Mp2RSS
  ↓
Mp2RSSAdapter
  ↓
Document
  ↓
Agent
```

Agent 仍然：

```python
GET /v1/documents/{id}
```

因此以下代码均不修改：

```text
Intelligence Agent
MarketEvent Schema
Signal Agent
Analyst Agent
RAG
日报
告警
Prompt
```

---

# 48. 项目目录建议

```text
market-intelligence/
│
├── data-service/
│   │
│   ├── app/
│   │   ├── api/
│   │   │   ├── sources.py
│   │   │   ├── documents.py
│   │   │   └── health.py
│   │   │
│   │   ├── providers/
│   │   │   ├── base.py
│   │   │   ├── werss.py
│   │   │   ├── mp2rss.py       # future
│   │   │   └── rss.py          # future
│   │   │
│   │   ├── ingestion/
│   │   │   ├── normalize.py
│   │   │   ├── dedup.py
│   │   │   ├── pipeline.py
│   │   │   └── backfill.py
│   │   │
│   │   ├── scheduler/
│   │   │   ├── poller.py
│   │   │   └── router.py
│   │   │
│   │   ├── models/
│   │   │   ├── source.py
│   │   │   ├── binding.py
│   │   │   ├── document.py
│   │   │   └── event.py
│   │   │
│   │   ├── repository/
│   │   ├── workers/
│   │   │   └── outbox.py
│   │   └── main.py
│   │
│   ├── tests/
│   │   ├── contract/
│   │   ├── integration/
│   │   └── fixtures/
│   │
│   └── Dockerfile
│
├── agent-service/
│   ├── agents/
│   │   ├── intelligence.py
│   │   ├── signal.py
│   │   └── analyst.py
│   │
│   ├── models/
│   │   ├── market_event.py
│   │   ├── signal.py
│   │   └── thesis.py
│   │
│   └── main.py
│
├── migrations/
│
├── deploy/
│   └── docker-compose.yml
│
└── docs/
    └── architecture.md
```

---

# 49. Contract Test

Provider Adapter 必须通过统一 contract tests。

例如：

```python
def test_provider_returns_canonical_source():
    ...

def test_provider_list_latest_is_idempotent():
    ...

def test_provider_document_has_url():
    ...

def test_provider_document_has_publish_time():
    ...

def test_provider_duplicate_is_stable():
    ...

def test_provider_auth_failure_is_classified():
    ...
```

未来增加 Mp2RSS 时：

```text
同一套 Contract Test
```

通过后才能启用。

---

# 50. WeRSS Adapter Integration Test

使用固定测试公众号验证：

```text
1. resolve_source
2. refresh
3. list_latest
4. get_document
5. normalize
6. duplicate ingest
7. session invalid
8. empty content
9. update content
10. API timeout
```

---

# 51. MVP 故障场景

必须在上线前验证：

| 场景 | 预期行为 |
|---|---|
| WeRSS 正常 | 新文章进入 Article Store |
| WeRSS 超时 | Retry + 不推进 cursor |
| Session 失效 | Provider → AUTH_REQUIRED |
| 微信限频 | Provider → RATE_LIMITED / Backoff |
| 同一文章重复出现 | 只有一个 Document |
| 正文晚到 | Document version +1 |
| Data Service 重启 | 不重复产生业务文章 |
| Agent 宕机 | Outbox 保留 |
| Agent 恢复 | 继续消费 Outbox |
| WeRSS 数据库丢失 | 自己 Article Store 不受影响 |
| WeRSS API 改字段 | 只修 WeRSS Adapter |

---

# 52. 数据保留策略

推荐：

### Document

长期保存：

```text
title
source
published_at
canonical_url
content_html
content_markdown
hash
```

### Provider Raw Payload

不一定永久保存。

例如：

```text
保留 7～30 天
```

用于排错。

---

# 53. 原始 HTML 是否保存

MVP 可以：

```text
Normalized text：长期
Markdown：长期
Raw Provider JSON：短期
Raw HTML：可选
```

原因：

完整 HTML + 图片可能显著增加存储。

如果未来有审计/重新解析需求，可以转对象存储。

---

# 54. Agent 读取策略

不建议 Agent：

```text
每 1 分钟扫描全部文章
```

推荐：

```text
Outbox/Event 通知
    ↓
Agent 收到 document_id
    ↓
GET Document
```

再加一个补偿任务：

```text
每小时：
查询未处理 Document
```

防止事件偶发遗漏。

---

# 55. Market Agent 下一阶段建议的数据模型

Data Layer 输出：

```text
Document
```

Agent 转换为：

```text
MarketEvent
```

例如：

```json
{
  "event_id": "me_001",
  "document_id": "doc_001",

  "event_type": "capacity_expansion",

  "companies": [
    "某半导体公司"
  ],

  "industries": [
    "先进封装"
  ],

  "facts": [
    "计划新增某产线",
    "预计某时间投产"
  ],

  "evidence": [
    {
      "text": "...",
      "document_id": "doc_001"
    }
  ],

  "confidence": 0.91
}
```

但这属于 Agent Layer，不属于本 MVP 的 Data Layer。

---

# 56. MVP 技术选型

## Data Layer

```text
Python 3.13+
FastAPI
SQLAlchemy
PostgreSQL
APScheduler
httpx
Pydantic
Alembic
```

## WeRSS

```text
独立 Docker Container
```

## Agent Layer

可以独立选择：

```text
Python
Qwen / DeepSeek / OpenAI-compatible API
```

两层技术栈可以独立演进。

---

# 57. 为什么 MVP 不需要 Redis

初始预计：

```text
几十～数百公众号
每天几十～几百篇
```

PostgreSQL 足以承担：

```text
调度状态
Outbox
Document Store
Provider State
```

等规模上升后再加：

```text
Redis Streams / RabbitMQ / Kafka
```

且不修改两层接口。

---

# 58. MVP 开发阶段

## Phase 0 — 环境验证

目标：

```text
WeRSS 单独能稳定运行
```

完成：

- Docker 部署；
- 扫码登录；
- 添加 3～5 个测试公众号；
- 手动更新；
- API AK/SK 调用；
- 文章正文可读取。

---

## Phase 1 — Canonical Data Layer

完成：

```text
Source
ProviderBinding
Document
ProviderReceipt
Cursor
```

以及 PostgreSQL migrations。

---

## Phase 2 — WeRSSProvider

实现：

```text
health_check
resolve_source
list_latest
get_document
backfill
```

---

## Phase 3 — Ingestion

完成：

```text
Normalize
Dedup
Content Hash
Document Version
Receipt
```

---

## Phase 4 — Scheduler

完成：

```text
增量 Poll
错峰
Retry
Circuit Breaker
```

---

## Phase 5 — Backfill

实现：

```text
逐页历史回填
暂停
恢复
终止
```

---

## Phase 6 — Agent API

实现：

```text
GET /v1/documents
GET /v1/documents/{id}
```

以及：

```text
document.created
document.updated
```

---

## Phase 7 — Agent MVP

只做：

```text
Document
  ↓
LLM
  ↓
MarketEvent JSON
```

先验证市场分析价值。

---

# 59. MVP 验收标准

## 功能

- [ ] WeRSS 可通过工具公众号登录
- [ ] 可添加至少 20 个目标公众号
- [ ] 可有限回填历史文章
- [ ] 可持续发现新文章
- [ ] 正文可以进入自有 PostgreSQL
- [ ] Agent 不直接访问 WeRSS
- [ ] 同一文章重复抓取不会重复生成 Document
- [ ] 正文变更可以生成新 version
- [ ] Provider Session 失效可以报警
- [ ] Agent 可通过稳定 API 获取数据

## 架构

- [ ] Agent 代码中不存在 `werss`
- [ ] Agent 代码中不存在 `mp2rss`
- [ ] Document Schema 不包含 WeRSS-specific ID
- [ ] ProviderBinding 独立于 Source
- [ ] WeRSS 可停机而不影响历史 Document 查询
- [ ] 新增 Provider 不修改 Agent

---

# 60. 第二阶段验收：Mp2RSS 可切换

未来增加 Mp2RSS 后必须做到：

```text
只新增：

providers/mp2rss.py
+
配置
+
binding

不修改：
Agent
Document Schema
MarketEvent Schema
Data API
```

如果做不到，说明 Provider 抽象设计失败。

---

# 61. 推荐的最终演进方向

MVP：

```text
WeRSS
   ↓
Article Store
   ↓
Agent
```

第二阶段：

```text
       WeRSS
         │
         ├────┐
         │    ↓
       Mp2RSS → Canonical Article Store
              ↓
             Agent
```

第三阶段：

```text
微信公众号 ──┐
公司官网 ─────┤
交易所公告 ───┤
新闻/RSS ─────┤
财报/API ─────┤
政策网站 ─────┘
              ↓
          Data Layer
              ↓
      Canonical Documents
              ↓
           Agent Layer
              ↓
      Event → Signal → Thesis
```

最终 Data Layer 不再是：

```text
微信公众号采集服务
```

而是：

```text
Market Intelligence Data Platform
```

---

# 62. 关键设计决策总结

MVP 应坚持以下十条：

1. **WeRSS 只作为 Provider。**
2. **自己的 PostgreSQL 才是 Article Store。**
3. **Agent 永远不调用 WeRSS。**
4. **Source 与 ProviderBinding 分离。**
5. **Provider Adapter 输出统一 Document。**
6. **增量抓取与历史 Backfill 分离。**
7. **Data Layer 自己维护 cursor 和去重。**
8. **数据库 Outbox 替代 MVP 阶段的 Kafka。**
9. **认证失效/频率限制采用停止、退避、报警，而不是绕过。**
10. **未来 Mp2RSS 通过新增 Adapter + Binding 即可接入。**

---

# 63. 推荐 MVP 最终拓扑

```text
                        微信公众平台
                             │
                             ▼
                    ┌─────────────────┐
                    │     WeRSS       │
                    │                 │
                    │ app discovery   │
                    │ web content     │
                    └────────┬────────┘
                             │
                    WeRSSProvider
                             │
                             ▼
┌──────────────────────────────────────────────────┐
│                 Data Service                     │
│                                                  │
│ Source Registry                                  │
│ Provider Router                                  │
│ Scheduler                                        │
│ Normalizer                                       │
│ Deduplicator                                     │
│ Backfill                                         │
│ Circuit Breaker                                  │
│                                                  │
│              PostgreSQL Article Store            │
│                     │                            │
│             ┌───────┴────────┐                   │
│             ▼                ▼                   │
│        Stable REST API     Outbox                │
└─────────────┬────────────────┬───────────────────┘
              │                │
              └────────┬───────┘
                       ▼
┌──────────────────────────────────────────────────┐
│                   Agent Layer                    │
│                                                  │
│ Document                                         │
│    ↓                                             │
│ Intelligence Agent                               │
│    ↓                                             │
│ MarketEvent                                      │
│    ↓                                             │
│ Signal                                           │
│    ↓                                             │
│ Analyst                                          │
│    ↓                                             │
│ Market Brief / Report                            │
└──────────────────────────────────────────────────┘
```

这个边界一旦确定，后续：

```text
WeRSS → Mp2RSS
WeRSS → RSS
WeRSS → 其它商业 API
```

都只是 Data Layer 内部变化。

---

# 64. 上游事实与当前设计约束（截至 2026-08-20）

本设计依据当前 WeRSS 上游实现做了适配，但故意不让业务依赖其细节。

当前上游公开信息包括：

- WeRSS 后端使用 Python + FastAPI；
- 默认支持 SQLite，也支持其它关系数据库配置；
- 当前存在 `GATHER.MODEL=app`；
- 当前存在 `GATHER.CONTENT_MODE=web`；
- 默认 `MAX_PAGE=5`；
- 默认 `THREADS=2`；
- 支持 AK/SK API 认证；
- Swagger/OpenAPI 可从 `/api/docs` 与 `/api/openapi.json` 获取；
- 当前文章与公众号分别有 REST API；
- 当前公开 issue 已报告批量订阅触发多页抓取时的风险控制暴露；
- 当前公开 issue 已报告某些失败情况下内部同步状态推进可能导致漏采；
- 当前公开 issue 已报告较多公众号时定时队列存在饥饿问题；
- 历史上存在 Session 失效后需要重新登录的案例；
- Mp2RSS 当前支持增量公众号内容/API/JSON Feed，但首次订阅不回溯订阅前历史。

因此：

> **所有上述上游能力都必须被 WeRSSProvider / Mp2RSSProvider 隔离，禁止直接进入 Domain 或 Agent。**

参考上游：

```text
github.com/rachelos/we-mp-rss
github.com/rachelos/we-mp-rss/blob/main/README.zh-CN.md
github.com/rachelos/we-mp-rss/issues/421
github.com/rachelos/we-mp-rss/issues/440
github.com/rachelos/we-mp-rss/issues/398
areyoubugcoder.github.io/Mp2RSS/guide/quick-start
areyoubugcoder.github.io/Mp2RSS/guide/faq.html
```

---

# 65. 下一步建议

按实际开发顺序，建议首先实现：

```text
① PostgreSQL Schema
        ↓
② ContentProvider Interface
        ↓
③ WeRSSProvider
        ↓
④ Canonical Document + Dedup
        ↓
⑤ Incremental Poll
        ↓
⑥ Backfill
        ↓
⑦ Data API
        ↓
⑧ Agent
```

而不是先写 Agent Prompt。

原因是：

> **只要 Data Contract 稳定，Agent 可以不断迭代；如果数据入口与 Agent 强耦合，未来每换一次公众号 Provider，整个系统都会被迫重构。**
