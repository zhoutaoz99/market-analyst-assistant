# Market Analyst Assistant

面向公众号研究场景的私有化市场情报助手。系统接入 Mp2RSS Open API 管理微信公众号订阅并同步结构化 Markdown 正文，将规范化文章副本保存在 PostgreSQL，提供检索、时间线、报告与定时投递能力。

## 功能

- 在「设置」页加密配置 Mp2RSS Feed 密钥并一键测试连接
- 通过粘贴任意一篇公众号文章 URL 登记 Mp2RSS 公众号订阅，或一键同步 Mp2RSS 账户已有订阅列表
- 定时同步自动利用 `mpLastArticleAt` 做轻量预检，仅拉取有更新的公众号；删除订阅时同步取消 Mp2RSS 远端订阅
- 同步文章直接采用 Mp2RSS 返回的 `contentMarkdown` 去图入库，支持按来源分组、单来源时间线、近 7 天 / 近 30 天历史同步
- 保留公众号文章 URL 单条或批量手动导入能力（用于补录历史文章）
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

首次使用时，先前往「设置」页填写 Mp2RSS Feed 密钥（来自 `https://mp2rss.bugcode.dev` 控制台「账户设置」）并测试连接，随后在「公众号管理」中粘贴公众号文章链接添加订阅，或点击「从 Mp2RSS 同步订阅」导入已有订阅。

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
| `GET/PUT /v1/settings/mp2rss` | 读取或加密保存 Mp2RSS 配置 |
| `POST /v1/settings/mp2rss/test` | 测试 Mp2RSS 连接与订阅状态 |
| `GET/POST /v1/groups` | 来源分组 |
| `GET /v1/sources` | 公众号来源列表 |
| `POST /v1/sources/mp2rss` | 通过文章 URL 登记 Mp2RSS 订阅 |
| `POST /v1/sources/mp2rss/sync-subscriptions` | 从 Mp2RSS 同步全部已订阅公众号 |
| `PATCH /v1/sources/:id` | 修改来源名称、分组、同步频率或启停状态 |
| `DELETE /v1/sources/:id` | 取消 Mp2RSS 远端订阅并删除本地来源及文章 |
| `POST /v1/sources/:id/sync` | 立即同步最新文章 |
| `POST /v1/sources/:id/history-sync` | 同步近一周或近一个月文章 |
| `GET /v1/sources/:id/timeline` | 来源时间线 |
| `POST /v1/documents/import` | 手动导入文章 URL |
| `POST /v1/documents/import/batch` | 批量导入文章 URL |

## 数据链路

```text
Mp2RSS Open API -> contentMarkdown -> Normalize / Dedup -> PostgreSQL
手动 URL        -> WechatArticleFetcher -----------------> PostgreSQL
PostgreSQL      -> DocumentsService -> 摘要、时间线、报告与分析 Agent
```

从老版本升级时，启动迁移会自动清理旧的 `rss` Provider Binding 以及没有关联文章的旧 `rss_feed:%` 容器记录，已入库的历史文章与来源不受影响。

项目面向个人私有研究用途。内容采集、保存与使用应遵守平台规则、版权要求及当地法律。

## 设计文档

- [Mp2RSS 公众号订阅接入方案](./docs/Mp2RSS公众号订阅接入方案.md)
- [手动导入公众号方案](./docs/手动导入公众号方案.md)
- [远程部署文档](./docs/DEPLOYMENT.md)
