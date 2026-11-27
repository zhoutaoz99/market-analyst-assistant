# 提交信息规范

采用 [Conventional Commits](https://www.conventionalcommits.org/zh-hans/) 约定，标题用中文说明实际改动，便于阅读历史、生成变更记录与定位问题。

## 基本格式

```text
<type>(<scope>): <subject>

<body>

<footer>
```

- `type` 与 `scope` 使用英文小写，`subject` 使用中文。
- 标题不超过 50 个字符，结尾无句号；标题写明具体改动，例如「修复时间线分页重复」。
- `body` 与标题之间空一行，可省略；建议用 `-` 分条写原因、影响范围与验证方式。
- `footer` 可关联 issue，或声明 `BREAKING CHANGE:`；破坏性变更也可在 `type`/`scope` 后加 `!`。
- 一个提交只做一件事；行为变更与纯格式化、依赖升级分开提交；提交内容仅包含本次改动的源码与文档。

## type

| type | 用途 |
| --- | --- |
| `feat` | 新增功能或用户可见能力 |
| `fix` | 修复缺陷 |
| `refactor` | 重构，不改变外部行为 |
| `perf` | 性能优化 |
| `docs` | 仅文档 |
| `style` | 仅格式/样式调整，不改变逻辑 |
| `test` | 测试代码 |
| `build` | 构建、依赖、打包配置 |
| `ci` | CI/CD 配置 |
| `chore` | 杂项维护（版本、脚本等） |
| `revert` | 回滚提交 |

## scope

| scope | 范围 |
| --- | --- |
| `web` | `apps/web` 前端 |
| `api` | `apps/api` 后端 |
| `db` | 数据库 schema（`apps/api/src/data`） |
| `deploy` | `deploy/` 部署配置与文档 |
| `scripts` | 根目录开发/启动/运维脚本 |
| `docs` | `docs/` 文档 |

跨前后端的全局改动可省略 scope；一个提交尽量只涉及一个范围。

## 示例

```text
feat(web): 前台界面改为浅色主题并切换为 Wec-Work 品牌

- 侧边栏、欢迎面板、报告卡片与 Agent 对话统一改为浅色
- 品牌替换为 Wec-Work 标识，同步顶栏、页面标题与 favicon
- 桌面端与移动端截图核验，npm run typecheck 通过
```

```text
fix(api): 避免空订阅列表导致同步任务报错
```
