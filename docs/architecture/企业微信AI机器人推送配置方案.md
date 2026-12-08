# 企业微信 AI 机器人推送配置方案

本文档说明市场情报助手中「**企业微信 AI 机器人（私聊推送）**」的整体技术方案、操作配置流程、接口契约、关键实现决策与排障指南。该通道与 **SMTP 邮件**、**自定义 Webhook** 在「系统配置 → 报告投递通道」中以三张独立卡片并行呈现，配置按工作空间（Tenant）隔离并使用 AES-256-GCM 加密存储。

---

## 1. 方案概述与核心优势

相比传统企业微信「群机器人 Webhook」（只能发群、不能发个人）和「自建应用 API」（需要企微管理员审批与公网固定 IP 白名单），本方案基于企业微信开放的 **AI 智能机器人扫码注册 + WebSocket 出站长连接协议**实现个人私聊直达：

| 对比维度 | 企业微信 AI 机器人（本方案） | 群机器人 Webhook | 企微自建应用 API |
| --- | --- | --- | --- |
| 推送对象 | **个人私聊直达**（也支持多 UserID） | 仅限绑定群聊 | 个人 / 部门 |
| 管理员权限 | **不需要**（员工扫码即可自建） | 不需要 | 需要后台管理员 |
| 公网域名 / IP 白名单 | **不需要**（服务端出站 WebSocket） | 不需要 | 必须配置企业可信 IP |
| 配置方式 | **企业微信扫码一键绑定 + 后台静默激活** | 手动建群并复制 URL | 手动复制 CorpID / AgentId / Secret |
| 超长研报处理 | **默认以 `.md` 文档附件直达（不刷屏、无截断）；也支持切换文本展开** | 超过 4096 字节直接报错 | 需自行拆分 |
| 运行依赖 | **零外部二进制依赖**（基于 Node.js `ws` 客户端） | 无 | 无 |

---

## 2. 端到端工作原理

### 2.1 扫码绑定与后台静默激活全链路

```text
前端「报告投递通道」               NestJS 后端 (TenantsController / WeComBotService)        企业微信官方接口 / 网关
       │                                              │                                             │
       ├─ POST .../wecom/qrcode/generate ────────────▶├─ GET /ai/qc/generate?plat=N ───────────────▶│
       │◀── { scode, authUrl } ───────────────────────┤◀── { data: { scode, auth_url } } ───────────┤
       │  (QRCodeSVG 216×216 渲染二维码)               │                                             │
       │                                              │                                             │
       ├─ 每 2 秒 POST .../wecom/qrcode/poll ────────▶├─ GET /ai/qc/query_result?scode ────────────▶│
       │                                              │◀── { status: "success",                     │
       │                                              │      bot_info: { botid, secret } }          │
       │                                              │  1) AES-256-GCM 加密写入 tenant_settings     │
       │                                              │     (不向浏览器回传明文 secret)              │
       │                                              │  2) 后台启动 5 分钟静默 WS 监听 (30s 心跳)   │
       │◀── { status, botId, delivery, activation } ──┤                                             │
       │                                              │                                             │
       │  [用户点开企微机器人窗口]                      │◀── aibot_event_callback (enter_chat) ───────┤
       │                                              ├─── aibot_respond_welcome_msg (引导发送“1”) ▶│
       │                                              │    (继续监听，不提前标记就绪)                │
       │                                              │                                             │
       │  [用户在企微向机器人发送“1”]                  │◀── aibot_msg_callback (from.userid) ────────┤
       │                                              ├─── aibot_respond_msg (✅ 激活成功) ─────────▶│
       │                                              │    合并写入 wecomDefaultChatId 并优雅关闭 WS │
       ├─ 每 2 秒 GET .../wecom/activation ──────────▶│                                             │
       │◀── { activation: captured, delivery } ───────┤                                             │
       │  (页面自动刷新为「已就绪」)                    │                                             │
```

- **二维码生成接口**：`GET https://work.weixin.qq.com/ai/qc/generate?source=market_analyst&plat={1|2|3}`（`darwin=1`、`win32=2`、`linux=3`）。
- **扫码状态轮询接口**：`GET https://work.weixin.qq.com/ai/qc/query_result?scode={scode}`。
- **安全边界**：扫码成功后，后端直接将 `wecomBotId` 与 `wecomBotSecret` 加密写入 `tenant_settings`（key=`delivery`），前端只接收脱敏视图（`hasWecomBotSecret: true`），**绝不向前端暴露明文 Secret**。

### 2.2 WebSocket 认证、静默激活与主动推送协议

扫码注册接口只返回机器人的 `botid` 与 `secret`，不返回个人 `userid`。系统通过 `wss://openws.work.weixin.qq.com` 完成认证、接收人捕获、互动权限开通与研报主动推送：

1. **认证帧（`aibot_subscribe`）**：
   ```json
   {
     "cmd": "aibot_subscribe",
     "headers": { "req_id": "aibot_subscribe_<ts>_<rand>" },
     "body": { "bot_id": "<wecomBotId>", "secret": "<wecomBotSecret>" }
   }
   ```
   等待服务端回包 `errcode === 0`。

2. **后台静默激活与防 `846607` 假就绪把关（模仿 `wec-work`）**：
   - 扫码成功后若当前工作空间尚未绑定接收人（或更换了新机器人），后端立即在后台非阻塞启动最长 **5 分钟** 的静默 WebSocket 监听会话，认证后每 **30 秒** 发送 `{"cmd":"ping"}` 心跳保活，应用关闭时通过 `OnModuleDestroy` 自动清理。
   - **仅打开窗口（`enter_chat`）不会提前标记为就绪**：因为企业微信规定用户必须向机器人发过消息才会开通 `aibot_send_msg` 主动推送权限（仅扫码或仅打开窗口后续发报会报 `846607`）。因此收到 `enter_chat` 时，机器人仅回复引导语（提醒用户发送“1”）并继续保持监听。
   - **收到用户真实消息（`aibot_msg_callback`）才完成激活**：提取 `body.from.userid`，通过 `aibot_respond_msg` 回复「✅ 激活成功！」确认消息，合并保存至 `wecomDefaultChatId`（自动去重），等待确认回执（最多 1.5s）后优雅关闭 WS。
   - **页面刷新无缝衔接**：前端在「已绑定 Bot 但未有接收人」状态下加载时，会自动查询 `GET .../wecom/activation`；若后台已在监听则自动续接轮询，若已超时则展示「继续等待激活」，若处于 `idle` 则自动静默拉起监听。
   - **单连接防冲突保护**：企业微信对同一 `bot_id` 仅允许一条活跃 WebSocket 连接。当用户发送测试消息、触发研报推送、手动保存接收人、重新扫码或解绑机器人时，服务端都会先释放同 `bot_id` / 同租户的后台监听连接，杜绝互踢断连。

3. **主动私聊推送研报（默认 `.md` 文档附件，支持切换 Markdown 展开）**：
   - **默认模式（`wecomSendMode = "file"`，推荐，AI 独立导读 + 文档不刷屏）**：
     - **导读与正文解耦**：在 `reports` 表新增幂等独立字段 `summary_markdown TEXT`（不写进研报正文）。每次生成/保存/编辑研报时由 `LlmService.generateReportSummary` 自动提炼 3 条完整中文核心导读存入该字段；对于历史无导读的报告，首次投递企业微信时自动按需调用 AI 生成并缓存回写 `reports.summary_markdown`，彻底摒弃脆弱的正则截断逻辑。
     - 通过同一条已认证 WebSocket 连接先完成三步临时素材上传，再依次发送「AI 导读卡片 + 完整 `.md` 附件」：
     1. `aibot_upload_media_init`（传入 `type: "file"`、`filename`、`total_size`、`total_chunks`、`md5`）→ 获取 `upload_id`；
     2. `aibot_upload_media_chunk`（按 512KB 分片上传 `base64_data`，支持失败重试）；
     3. `aibot_upload_media_finish`（传入 `upload_id`）→ 获取 `media_id`；
     4. `aibot_send_msg`（`msgtype: "markdown"`）：先发精炼的 **标题 + 类型/来源覆盖统计 + AI 独立导读**；
     5. 间隔 `500ms` 后再发 `aibot_send_msg`（`msgtype: "file"`）附上完整 `.md` 文件：
        ```json
        {
          "cmd": "aibot_send_msg",
          "headers": { "req_id": "aibot_send_msg_<ts>_<rand>" },
          "body": {
            "chatid": "<企业微信 userid>",
            "msgtype": "file",
            "file": { "media_id": "<media_id>" }
          }
        }
        ```
     文件名自动过滤 `manual:*` 等内部去重键并清洗非法路径字符，优先呈现干净的报告标题（如 `2026年12月 通用行业月报.md`），在企业微信手机端和电脑端点击即可预览排版、转发或收藏。同时这份 `summary_markdown` 在报告中心列表卡片、报告详情阅读/编辑态与 Webhook 推送中全站复用。
   - **文本展开模式（`wecomSendMode = "markdown"`）**：直接在对话窗口以 `msgtype: "markdown"` 展开展示（企微单条上限 20,480 UTF-8 字节，系统阈值 `19,000` 字节，超限自动按段落以 `2.6s` 间隔分段发送）。
   - **按需短连与按 `bot_id` 串行队列**：服务端按 `bot_id` 维护内存串行队列，投递时按需建连、等待每条消息的 `errcode === 0` 回执，发送完毕立即优雅断开，不空耗常驻连接。
   - **WebSocket 客户端选型说明**：后端显式使用 `ws` 包的具名导出 `import { WebSocket as WsClient } from "ws"`（`handshakeTimeout: 12000`），而**不使用 Node.js 内置的 `globalThis.WebSocket`（undici）**——实测 Node.js 内置 undici 客户端在连接企微 `Wwebsvr` 网关时会在 HTTP 101 握手响应校验阶段触发 `failWebsocketConnection` / `close 1006`，改用标准 `ws` 后稳定握手成功。

---

## 3. 用户配置操作指南

在 **系统配置 → 报告投递通道** 页面顶部提供三通道状态总览导航（**1. 企业微信** / **2. 邮件（SMTP）** / **3. Webhook**），下方为三张独立配置卡片。

### 方式 A：快捷配置（扫码一键绑定，推荐）

1. 进入 **系统配置 → 报告投递通道**，定位到 **方式一：企业微信 AI 机器人（私聊推送）**。
2. 在「**快捷配置（扫码）**」标签页点击 **「生成企业微信绑定二维码」**（以 `216×216px` 清晰展示）。
3. 打开企业微信「扫一扫」，在手机端确认创建/绑定 AI 机器人。
4. 页面自动检测到扫码成功，加密保存 `Bot ID` 与 `Secret`，并自动展示 **「最后一步：请在企业微信向机器人发送“1”完成激活」** 提示卡（带脉冲呼吸点，后端已自动开始 5 分钟静默监听）。
5. 在企业微信「通讯录 → 智能机器人」中打开刚创建的机器人，**向机器人发送“1”**：
   - 打开窗口时机器人会自动弹出引导消息提醒您发送“1”（仅打开窗口不发消息无法开通企微主动推送权限）；
   - 发送“1”后，机器人立即回复「✅ 激活成功！」，本系统页面在 2 秒内自动填入您的真实 `UserID` 并切换为绿色 **「已就绪」** 状态。
   - 若 5 分钟内未发送消息导致静默监听暂停，点击 **「继续等待激活」** 即可续开；若已就绪后想再追加其他同事接收，可点击 **「通过企微对话自动追加接收人」** 或直接在输入框以逗号分隔追加（每位新接收人均需先向该机器人发送“1”）。
6. 点击 **「发送测试消息」**，企业微信私聊窗口立即收到连通性测试消息，即表示配置就绪。

### 方式 B：手动填写已有智能机器人

若您已在企业微信客户端手动创建过「API 模式 + 长连接」智能机器人：

1. 切换到 **「手动填写」** 标签页，填入 **Bot ID** 与 **机器人 Secret**。
2. 接收人配置二选一：
   - **留空默认私聊接收人**后点击页面底部 **「保存投递配置」**：后端保存凭据后会自动开启 5 分钟后台静默监听，随后在企业微信向机器人发送“1”即可自动填入并激活。
   - **手动填写接收人 UserID**（或点击 **「填入我的工号」**）并点击 **「保存投递配置」**：保存前请务必确认该接收人已在企业微信里向该机器人发送过“1”，否则点击「发送测试消息」或后续定时推报会触发 `846607` 拦截。
3. 点击 **「发送测试消息」** 验证连通。

### 在报告中心使用企业微信投递

- **手动投递 / 补发**：打开任意报告 → 点击「投递」→ 默认已勾选 **企业微信（私聊）**。接收人输入框留空时默认发给投递配置中的接收人，也可临时指定其他 `UserID`（支持逗号/分号/竖线/换行分隔）。
- **定时推送计划 / 报告方案**：新建或编辑定时推送计划时默认勾选 **企业微信（私聊）**；支持与 SMTP 邮件、Webhook 同时勾选，系统会自动按是否包含 `@` 将邮箱与企业微信 `UserID` 精准分流投递。
- **投递记录追溯**：每次推送结果（渠道 `wecom`、接收人 `userid`、送达状态或失败原因）均记录在 `report_deliveries` 表，可在报告详情抽屉中查看。

---

## 4. 后端接口与代码索引

所有配置接口均受租户上下文与 `settings:manage` 权限保护，复用现有加密表 `tenant_settings`（key=`delivery`），**无需数据库迁移**：

| 方法与路径 | 说明 |
| --- | --- |
| `GET /v1/tenants/current/settings/delivery` | 获取当前工作空间脱敏投递配置（含 `wecomBotId`、`hasWecomBotSecret`、`wecomDefaultChatId`） |
| `PUT /v1/tenants/current/settings/delivery` | 保存/更新投递配置（空 `wecomBotSecret` 保持原密文；若填了 `wecomDefaultChatId` 自动停止监听；若配了 Bot 但未填接收人自动启动静默监听） |
| `POST /v1/tenants/current/settings/delivery/wecom/qrcode/generate` | 代理请求企微扫码注册接口，返回 `{ scode, authUrl }` |
| `POST /v1/tenants/current/settings/delivery/wecom/qrcode/poll` | 轮询扫码状态；成功后后端直接加密落库，若未设接收人或更换了 Bot 则自动拉起 5 分钟后台静默激活监听，返回 `{ status, botId, delivery, activation }` |
| `GET /v1/tenants/current/settings/delivery/wecom/activation` | 查询当前工作空间后台静默激活状态（`idle / listening / captured / timeout / error`）与最新脱敏 `delivery` |
| `POST /v1/tenants/current/settings/delivery/wecom/capture-recipient` | 非阻塞启动/重启 5 分钟后台静默监听（用于超时续开或通过企微对话追加新接收人） |
| `POST /v1/tenants/current/settings/delivery/wecom/test` | 向指定或默认接收人发送一条测试 Markdown 消息（发送前自动释放同 `bot_id` 后台监听） |
| `DELETE /v1/tenants/current/settings/delivery/wecom` | 停止后台监听并解绑当前工作空间的企业微信机器人，清空相关凭据与默认接收人 |

### 关键源码位置

- 后端企微扫码、静默激活监听与 `ws` 推送服务：[apps/api/src/settings/wecom-bot.service.ts](../../apps/api/src/settings/wecom-bot.service.ts)
- 后端投递配置类型、DTO 与加密存储：[apps/api/src/settings/settings.types.ts](../../apps/api/src/settings/settings.types.ts)、[apps/api/src/settings/settings.dto.ts](../../apps/api/src/settings/settings.dto.ts)、[apps/api/src/settings/settings.service.ts](../../apps/api/src/settings/settings.service.ts)
- 后端租户路由入口：[apps/api/src/tenants/tenants.controller.ts](../../apps/api/src/tenants/tenants.controller.ts)
- 后端研报 AI 独立导读生成与模板：[apps/api/src/llm/llm.service.ts](../../apps/api/src/llm/llm.service.ts)、[apps/api/src/llm/prompts/report-summary.system.md](../../apps/api/src/llm/prompts/report-summary.system.md)、[apps/api/src/llm/prompts/report-summary.user.md](../../apps/api/src/llm/prompts/report-summary.user.md)
- 后端报告投递执行：[apps/api/src/reports/delivery.service.ts](../../apps/api/src/reports/delivery.service.ts)、[apps/api/src/reports/reports.dto.ts](../../apps/api/src/reports/reports.dto.ts)
- 前端投递设置页与三通道卡片样式：[apps/web/app/components/settings/DeliverySettingsSection.tsx](../../apps/web/app/components/settings/DeliverySettingsSection.tsx)、[apps/web/app/components/SettingsView.tsx](../../apps/web/app/components/SettingsView.tsx)、[apps/web/app/styles/views.css](../../apps/web/app/styles/views.css)
- 前端投递弹窗、计划表单与记录展示：[apps/web/app/components/shared/SendReportModal.tsx](../../apps/web/app/components/shared/SendReportModal.tsx)、[apps/web/app/components/reports/ScheduleEditorDrawer.tsx](../../apps/web/app/components/reports/ScheduleEditorDrawer.tsx)、[apps/web/app/components/reports/ReportSchemeDrawer.tsx](../../apps/web/app/components/reports/ReportSchemeDrawer.tsx)、[apps/web/app/components/shared/ReportDetailDrawer.tsx](../../apps/web/app/components/shared/ReportDetailDrawer.tsx)、[apps/web/app/components/ReportsView.tsx](../../apps/web/app/components/ReportsView.tsx)
- 单元测试：[apps/api/test/wecom-bot.service.spec.ts](../../apps/api/test/wecom-bot.service.spec.ts)

---

## 5. 网络要求与常见问题排查

### 网络出站要求

部署服务器仅需允许以下两个外部 HTTPS/WSS 出站访问（无需开放入站端口、无需公网域名）：
- `https://work.weixin.qq.com`（扫码生成与轮询）
- `wss://openws.work.weixin.qq.com`（机器人认证、静默激活监听与消息推送）

### 常见问题

1. **推送报错 `errcode=846607`（`aibot send msg frequency limit exceeded`）**
   - 企业微信智能机器人对主动推送有防骚扰互动与频控策略：若接收人从未在聊天框给机器人发过消息（仅扫码或仅打开窗口），或短时间连续主动发送多条消息而未回复过机器人，企微会拦截主动发送。
   - **解决办法**：在企业微信里向该机器人发送“1”即可立即开通/重置互动额度，或稍等 1 分钟后重试。
2. **点击「发送测试消息」提示发送失败或收不到消息**
   - 检查接收人 `UserID` 是否为企业微信真实 `userid`（不是中文昵称且区分大小写）。最稳妥的做法是点击 **「通过企微对话自动追加接收人」**（或在未激活时使用自动静默监听），向机器人发送“1”由系统自动读取真实 `userid`。
   - 若提示认证失败（如 `errcode=853000`），说明机器人凭证无效或已在企微中删除，点击 **「重新扫码绑定」** 即可。
3. **后台静默激活等待超时**
   - 点击 **「继续等待激活」** 后，在 5 分钟内于企业微信「通讯录 → 智能机器人」中打开**刚绑定的那个机器人**并发送“1”。
   - 若同一机器人在其他系统（如另一个 Agent 平台）同时保持长连接，可能会触发 `disconnected_event` 互踢断连，建议为市场情报助手单独扫码创建专属机器人。
4. **修改了接收人 UserID 后定时任务仍发给旧接收人**
   - 确认修改输入框后点击了页面底部的 **「保存投递配置」** 按钮；同时检查对应定时推送计划是否单独填写了覆盖用的企业微信接收人。
