# Market Analyst Assistant

面向微信公众号研究场景的私有化市场情报助手。通过 Mp2RSS Open API 自动订阅并同步公众号结构化 Markdown 正文，配合手动 URL 补录历史文章，统一沉淀至本地 PostgreSQL，提供检索、时间线、AI 摘要、定时日报/周报/月报、分析 Agent 与邮件/Webhook 投递能力。

## 核心能力

- **公众号订阅管理**：在控制台加密配置 Mp2RSS Feed 密钥，支持按文章链接登记订阅、一键同步远端订阅列表、单号/历史同步、定时预检同步与联动取消订阅
- **历史文章补录**：支持单条或批量（最多 50 篇）手动导入公开公众号文章 URL，内置 HTTP 优先 + Playwright 回退解析
- **知识库与时间线**：按研究分组组织来源，提供全文检索、原文/Markdown 阅读、自动 AI 摘要与单号时间线
- **报告与分析 Agent**：基于 OpenAI-compatible 模型生成日报/周报/月报与多轮交互专题分析，支持 SMTP 与 Webhook 投递

## 本地开发

### 一键启动（推荐）

使用 [`scripts/start.sh`](./scripts/start.sh) 自动识别 Podman / Docker，首次运行会生成 `.env`、安装依赖并拉起 PostgreSQL 容器，再以开发 watch 模式运行 API 与 Web：

```bash
npm run up                  # 启动 / 重启
npm run status              # 查看容器、PID、端口与健康状态
npm run logs                # 跟踪日志（也可 npm run logs -- api）
npm run down                # 停止前后端；npm run down -- --with-db 一并停数据库
```

要点：

- 数据库容器名 `market-analyst-postgres`，数据卷 `market-analyst-pgdata`，默认仅映射 `127.0.0.1:5432`
- 前后端以独立进程组启动，`down` 按进程组完整回收；端口被非本项目进程占用时直接报错退出
- 加 `--prod` 可先构建再以生产模式运行：`bash scripts/start.sh up --prod`
- 运行期 PID 与日志位于 `.run/`（已忽略提交）

### 手动启动

```bash
cp .env.example .env
npm install
docker compose up -d postgres
npm run dev
```

默认访问地址：Web `http://localhost:3030`，API `http://localhost:3031`，PostgreSQL `127.0.0.1:5432`。

### 常用命令

```bash
npm run dev        # 开发模式启动前后端
npm run build      # 构建 API 与 Web
npm run typecheck  # 前后端 TypeScript 类型检查
npm test           # 运行后端单元测试
```

## 首次使用

1. 启动服务后打开「设置」页，配置 Mp2RSS Feed 密钥与 LLM 模型并测试连接。
2. 前往「公众号管理」粘贴文章链接登记订阅，或一键同步 Mp2RSS 账户已有订阅。
3. 如需补录订阅前的历史文章，可在「文章资料库」批量导入公开文章链接。

## 文档导航

完整目录、总体数据链路与文档职责分工见 [文档中心](./docs/README.md)：

- **架构与功能设计**
  - [Mp2RSS 公众号订阅设计](./docs/architecture/Mp2RSS公众号订阅设计.md)（Open API 契约、接口清单、存储模型、调度流控与 `MP2RSS_*` 配置）
  - [手动导入公众号文章](./docs/architecture/手动导入公众号文章.md)（导入接口、两层抓取、Playwright 安装、清洗入库与 `WECHAT_*` 配置）
- **部署与协作**
  - [远程部署与运维指南](./docs/operations/远程部署与运维指南.md)（生产初始化、一键发布、环境变量同步与老 RSS 版本升级）
  - [提交信息规范](./CONTRIBUTING.md)
  - [开发与协作规则](./AGENTS.md)

---

项目面向个人私有研究用途。内容采集、保存与使用应遵守平台规则、版权要求及当地法律。
