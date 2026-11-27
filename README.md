# Market Analyst Assistant

面向公众号研究场景的私有化市场情报助手。系统通过聚合 RSS Feed 发现文章，将正文标准化保存到 PostgreSQL，并提供检索、时间线、报告与定时投递能力。

## 功能

- 使用任意可访问的聚合 RSS URL 添加、编辑、启停、删除和定时同步订阅
- 每个 `item > author` 作为公众号名称和稳定匹配键
- Feed 负责发现文章链接；公众号原文继续由内置解析器抓取和标准化
- 支持按来源分组、单来源时间线、近一周和近一个月历史同步
- 支持公众号文章 URL 单条或批量手动导入
- 使用 OpenAI-compatible 模型生成摘要、日报、周报、月报和专题报告
- 支持 SMTP 和 Webhook 投递

## 本地开发

```bash
cp .env.example .env
npm install
docker compose up -d postgres
npm run dev
```

默认地址：Web `http://localhost:3000`，API `http://localhost:3001`，PostgreSQL 仅绑定本机 `5432`。

### 一键启动（数据库容器 + 前后端源码）

不想手敲上面四步时，用 `scripts/start.sh`。它自动识别 Podman / Docker，首次运行会生成 `.env`、安装依赖并拉起 PostgreSQL 容器，随后以开发 watch 模式运行 API 与 Web：

```bash
npm run up                  # 启动 / 重启
npm run status              # 查看容器、PID、端口与健康状态
npm run logs                # 跟踪日志（也可 npm run logs -- api）
npm run down                # 停止前后端；npm run down -- --with-db 一并停数据库
```

要点：

- 数据库容器名 `market-analyst-postgres`，数据卷 `market-analyst-pgdata`，默认只映射 `127.0.0.1:5432`
- 进程各自独立进程组，`down` 会整棵进程树回收，不会残留 `nest` / `next` 子进程
- 端口被**非本项目**进程占用时直接报错退出，不会误杀
- 加 `--prod` 改为「先构建、再以生产模式运行」：`bash scripts/start.sh up --prod`
- 运行期文件（PID 与 `api.log`、`web.log`）位于 `.run/`，已加入 `.gitignore`

首次使用时，在“公众号管理”中填写聚合 RSS 地址。Feed 可以来自任意服务，但每个 `item` 都必须包含 `author`，且文章链接必须指向 `https://mp.weixin.qq.com/`。系统不会使用 Feed 内的正文，而会重新访问原文并沿用统一的解析、去重和摘要流程。

手动导入普通 HTTP 请求失败时可回退到 Playwright；本地首次使用需执行：

```bash
npx playwright install chromium
```

## 常用命令

```bash
npm run dev
npm run build
npm run typecheck
npm test
```

## 远程部署

项目支持 PostgreSQL 使用 Docker、API/Web 直接运行 Node.js 的一键发布流程：

```bash
cp .deploy.env.example .deploy.env
npm run deploy:init  # 仅首次执行
npm run deploy       # 后续发布最新本地代码
```

发布使用独立版本目录并在健康检查失败时自动回滚。完整说明见
[远程部署文档](./docs/DEPLOYMENT.md)。

## 主要 API

| API | 用途 |
| --- | --- |
| `GET/POST /v1/groups` | 来源分组 |
| `GET /v1/sources` | 来源列表 |
| `GET /v1/sources/rss` | RSS 订阅管理列表 |
| `POST /v1/sources/rss` | 添加聚合 RSS 订阅 |
| `PATCH /v1/sources/:id/bindings/rss` | 替换 Feed URL |
| `PATCH /v1/sources/:id` | 修改来源、分组或启停状态 |
| `DELETE /v1/sources/:id` | 删除来源及其本地文章 |
| `POST /v1/sources/:id/sync` | 立即同步 |
| `POST /v1/sources/:id/history-sync` | 同步近一周或近一个月 |
| `GET /v1/sources/:id/timeline` | 来源时间线 |
| `POST /v1/documents/import` | 手动导入文章 URL |
| `POST /v1/documents/import/batch` | 批量导入文章 URL |

## 数据链路

```text
RSS / Atom -> 原文链接发现 -> 微信文章解析 -> Normalize / Dedup -> PostgreSQL
手动 URL  -> 微信文章解析 -------------------------------> PostgreSQL
PostgreSQL -> DocumentsService -> 报告与分析 Agent
```

升级到纯 RSS 版本时，启动过程会移除旧 Provider 的绑定和设置，但保留来源与已入库文章。可为保留下来的手动来源重新创建 RSS 订阅。

项目面向个人私有研究用途。内容采集、保存与使用应遵守平台规则、版权要求及当地法律。

## 设计文档

- [微信公众号市场情报系统 MVP 设计文档](./docs/微信公众号市场情报系统_MVP_设计文档.md)
- [RSS 订阅同步与流控机制](./docs/SYNC_MECHANISM.md)
- [手动导入公众号方案](./docs/手动导入公众号方案.md)
