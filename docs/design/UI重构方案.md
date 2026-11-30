# Wec-Work 市场分析 · UI 优化重构技术方案

> **版本**：v2.0（桌面端精研情报工作台重构）  
> **关联高保真原型**：[ui-prototype.html](./ui-prototype.html)  
> **适用范围**：`apps/web` 前端全面重构，辅以 `apps/api` 两项零破坏性轻量查询增强（不涉及数据库 Schema 变更）。

---

## 1. 重构目标与锁定范围

### 1.1 核心目标
围绕「**美观、易用、体验**」三大产品维度，将当前偏概念展示型、微缩字号、操作割裂的界面，重构为高效、沉稳、高信息秩序的 **Editorial Intelligence Workbench（精研情报工作台）**：

- **美观（视觉与排版）**：建立科学中文排版标尺（彻底消除 `7px–11px` 微缩字号），统一品牌识别色与语义色系，以规范化 SVG 图标替代跨系统错位的 Unicode 符号，去除无信息价值的纯装饰元素。
- **易用（信息架构与操作效率）**：收拢低频录入表单至弹窗/抽屉，将首屏空间还给高频检索与研读；全面透出后端已实现但前端缺失的 6 项高价值能力（分组管理、多维文章筛选、报告在线编辑、版本追溯、手动投递/补发、定时计划编辑与删除）。
- **体验（工作流连续性）**：打通「总览发现 → 站内沉浸阅读 → 一键交给 AI 分析 → 研报在线精修 → 一键投递」全链路；升级实时系统健康状态、全局 `⌘K` 快捷检索、非侵入式 Toast 与自定义高危删除确认弹窗。

### 1.2 已确认的边界与非目标（Non-Goals）
| 维度 | 确认决策 | 工程约束 |
| :--- | :--- | :--- |
| **视觉模式** | **仅支持亮色模式** | 采用深林墨青（`#0F6E5D`）+ 宣纸浅灰（`#F4F6F5` / `#FFFFFF`）；**不开发暗黑模式**，不引入主题切换状态与双套色板维护成本。 |
| **终端适配** | **专注桌面端体验** | 面向 `1280×800`、`1440×900`、`1920×1080` 桌面视口做最优信息密度设计（主体设 `min-width: 1120px` 保底）；**不适配移动端**，不编写移动端抽屉导航、卡片降级等双套响应式逻辑。 |
| **一级导航** | **保持 7 个独立菜单** | 沿用现有 7 个独立路由：`/dashboard`、`/agent`、`/sources`、`/timeline`、`/reports`、`/articles`、`/settings`，在侧边栏按 3 个工作流分组展示，零 URL 破坏性变更。 |
| **数据链路** | **沿用既有前后端架构** | 保持 Next.js 16 + React 19 + `/backend/:path*` 代理及现有 `api()` / `streamApi()` 通信协议；不引入重型 UI 组件库，保持极简依赖与 `standalone` 快速构建。 |

---

## 2. 设计系统规范（Design Tokens）

### 2.1 品牌标识统一
将 [wec-work-mark.svg](../../apps/web/public/wec-work-mark.svg) 从高饱和朱红底 `#DB092C` 升级为 **深林墨青渐变底座（`#0D5D4F → #168772`）+ 白色几何 W 图形 + 右上角克制的朱砂红品牌微点（`#DC2C42`）**，既延续品牌印记又彻底消除与全局墨青主色的色相冲突。

### 2.2 色彩 Token（纯亮色）
```css
:root {
  color-scheme: light;

  /* 画布与层级表面 */
  --bg: #f4f6f5;
  --surface: #ffffff;
  --surface-subtle: #f8faf9;
  --surface-muted: #eff3f1;
  --border: #e2e8e5;
  --border-strong: #cbd6d1;

  /* 文本层级 */
  --ink: #13211d;          /* 主标题 / 核心正文 */
  --ink-2: #465852;        /* 次级正文 / 摘要 */
  --ink-3: #71837d;        /* 辅助说明 / 时间戳 */
  --ink-4: #96a49f;        /* 占位符 / 极次要标识 */

  /* 品牌主色：深林墨青 */
  --primary: #0f6e5d;
  --primary-hover: #0b594b;
  --primary-soft: #e7f4f0;
  --primary-soft-2: #d6ebe4;
  --primary-border: #b8ddd2;

  /* 语义状态色 */
  --emerald: #127d58;      --emerald-bg: #eaf7f1;
  --amber: #a86414;        --amber-bg: #fef5e5;     --amber-border: #f3d8a7;
  --crimson: #c23946;      --crimson-bg: #fdf0f1;   --crimson-border: #f1c7cb;
  --indigo: #395b8c;       --indigo-bg: #eef3fa;
  --purple: #6b4e9c;       --purple-bg: #f3effa;

  /* 圆角与投影 */
  --radius-sm: 6px;
  --radius: 10px;
  --radius-lg: 14px;
  --shadow-xs: 0 1px 2px rgba(15, 35, 29, 0.04);
  --shadow-sm: 0 4px 12px rgba(15, 35, 29, 0.05), 0 1px 2px rgba(15, 35, 29, 0.04);
  --shadow-md: 0 12px 32px rgba(15, 35, 29, 0.09), 0 2px 6px rgba(15, 35, 29, 0.04);
  --shadow-lg: 0 24px 60px rgba(12, 31, 25, 0.16);

  /* 布局尺寸 */
  --sidebar-w: 236px;
  --sidebar-collapsed-w: 68px;
  --topbar-h: 56px;
  --content-max-w: 1320px;
}
```

### 2.3 中文排版标尺（严格禁止 `<12px`）
| 语义级别 | 字号 | 字重 | 行高 | 典型使用场景 |
| :--- | :--- | :--- | :--- | :--- |
| **Hero KPI** | `30px` | `700` | `1.1` | 首页 4 张 KPI 卡片主数值（强制 `font-variant-numeric: tabular-nums`） |
| **Page Title** | `22px` | `700` | `1.3` | 各业务页主标题 |
| **Card / Section Title** | `15.5px–16.5px` | `700` | `1.4` | 卡片标题、文章列表标题、报告标题 |
| **Long-form Reading** | `15.5px` | `400` | `1.85–1.9` | 文章阅读抽屉、报告正文预览（支持切换宋体 / 无衬线） |
| **Body / UI Default** | `14px` | `400/500` | `1.6` | 全局默认正文、输入框、按钮、表格内容、Agent 对话气泡 |
| **Secondary / Meta** | `13px` | `500/600` | `1.5` | 摘要副文本、筛选标签、工具调用步骤描述、表单 Label |
| **Caption / Badge** | `12px` | `600` | `1.4` | 状态徽标、表头、分组标题、时间刻度（**全站字号下限**） |

- **全局界面字体栈**：`-apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", "Noto Sans SC", "Microsoft YaHei", "Inter", system-ui, sans-serif`
- **阅读器可选衬线栈**：`"Songti SC", "Noto Serif SC", Georgia, serif`
- **代码/技术标识字体栈**：`ui-monospace, "SF Mono", "JetBrains Mono", Menlo, Consolas, monospace`

### 2.4 图标系统规范
彻底移除导航与操作按钮中的 Unicode 符号（`⌁ ✣ ◫ ⌇ ◩ ✦ ⚙ ⌕`），统一封装零外部依赖的 `components/ui/Icons.tsx`（Lucide 风格线性 SVG，统一 `viewBox="0 0 24 24"`、`strokeWidth={1.8}`、默认 `16×16px` / 导航 `17×17px`），避免引入额外包体积且保证跨 macOS / Windows 像素级对齐。

---

## 3. 前端代码架构与公共组件拆解

当前 `apps/web/app/globals.css` 为 583 行单行压缩式样式表，7 个视图组件彼此孤立且重复实现抽屉、下载与提示条。重构后按**样式分层 + UI 基础原语 + 业务共享模块 + 7 大视图**清晰解耦：

```text
apps/web/app/
├── layout.tsx                          # 根布局，挂载全局 AppProviders（Toast + Confirm + GlobalOverlays）
├── page.tsx                            # 入口路由外壳，渲染 AppShell + 当前路由视图
├── styles/
│   ├── tokens.css                      # 设计 Token 变量
│   ├── base.css                        # Reset、排版、按钮、表单、卡片、徽标等通用类
│   ├── shell.css                       # 侧边栏、56px 顶栏、健康浮层、命令面板
│   ├── overlays.css                    # Drawer、Modal、ConfirmDialog、Toast
│   └── views.css                       # 7 大业务视图专属布局样式
├── lib/
│   ├── api.ts                          # 保留既有 api()、streamApi()、formatDate()、relativeTime()
│   ├── types.ts                        # 补齐 ReportVersion、ReportDelivery、DashboardGroupActivity 等类型
│   └── markdown.ts                     # 报告摘要提取、安全文件名下载、剪贴板复制等共享工具
├── components/
│   ├── ui/                             # 无业务耦合的基础原语
│   │   ├── Icons.tsx                   # 统一内联 SVG 图标集
│   │   ├── ToastProvider.tsx           # 右上角非侵入式浮动提示（替代引起跳动的顶部 notice）
│   │   ├── ConfirmDialog.tsx           # 自定义危险确认弹窗（全面替代 window.confirm）
│   │   ├── Modal.tsx                   # 通用居中模态框（支持 Esc / 点击遮罩关闭）
│   │   └── Drawer.tsx                  # 通用右侧滑出抽屉（支持标准/窄版/全屏切换）
│   ├── layout/                         # 全局壳层
│   │   ├── AppShell.tsx                # 左导航 + 顶栏 + 主滚动区 + 全局浮层编排
│   │   ├── Sidebar.tsx                 # 可折叠分组导航（持久化折叠状态至 localStorage）
│   │   ├── Topbar.tsx                  # 56px 顶栏：页面标题 + ⌘K 触发器 + 健康胶囊 + 快捷导入
│   │   ├── SystemHealthPopover.tsx     # 实时聚合 Mp2RSS / LLM / 投递三项配置与异常状态
│   │   └── CommandPalette.tsx          # 全局 ⌘K 快捷搜索（路由跳转 / 快捷操作 / 文章与报告检索）
│   ├── shared/                         # 跨页面复用的核心业务抽屉
│   │   ├── ArticleReaderDrawer.tsx     # 全站统一文章阅读抽屉（总览 / 资料库 / 时间线共用）
│   │   ├── BatchImportDrawer.tsx       # 批量导入 URL 抽屉（顶栏 / 总览 / 资料库共用）
│   │   ├── ReportDetailDrawer.tsx      # 报告阅读/在线编辑/版本追溯/一键投递抽屉
│   │   └── SendReportModal.tsx         # 报告手动投递与失败补发弹窗
│   └── views/                          # 重构后的 7 大页面组件
│       ├── DashboardView.tsx
│       ├── AgentView.tsx
│       ├── SourcesView.tsx
│       ├── ArticlesView.tsx
│       ├── TimelineView.tsx
│       ├── ReportsView.tsx
│       └── SettingsView.tsx
```

### 跨页面上下文传递规范
通过 URL Query 参数 + 轻量全局回调（由 `AppShell` 注入）实现页面无缝串联，避免状态割裂：

| 跨页跳转链路 | 传递机制 | 目标页行为 |
| :--- | :--- | :--- |
| 任意页面点击文章（总览/资料库/时间线） | 调用 `openArticleReader(docId, siblingIds?)` | 当前页直接滑出 `ArticleReaderDrawer`，支持上下篇连续阅读，不丢失列表滚动位置。 |
| 任意文章/时间线点击「交给 AI 分析」 | `router.push("/agent")` + `pendingAgentPrompt` Context | 进入智能助手并自动预填带文章/公众号上下文的 Prompt（聚焦输入框，由用户确认或补充后发送）。 |
| 总览分组活跃度 / 公众号「收录文章数」点击 | `router.push("/articles?group=...&source=...")` | 自动初始化文章资料库对应筛选条件并立即查询。 |
| 报告中心详情点击「在助手中精修」 | `router.push("/agent?report=<id>")` | 打开智能助手并在右侧报告画布直接展开对应报告预览。 |

---

## 4. 七大核心页面详细重构规格

### 4.1 情报总览 (`/dashboard`)
- **布局重构**：
  1. **紧凑简报头（替换旧 230px 宣传横幅）**：单行标题 + 动态副标题（汇总近 24h 新增篇数与活跃分组）+ 右侧双 CTA（次按钮「＋ 批量导入文章」唤起 `BatchImportDrawer`；主按钮「发起 AI 专题分析」跳转 `/agent`）。
  2. **动态条件提醒条**：
     - 当 `alerts.length > 0`：展示琥珀色限流/异常提醒条，列出具体来源与状态，提供「查看处理 →」跳转 `/sources` 与可关闭按钮。
     - 当首次冷启动（`source_count === 0` 或未配置 Mp2RSS/LLM）：动态展示「3 步快速启航引导条」（配置密钥 → 添加订阅 → 导入/同步文章），消除旧版点击「生成报告」直接报错的冷启动死胡同。
  3. **4 张可下钻 KPI 卡片（去除无意义 `stat-orbit` 圆环）**：
     - 监控公众号（总数 + 自动启用徽标 + 分组数）→ 点击跳转 `/sources`
     - 沉淀文章总量（总量 + `24h +N` 徽标 + AI 摘要覆盖率）→ 点击跳转 `/articles`
     - 本月生成报告（数量 + 运行中计划数 + 日/周/月报构成）→ 点击跳转 `/reports`
     - 数据源健康度（正常占比 / 异常数）→ 点击跳转 `/sources`
  4. **双栏工作区（`1.15fr : 0.95fr`）**：
     - 左上：**近 7 日文章发现趋势图**（带清晰横网格线、峰值深色高亮柱、悬停 Tooltip 显示具体日期与篇数、支持点击柱体下钻资料库）。
     - 左下：**研究分组近 7 日活跃度**（横向进度条展示各分组近 7 日文章数，点击任意分组直达 `/articles?group=<id>`）。
     - 右侧：**最新入库情报流**（展示最近 5–6 篇入库文章，带分组彩色标签、来源、时间、标题、2 行 AI 摘要预览；整行点击唤起 `ArticleReaderDrawer`，内嵌「交给 AI 分析」快捷按钮）。

### 4.2 智能报告助手 (`/agent`)
- **桌面端三栏工作台**：
  - 视口锁定高度 `calc(100vh - 56px)`，三栏独立滚动：`左侧会话列表 (220px–320px 可拖拽调宽)` + `中间对话流 (minmax(420px, 1fr))` + `右侧报告画布 (开关展开，minmax(440px, 0.95fr))`。
- **关键升级项**：
  1. **左侧会话列表**：按时间分组（今天 / 近 7 天 / 更早），标题 `13.5px` + 摘要 `12px`，明确展示「含报告」翡翠绿小标，悬浮显示删除图标（触发 `ConfirmDialog`）。
  2. **中间对话区头部 + 分析范围选择器**：
     - 顶部清晰展示当前会话标题、当前模型徽标及显式的「展开 / 收起报告预览」开关按钮。
     - 新增紧凑 **分析范围上下文条**（分组下拉 + 时间窗口下拉：`不限 / 近 24 小时 / 近 7 天 / 近 30 天`）：当用户选择了非默认范围时，发送消息时在前端自动将其清晰前置到用户指令中（无需改动后端 Agent 接口协议，即可让 LLM 精准约束工具检索参数）。
  3. **消息气泡与流式过程卡片**：
     - 气泡正文字号由 `10px` 提升至 `14px`（行高 `1.7`），Markdown 表格、引用块、列表间距清晰。
     - **思考与工具调用折叠卡**（`AgentProcessDetails` / `LiveAgentMessage`）：标题单行化不折行，每个工具调用以清晰卡片展示状态图标、中文动作名、工具标识 `code` 胶囊及可读参数/结果摘要（字号 `12.5px–13px`）。
     - 完整保留现有 `streamApi` NDJSON 流式推送、复制消息、末尾用户消息重试与在线修改重跑能力。
  4. **右侧联动报告画布（升级为读写一体）**：
     - 复用 `ReportDetailDrawer` 同源内核：支持 **阅读 / 在线编辑** Tab 切换（调用 `PATCH /v1/reports/:id` 保存为新版本）、版本切换（`GET /v1/reports/:id/versions`）、一键复制 Markdown、下载 `.md` 以及一键投递（`POST /v1/reports/:id/send`）。
     - AI 生成或修订报告后自动高亮/同步刷新右侧画布内容。

### 4.3 公众号订阅管理 (`/sources`)
- **高频内容上移**：将旧版常驻顶部的「添加订阅表单」收拢为页面右上角主按钮 **「＋ 添加公众号订阅」**（点击弹出 `Modal`，包含文章 URL 输入、归属分组、同步频率与清晰提示说明），次按钮为 **「同步远端订阅」**。
- **可交互分组治理**：
  - 顶部分组胶囊条升级为**可点击筛选器**（`全部来源` + 各研究分组及数量），点击实时过滤下方来源表。
  - 右侧新增 **「管理分组」** 按钮（弹窗支持：新增分组 + 预设色板选色、行内重命名/改色调用 `PATCH /v1/groups/:id`、删除分组调用 `DELETE /v1/groups/:id`）。
- **来源数据表升级**：
  - 表格顶部集成搜索框 + 自动同步启用统计。
  - 公众号列：首字彩色圆角头像 + 名称 + `Mp2RSS / 手动` 徽标；当来源存在 `last_error`（限流/异常）时，在名称下方直接用 `12px` 琥珀/砖红小字显式展示错误摘要，不再藏在 `title` 属性里。
  - 收录文章数列：改为可点击数字链接，直达 `/articles?source=<id>`。
  - 状态列：点击徽标仍可快捷暂停/恢复自动同步，悬浮显示清晰操作提示。
  - 操作列：将旧版隐晦伪装的 `<select>` 历史同步改为明确的 **「回补」按钮**（弹出清晰选择「近 7 天 / 近 30 天」的小弹窗），搭配「同步」「时间线」与红色删除图标（走 `ConfirmDialog`，明确告知同步取消 Mp2RSS 订阅及删除文章篇数）。

### 4.4 文章资料库 (`/articles`)
- **批量导入收敛**：旧版占屏 200px+ 的批量 URL 表单移入 `BatchImportDrawer`（由页面主按钮「＋ 批量导入文章」及顶栏「快捷导入」共用），保留最多 50 篇提示、失败 URL 自动保留重试与逐条导入结果明细展示。
- **5 维组合筛选栏**（全面释放 `GET /v1/documents` 能力）：
  - 关键词搜索（标题/正文/公众号）+ 分组筛选 + **公众号筛选 (`source_id`)** + **时间范围 (`全部 / 近 24h / 近 7 天 / 近 30 天`，自动换算 `published_after`)** + **AI 摘要状态 (`全部 / 已生成 / 待生成 / 失败`)**；支持一键清空筛选条件。
- **文章卡片与统一阅读抽屉**：
  - 卡片字号全面放大（标题 `16.5px`、摘要 `13.5px`），左侧 `4px` 分组色条，底部操作区提供 **「交给 AI 分析」**、**「阅读全文」** 与删除图标。
  - 点击卡片打开共享的 `ArticleReaderDrawer`（`860px` 宽右侧抽屉，支持一键切换全屏沉浸模式）：
    - 顶栏集成：分组与来源信息、`Markdown / 原文排版` 分段切换（保留 `iframe srcDoc` 与严格 CSP 沙箱安全配置）、`宋体 / 无衬线` 字体切换、字号微调、「交给 AI 分析」、全屏切换与关闭（`Esc`）。
    - 正文上方置顶 **AI 核心摘要卡片**（带模型名称与一键复制按钮）。
    - 底部提供「← 上一篇 / 下一篇 →」连续翻阅与「打开微信原文 ↗」。

### 4.5 公众号时间线 (`/timeline`)
- **保持独立一级菜单**，强化「单号纵深追踪」定位：
  - 页面头部提供「立即同步（当前号）」与 **「AI 总结近期脉络」**（携带该公众号名称跳转 `/agent`）。
  - 顶部来源选择器升级为 **横向快切胶囊条 + 更多来源下拉**（高频订阅号一键点选，避免每次打开下拉框翻找）。
  - 时间轴流保留按日分组的纵轴结构，视觉更轻盈（左侧日期 `14px` 加粗 + 右侧 `2px` 细轨道与圆点节点）。
  - **关键体验修复**：点击任意时间线卡片直接唤起站内 `ArticleReaderDrawer` 阅读完整 Markdown/原文，卡片底部同时提供「深入分析」与「原文 ↗」。

### 4.6 报告中心 (`/reports`)
- **结构清晰化**：
  - 页头右置双按钮：「＋ 新建定时计划」与「立即生成报告」。
  - **立即生成报告弹窗**：彻底告别旧版 `groupIds: []` 硬编码，支持选择周期（日报/周报/月报）并勾选目标研究分组，支持可选勾选「生成后立即投递」。
  - 页面主体采用 **「报告归档」与「定时推送计划」双 Tab 切换**，消除上下长页堆叠干扰。
- **报告归档 Tab**：
  - 顶部提供周期快捷筛选（全部 / 日报 / 周报 / 月报）。
  - **全新报告卡片（彻底废弃假 3 条占位灰线）**：顶栏展示周期徽标 + 版本号 + **中文化状态徽标**（`completed → 已生成`、`delivered/sent → 已投递`、`delivery_failed → 投递失败`、`failed → 生成失败`）；中间展示标题与从 `content_markdown` 自动提取的 **3 行真实核心摘要**；底部展示引用篇数/来源数/时间与快捷「投递 / 补发」「下载 `.md`」操作。
  - **报告详情抽屉 (`ReportDetailDrawer`)**：
    - `阅读预览 / 在线编辑` 切换（调用 `PATCH /v1/reports/:id` 并记录新版本）；
    - **历史版本下拉**（调用 `GET /v1/reports/:id/versions`，支持回看历史版本正文与修改说明）；
    - **投递记录展示 + 一键投递/补发**（调用 `POST /v1/reports/:id/send`，可选邮箱/Webhook 及自定义收件人）；
    - **在助手中精修**（跳 `/agent?report=<id>`）、下载 `.md`、安全删除（`ConfirmDialog`）。
- **定时推送计划 Tab**：
  - 每条计划清晰展示周期图标、名称、覆盖分组标签、执行频次与渠道、上次执行时间，并补齐 **「编辑」**（复用新建弹窗回填调用 `PATCH /v1/report-schedules/:id`）、**「删除」**（调用 `DELETE /v1/report-schedules/:id`）与启用开关。

### 4.7 系统配置 (`/settings`)
- **顶部连通性总览条**：3 张状态卡一目了然展示 Mp2RSS、大语言模型、邮件 & Webhook 的当前配置/测试状态。
- **卡片表单体验升级**：
  - 敏感密钥输入框统一增加「明文显隐切换（眼标）」按钮，保留「留空则保持当前加密密钥不变」机制与 `已配置` 绿标。
  - 大语言模型卡片增加 **常用服务商快捷预设胶囊**（DeepSeek / OpenAI / 通义千问，一键填入推荐 Base URL 与模型名）。
  - 点击「测试连接」后，在卡片内部就地呈现状态徽标与具体返回消息/响应耗时，不再通过顶部跳动横幅提示。

---

## 5. 后端最小增量接口清单

本次重构约 **95% 能力零后端改动**即可直接对接现有 API；为使总览与资料库数据完全真实驱动，建议同步实施以下 **2 项极小、100% 向后兼容的查询增强**（零数据库 Schema 变更，完全兼容存量库）：

| 编号 | 接口与文件 | 增量改动内容 | 兼容性 |
| :--- | :--- | :--- | :--- |
| **API-1** | `GET /v1/dashboard`<br/>[dashboard.service.ts](../../apps/api/src/dashboard/dashboard.service.ts) | 1. `summary` 补充 `total_source_count`、`summary_ready_count`、`active_schedule_count`；<br/>2. `recentDocuments` SQL 补充返回 `d.source_id, d.summary, d.summary_status, d.summary_model`；<br/>3. 顶层补充 `groupActivity`: 近 7 日按分组统计的文章数 `Array<{ id, name, color, count }>`。 | 纯增量字段，旧客户端完全兼容 |
| **API-2** | `GET /v1/documents`<br/>[documents.dto.ts](../../apps/api/src/documents/documents.dto.ts) & [documents.service.ts](../../apps/api/src/documents/documents.service.ts) | `ListDocumentsDto` 新增可选参数 `summary_status?: "pending" \| "ready" \| "failed"`，在 `DocumentsService.list()` 中追加 `AND d.summary_status = $n` 过滤条件。 | 可选参数，不传时行为与现网一致 |

> [!NOTE]
> **系统健康浮层数据源策略**：顶栏健康胶囊无需新增高频探测接口（避免页面每次刷新触发外部 Mp2RSS / LLM 请求消耗额度）。默认并行读取 `/v1/dashboard`（数据源异常数）与 `/v1/settings/{mp2rss,llm,delivery}`（已配置布尔态）聚合显示状态；仅在用户主动点击「刷新检测」或系统配置页「测试连接」时触发实测。

---

## 6. 分阶段实施路线与提交规划

严格遵循 [CONTRIBUTING.md](../../CONTRIBUTING.md) 提交规范（`<type>(<scope>): <中文简述>`，单一职责提交），分 5 个阶段循序落地，每阶段均可独立构建、通过 `npm run typecheck` 并验收：

### Phase 1：后端轻量增强与全局设计基座（预计 2 个 Commit）
1. `feat(api): 扩展总览指标与文章摘要状态筛选参数`
   - 落地 API-1（`dashboard.service.ts`）与 API-2（`documents.dto.ts` / `documents.service.ts`），补充对应单元测试并通过 `npm test`。
2. `feat(web): 搭建重构版设计系统、图标库与桌面端应用壳层`
   - 更新 `public/wec-work-mark.svg`；
   - 建立 `styles/{tokens,base,shell,overlays,views}.css` 与 `lib/markdown.ts`、扩展 `lib/types.ts`；
   - 实现 `components/ui/`（`Icons`、`ToastProvider`、`ConfirmDialog`、`Modal`、`Drawer`）及 `components/layout/`（`AppShell`、`Sidebar`、`Topbar`、`SystemHealthPopover`）。

### Phase 2：全局复用抽屉与内容消费主链路重构（预计 2 个 Commit）
3. `feat(web): 抽离全站文章阅读抽屉与批量导入抽屉`
   - 实现 `ArticleReaderDrawer`（保留原文 iframe CSP 沙箱 + Markdown + 字体切换 + AI 摘要 + 上下篇 + 交给 AI 分析）与 `BatchImportDrawer`。
4. `refactor(web): 重构情报总览、文章资料库与公众号时间线界面`
   - 重构 `DashboardView`、`ArticlesView`、`TimelineView`，接通 5 维筛选、分组下钻与全站统一阅读体验。

### Phase 3：智能报告助手三栏工作台重构（预计 1 个 Commit）
5. `refactor(web): 重构智能报告助手三栏工作台与联动报告画布`
   - 重构 `AgentView`，增加分析范围上下文栏、升级工具调用卡片与 14px 气泡排版，接入右侧可阅读/可编辑/可切版本/可投递的报告画布，保留完整流式交互、复制/重试/修改逻辑。

### Phase 4：资产治理与系统配置能力释放（预计 2 个 Commit）
6. `refactor(web): 重构公众号订阅管理并开放分组编辑与历史回补弹窗`
   - 重构 `SourcesView`，分组胶囊改为交互式筛选、增加分组管理弹窗（改色/编辑/删除）、添加订阅弹窗、历史回补弹窗与自定义删除确认。
7. `refactor(web): 重构报告中心与系统配置页并开放报告编辑、版本与投递能力`
   - 实现 `ReportDetailDrawer` 与 `SendReportModal`，重构 `ReportsView`（双 Tab、真实摘要卡片、中文状态、选分组生成、计划编辑与删除）及 `SettingsView`（连通总览、预设填充、密码切换、就地测试反馈）。

### Phase 5：全局命令面板与回归验收（预计 1 个 Commit）
8. `feat(web): 新增全局 ⌘K 命令面板并完成桌面端视觉与功能验收`
   - 实现 `CommandPalette`（支持 `⌘K` / `Ctrl+K` 唤起，聚合页面跳转、快捷操作及文章/报告实时搜索）；
   - 清理 `globals.css` 遗留无效规则，执行 `npm run typecheck`、`npm test`、`npm run build` 及全路由桌面端走查。

---

## 7. 回归验收清单与风险控制

### 7.1 必须零回归的核心功能
- [ ] **文章原文安全隔离**：`ArticleReaderDrawer` 的原文排版模式严格保留 `<iframe sandbox="allow-popups allow-popups-to-escape-sandbox" referrerPolicy="no-referrer">` 与原 `Content-Security-Policy` 元标签。
- [ ] **Agent 流式稳定性**：NDJSON 流式事件（`status` / `assistant_start` / `assistant_delta` / `assistant_reasoning_delta` / `tool_start` / `tool_result` / `done` / `error`）及编辑/重试消息回卷逻辑完全无回归。
- [ ] **密钥安全策略**：设置页密钥输入框留空提交时不覆盖后端已有加密值，且浏览器端绝不回显明文密钥。
- [ ] **批量导入失败重试**：部分 URL 导入失败时，失败链接仍自动保留在输入框中便于用户一键重试。
- [ ] **删除防误触**：删除公众号、文章、报告、定时计划、分组全部使用 `ConfirmDialog` 并清晰展示级联影响（如取消 Mp2RSS 订阅、永久删除文章篇数）。

### 7.2 桌面端视觉验收标准
- [ ] 在 `1280×800`、`1440×900`、`1920×1080` 三个桌面视口下检查全部 7 个页面：无非预期横向滚动条、无文字重叠截断、无图片或 SVG 比例失真。
- [ ] 全站任意元素计算字号均 `≥ 12px`；中文正文、对话、报告正文阅读清晰舒适。
- [ ] 交互操作触发 Toast 提示时，页面主体内容零布局抖动（CLS = 0）。
- [ ] 提交前通过 `npm run typecheck`、`npm test` 及 `npm run build`（验证 Next.js 16 standalone 构建正常）。
