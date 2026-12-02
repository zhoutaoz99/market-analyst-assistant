# Market Analyst MCP 工具与接入速查

本文件随「站点采集员」模板一同导入，用于快速核对 `market-analyst` MCP 工具契约与导入后的配置步骤。

---

## 1. 导入模板后必做配置（仅 3 步）

1. **绑定自定义 MCP 连接**
   - 在市场情报系统「系统配置 → MCP 服务令牌」创建令牌（推荐预设：`sources:read`、`sources:profile`、`sync:claim`、`documents:write`），点击弹窗「复制 Octop 连接 JSON」或列表「复制」。
   - 在 wec-work「连接器 / 自定义 MCP」添加名为 `market-analyst` 的 `streamable_http` 连接，并在本数字员工的 MCP 工具中勾选绑定 `market-analyst`。
2. **开启 9 个核心工具自动审批**
   - 为避免定时值班卡在审批确认，需将以下 9 个工具全部设为自动允许：
     `list_sources`、`get_source`、`update_source_profile`、`claim_due_sources`、`renew_lease`、`check_known_urls`、`ingest_articles`、`complete_source_sync`、`report_source_error`
3. **试跑与开启排班**
   - 先用快捷提示「单源试跑验收」确认首轮入库成功，再在「运行与排班」开启固定间隔排班（建议 `1800` 秒、抖动 `120` 秒、活跃时段 `07:00–23:00`、单轮上限 `3600` 秒）。

---

## 2. MCP 工具速查

| 工具 | 所需 Scope | 用途与关键约束 |
| --- | --- | --- |
| `claim_due_sources` | `sync:claim` | 定时首步调用；`limit` 建议 ≤5，`lease_seconds` 建议 900；返回空数组则本轮直接结束 |
| `renew_lease` | `sync:claim` | 长任务每 8 分钟或每 10 页续租一次；总租约上限 60 分钟 |
| `check_known_urls` | `sources:read` | 抓完 RSS/列表后、抓详情前必调；单批 ≤100 个 URL；仅对 `new_urls` 抓详情 |
| `update_source_profile` | `sources:profile` | 首次探查或改版后写回站点画像与技能版本；须在租约内调用并带 `expected_version` |
| `ingest_articles` | `documents:write` | 批量入库（单批 ≤20）；推荐只传清洗后的 `content_html` 或 `content_markdown` 之一 |
| `complete_source_sync` | `sync:claim` | 正常/无更新/部分成功收尾；`status` 取 `success` / `no_updates` / `partial` |
| `report_source_error` | `sync:claim` | 与 `complete_source_sync` 二选一；`kind` 取 `transient` / `rate_limited` / `auth_required` / `parse_failed` / `blocked` |
| `list_sources` | `sources:read` | 仅人工盘点或排障时调用；正常定时轮次跳过以节省空转 |
| `get_source` | `sources:read` | 遇到 `PROFILE_VERSION_CONFLICT` 或需刷新来源详情时调用 |
| `search_documents` | `documents:read` | 可选只读：关键词检索本空间文档（URL 去重一律用 `check_known_urls`） |
| `get_document` | `documents:read` | 可选只读：按 ID 读取已入库文档正文 |

---

## 3. 关键字段提醒

- **租户隔离**：所有工具均从 Bearer 令牌自动推导当前工作空间，严禁在参数中构造 `tenant_id` 或 `owner_tenant_id`。
- **仅传单正文字段**：`ingest_articles` 传清洗后的 `content_html` 时，服务端会自动转换为统一格式的 `content_markdown` 并计算内容哈希，省去重复输出。
- **常见错误码处理**：
  - `AUTH_*`（401/403）：立即停止本轮，提示管理员检查或轮换服务令牌。
  - `LEASE_EXPIRED` / `LEASE_MISMATCH`：立即停止当前来源，不再 `ingest_articles`，留待下一轮重领。
  - `PROFILE_VERSION_CONFLICT`：先调 `get_source` 刷新 `profile_version`，合并后再写回。
  - `HOST_NOT_ALLOWED`：检查文章链接是否跨出 `allowed_hosts`，不可盲目扩大白名单到无关域名。
