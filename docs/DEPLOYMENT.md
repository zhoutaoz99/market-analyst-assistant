# 远程部署

项目采用混合部署：PostgreSQL 在 Docker 中运行，NestJS API 与 Next.js Web
直接运行在服务器的 Node.js 环境中。

## 服务器前置条件

- Linux（使用 systemd）
- 系统级 Node.js 22 或更高版本
- Docker Engine 与 Docker Compose v2（`docker compose`）
- `rsync`
- 本机可以通过 SSH 访问服务器

应用服务由专用的 `market-analyst` 系统用户运行；SSH 仍使用有权管理
systemd 和 Docker 的 root 用户完成发布。

## 首次部署

复制本地发布配置：

```bash
cp .deploy.env.example .deploy.env
```

按需编辑 `.deploy.env`，然后执行：

```bash
npm run deploy:init
```

初始化命令将会：

1. 检查远端 Node.js、Docker、Compose、systemd 和 rsync。
2. 创建 `/opt/market-analyst-assistant` 发布目录。
3. 创建 `market-analyst` 运行用户和 systemd 服务。
4. 如果本地尚无 `deploy/production.env`，自动生成数据库密码和加密密钥。
5. 上传、构建第一个版本，只启动 Docker 中的 PostgreSQL，然后启动应用。

生产环境变量保存在服务器：

```text
/opt/market-analyst-assistant/shared/.env
```

本地生成的 `deploy/production.env` 和 `.deploy.env` 均已被 Git 忽略。

## 日常一键部署

本地代码修改完成后运行：

```bash
npm run deploy
```

脚本会上传当前工作区（包括尚未提交的修改），在新的版本目录执行
`npm ci` 和 `npm run build`。只有构建成功后才会切换 `current` 软链接并重启
服务。API 健康检查失败时会自动切回上一个版本。

发布版本号格式为 `北京时间（Asia/Shanghai）秒级时间-Git短提交号`，例如
`20260831102514-c6605c8`。

默认保留最近 5 个发布版本，可通过 `.deploy.env` 中的
`DEPLOY_KEEP_RELEASES` 修改。

## 修改生产环境变量

编辑本地的 `deploy/production.env` 后执行：

```bash
npm run deploy -- --sync-env
```

远端原配置会先生成带时间戳的备份。已经初始化过 PostgreSQL 数据卷后，不要
直接修改 `POSTGRES_PASSWORD`；Docker 环境变量不会自动修改数据库内已有用户的
密码。

## 常用检查

```bash
ssh root@172.22.4.180
systemctl status market-analyst-assistant
journalctl -u market-analyst-assistant -f
curl http://127.0.0.1:3001/health
docker compose -f /opt/market-analyst-assistant/current/docker-compose.yml \
  --env-file /opt/market-analyst-assistant/shared/.env ps postgres
```

当前默认入口为 `http://172.22.4.180:3000`。正式对外提供服务时，建议再使用
Nginx 代理到 `127.0.0.1:3000` 并配置 HTTPS。
