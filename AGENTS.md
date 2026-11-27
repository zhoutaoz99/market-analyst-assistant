# AGENTS.md

本文件适用于整个仓库；`apps/web/AGENTS.md` 是 Next.js 自动生成的补充规则，在 `apps/web` 内同时生效。

## 提交规范

所有提交信息必须遵循 [CONTRIBUTING.md 的「提交信息规范」](CONTRIBUTING.md#提交信息规范)：`<type>(<scope>): <中文简述>`，一个提交只做一件事；破坏性变更在标题加 `!`，或在正文写 `BREAKING CHANGE:`。

## 开发速览

- `apps/api` 为 NestJS 后端，`apps/web` 为 Next.js 前端；`scripts/`、`deploy/`、`docs/` 分别为脚本、部署与文档。
- 提交前运行 `npm run typecheck`，涉及后端行为时 `npm test`；UI 改动需在桌面端与移动端视口自查。
- 不提交 `.env`、`.run/`、`.idea/`、`dist/`、`.next/` 和日志等本地/生成文件。
- 数据库 schema 在 `apps/api/src/data/postgres.service.ts` 中以幂等 SQL 维护，改动需兼容存量数据库。

常用命令与环境搭建见 [README.md](README.md)，设计文档见 [docs/README.md](docs/README.md)，部署见 [docs/operations/远程部署与运维指南.md](docs/operations/远程部署与运维指南.md)。
