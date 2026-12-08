# 文档中心

本目录按职责组织项目文档，遵循**单一事实来源（Single Source of Truth）**原则——每类信息只在唯一权威文档中维护，其他位置仅做引用链接。

## 文档索引

| 文档 | 职责与内容归属 |
| --- | --- |
| [README.md](../README.md) | 项目定位、核心功能、本地开发环境搭建、一键启动与常用命令 |
| [CONTRIBUTING.md](../CONTRIBUTING.md) | Git 提交信息规范（Conventional Commits） |
| [AGENTS.md](../AGENTS.md) | AI 协作规则与仓库级开发约束 |
| [Mp2RSS 公众号订阅设计](./architecture/Mp2RSS公众号订阅设计.md) | Mp2RSS Open API 契约、订阅 CRUD、数据库存储约定、`mpLastArticleAt` 预检调度、流控退避与 `MP2RSS_*` 配置 |
| [手动导入公众号文章](./architecture/手动导入公众号文章.md) | 单条/批量 URL 导入接口、`WechatArticleFetcher`（HTTP + Playwright）、HTML/SSR 解析清洗、删除墓碑与 `WECHAT_*` 配置 |
| [MCP 数字员工数据接入](./architecture/MCP数字员工数据接入/README.md) | 租户部署 Octop 数字员工通过 MCP 抓取站点、当前项目提供 Service Token/到期调度/批量查重/幂等入库；新站点首次同步现场生成技能并写回站点画像；含服务端设计、数字员工包（AGENTS.md、SOP.md、POLICY.md、agent.config.json）与 foodmate 站点技能 |
| [多租户与权限架构设计](./architecture/多租户与权限架构设计.md) | 多工作空间（Tenant）模型、OA 登录自动建租户、跨租户加入与切换、平台/租户两层细粒度权限矩阵与幂等迁移方案 |
| [智能报告助手 Pi Agent 内核重构方案](./architecture/智能报告助手PiAgent内核重构方案.md) | 基于 `@earendil-works/pi-agent-core` 最小运行 Loop 内核、6 大系统工具、上下文压缩、多租户工作区、`intel` 域桥接与前端折叠过程卡片的架构设计（已实施） |
| [Agent 容器沙箱架构设计](./architecture/Agent容器沙箱架构设计.md) | 智能报告助手 Docker / Podman 会话级容器沙箱、只读/可写挂载隔离、UDS/HTTP 双模 `intel` 域桥接、生命周期 GC 与生产部署方案 |
| [企业微信 AI 机器人推送配置方案](./architecture/企业微信AI机器人推送配置方案.md) | 企业微信 AI 机器人扫码一键绑定、后台静默监听激活（防 `846607`）、`ws` 长连接主动私聊推送（单条 19,000 字节 / 限速分段）与多通道投递配置指南 |
| [远程部署与运维指南](./operations/远程部署与运维指南.md) | 生产混合部署、初始化与一键发布、环境变量同步、老 RSS 版本升级迁移与运维排障 |
| [通用全栈脚手架模板](./reference/通用全栈脚手架模板.md) | 与本项目业务无关的 NestJS + Next.js 起项目通用参考模板 |

## 总体数据链路

全系统有三条互补的内容入库链路，统一规范化后沉淀在本地 PostgreSQL `documents` 表，供下游检索、摘要、时间线、报告与 Agent 消费：

```text
Mp2RSS Open API ──→ contentMarkdown ───────────────────────────────────┐
  (自动订阅/定时预检)                                                    │
                                                                        │
手动 URL 导入 ────→ WechatArticleFetcher ──→ content_html + Markdown ──┤
  (历史文章补录)      (HTTP 优先 + Playwright 回退)                     │
                                                                        ▼
                                                               Normalize / Dedup
数字员工（MCP Client）──→ 站点抓取/抽取 ──→ MCP tools ──→ PostgreSQL
  (web_fetch / browser_use)   (list → ingest → complete)   (sources / bindings /
                                                             documents / tombstones /
                                                             receipts / cursors / outbox)
                                                                         │
                                                                         ▼
                                                       ArticleSummary / Timeline /
                                                         Reports / Pi Agent (IntelBridge)
```

### 核心边界

- **PostgreSQL 是唯一业务记录源**：上层 `DocumentsService`、时间线、日报/周报/月报和分析 Agent 只读本地规范化文档，不直连 Mp2RSS 或微信原文页面。
- **三条入库链路各守隔离边界**：Mp2RSS 订阅为跨租户共享来源（`owner_tenant_id IS NULL`），手动导入与 MCP 租户数字员工采集为租户私有文档（`owner_tenant_id = tenant_id`），在对应作用域内按 `canonical_url` 去重，统一沉淀至 `sources` 与 `documents` 表。
- **数字员工只做执行**：网页抓取与正文抽取在 Octop 数字员工侧完成；当前项目通过 MCP 工具提供到期来源查询、画像更新与幂等入库能力，数字员工不直连数据库、不持有租户判断逻辑。
