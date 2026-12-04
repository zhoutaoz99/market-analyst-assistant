---
name: auto-www-foodmate-net
description: 食品伙伴网（www.foodmate.net / news.foodmate.net）资讯抓取：服务端静态直出 HTML，全程默认 web_fetch；以同域资讯中心 news.foodmate.net 的 RSS 为主、日期归档按需补齐、频道列表兜底；详情页抽取标题、时间、来源、作者、正文并清洗自动内链与懒加载图片。Use when collecting food safety news from www.foodmate.net or news.foodmate.net.
metadata:
  octop:
    emoji: "🍎"
    label:
      zh: "食品伙伴网采集"
      en: "Foodmate Collector"
    summary:
      zh: "抓取食品伙伴网食品资讯、预警、国内、国际、权威、科技等频道。"
      en: "Collect food safety news from Foodmate."
    version: "0.1.0"
    origin: auto
---

# 食品伙伴网

## 何时用

来源配置 `site_url` 为 `https://www.foodmate.net/`（或 `https://news.foodmate.net/`），或 host 为 `www.foodmate.net` / `news.foodmate.net`。

## 基本事实与入口

- 站点显示名称（`site_name`）：`食品伙伴网`
- 渲染与工具：服务端直出静态 HTML，**默认全程使用 `web_fetch` 抓取**，不需要逐篇浏览器导航；禁止因页面含 `AWSC` 脚本文本或查看 CSS 选择器而切换 `browser_use`（仅单页 `web_fetch` 失败时按页回退）。
- 主站与资讯中心关系：主站入口 `https://www.foodmate.net/`（GB2312 编码，无行业资讯 RSS）首页的新闻资讯与预警条目均指向同注册域子站 `https://news.foodmate.net/`（UTF-8 编码，食品资讯中心）。常规行业资讯采集应直接以 `news.foodmate.net` 的 RSS 与日期归档为核心入口；注意 `www.foodmate.net/feed/rss.php?mid=25` 仅为「质量管理」栏目，不是全站食品资讯。
- 编码：`news.foodmate.net` 为 UTF-8；`www.foodmate.net` / `db.foodmate.net` 为 GB2312（须按 GB18030 解码）
- `allowed_hosts`：`www.foodmate.net`、`news.foodmate.net`、`foodmate.net`（正文内 `file/upload/...` 附件同域，保留绝对链接不下载）
- **详情页 URL 形态**：资讯文章严格为 `https://news.foodmate.net/{YYYY}/{MM}/{id}.html`（原样保留 RSS/列表中的 `href`，**严禁改写为 `YYYY-MM-{id}.html`**）
- RSS：`https://news.foodmate.net/feed/rss.php?mid=21`（食品资讯中心全站最新，约 50 条，`pubDate` 精确到秒）
- 日期归档：`https://news.foodmate.net/{yyyy}-{mm}-{dd}.html`（`daily_archive.url_template` 须使用 `{yyyy}`/`{mm}`/`{dd}` 占位符）；每页 60 条，第 2 页为 `{yyyy}-{mm}-{dd}_2.html`
- 频道列表（兜底/定向用）：`/yujing/` 国际预警、`/guonei/` 中国食品、`/guoji/` 国际食品、`/quanwei/` 权威发布、`/keji/` 食品科技、`/daodu/` 外讯导读、`/qiye/` 产经企业、`/zhanhui/` 会展动态（均位于 `https://news.foodmate.net` 下）；分页 `list_2.html`、`list_3.html`（每页约 50 条）

## 抓取顺序

1. **RSS 优先**：用 `web_fetch` 解析 `https://news.foodmate.net/feed/rss.php?mid=21` 收集候选文章链接与精确 `pubDate`；`<item>` 带 `id` 属性，解析须兼容 `<item[^>]*>`。
2. **日期归档按需补齐**：当 RSS 50 条全部为新文章（单日发文超 50 条，尚未触达上次已入库边界）或首次同步需补齐近 1–2 天时，用 `web_fetch` 抓当天/昨天归档 `https://news.foodmate.net/{yyyy}-{mm}-{dd}.html`（超 60 条时补抓 `_2.html`）。
3. **频道列表页兜底**：仅当 RSS 与日期归档不可用，或需按配置定向补抓指定频道时，抓目标频道第 1–2 页（常规增量不必每轮遍历全部 8 个频道，避免多余请求与静态频道缓存滞后）。
4. **前置查重**：将所有候选文章 URL 去重后合并调用 **1 次** `check_known_urls`（每批 ≤100）过滤出 `new_urls`；多频道发布时间交错，不要仅用 `pubDate > cursor` 截断候选。
5. **详情页与分批入库**：仅对 `new_urls` 默认用 `web_fetch` 抓取详情并分批提交 `ingest_articles`（建议每批 5–10 篇，单批 ≤20 篇）；首次同步候选较多时优先处理近 1–2 天单轮上限内的文章，其余留待下轮增量续抓。

## 列表页

- 条目：`li.catlist_li`
- 标题/链接：**必须取直属子元素 `li.catlist_li > a[href]`**，优先 `title` 属性，且 `href` 须匹配 `^https?://news\.foodmate\.net/\d{4}/\d{2}/\d+\.html$`
- 时间：`span.f_r.px11.f_gray`，频道列表为 `YYYY-MM-DD HH:mm`，日期归档为 `YYYY-MM-DD`
- 过滤：跳过 `javascript:`、`#`、站外链接、日期归档链接（如 `YYYY-MM-DD.html`）、`/member/`、`/api/`

## 详情页

- 标题：`h1#title`（回退 `h1`；若回退 `<title>` 须去掉 `_<频道>_食品资讯_食品资讯中心` 后缀）
- 信息行：`.left_box .info`，形如 `时间：2026-12-02 09:51 来源：食品伙伴网 作者：泽夕`（部分转载稿含 `原文:` 外链、无 `作者：`）
- 导语：`.introduce`（核心提示，可作 `summary`）
- 正文：`#article`（回退 `.content`）；站内正文多以 `<div>` 分段且部分首段为 `#article` 直接文本节点，**勿依赖“含最多 `<p>`”等启发式定位**
- 频道归属：可直接从详情页 `<title>` 频道段映射到 `metadata.channel`（`国际预警`→`yujing`、`中国食品`→`guonei`、`国际食品`→`guoji`、`权威发布`→`quanwei`、`食品科技`→`keji`、`外讯导读`→`daodu`、`产经企业`→`qiye`、`会展动态`→`zhanhui`）
- 移除选择器：`.gg_adko`、`[style*='display:none']`、`.sydiv`、`.wzsj`、`.biaoqian`、`.shouc`、`.shengming`、`.related`
- 去标签保留文本：`a.zdbq`
- 长文防截断：法规与抽检通告长文可达 4000–7000 字；若抓取输出被截断，须确认末段完整后再按完整版入库；若暂仅提交前段，须标注 `metadata.partial_tail_summarized=true` 并在下轮补全后更新同一 URL

## 时间、作者与来源

- 时间：若 RSS `pubDate`（如 `2026-12-04 11:54:25`，精确到秒）可用则优先采用；否则取 `.left_box .info` 中 `时间：` 后的 `YYYY-MM-DD HH:mm`；统一输出 ISO 8601 并补 `+08:00`（如 `2026-12-04T11:54:25+08:00`）
- 作者：从 `作者：` 后提取并去除前后空白（不混入 `原文:`）；为空或无该字段时省略，不回填域名
- 来源：从 `来源：` 后提取（剥离 `原文:` 外链），写入 `metadata.source_name`

## 清洗规则

- 移除脚本与周边噪声：`script`、`style`、`iframe`、`object`、`embed`、`form`、`noscript`、`[style*='display:none']`、`.gg_adko`、`.sydiv`（编译与咨询声明）、`.wzsj`、`.biaoqian`（行业/标签/科普）、`.shouc`（分享/收藏/商城广告）、`.shengming`、`.related`
- 移除正文内噪声：删除 `#article` 末尾红字版权/转载声明（如 `本文由食品伙伴网...未经授权，禁止转载...`）；剔除 `newsad*.jpg` 推广图与 `ext/*.gif` 附件小图标
- **去标签保留文本**：剥离正文内 `a.zdbq`（指向 `news.foodmate.net/tag_*.html`）的 `<a>` 标签但保留纯文本，避免 Markdown 充斥无效标签链接
- **懒加载图片还原**：将 `img.lazy[original]` 的 `original` 绝对地址写回 `src`，丢弃占位图 `skin/new/image/lazy.gif`；图片保留在 HTML 中，Markdown 由服务端移除
- **段落与排版规整**：删除空 `<div>&nbsp;</div>` 占位行，去掉段首多余全角缩进空格 `\u3000`，合理规整为 `<p>` 段落
- **表格与附件保留**：表格完整保留且不展开合并单元格（抽检通告依赖表格）；正文内 `.pdf`/`.docx`/`.xls` 附件链接转绝对 URL 保留文本与链接，不下载文件
- **相对链接转绝对**：基址以页面所在子域为准（资讯页为 `https://news.foodmate.net/`）
- **正文长度阈值**：纯文本少于 80 字的纯附件公告页跳过；100–200 字的国际预警/法规简讯（如 RASFF、WOAH 通报）属正常资讯，完整保留

## 频率与上限

- 同 host 请求间隔 ≥1500ms，禁止并发冲击
- 每轮最多 20 个页面、50 篇详情
- 频道列表最多翻 2 页；日期归档按需最多回溯 2 天（含 `_2.html`）
- `check_known_urls` 单批 ≤100；`ingest_articles` 建议 5–10 篇/批（单批 ≤20）

## 停止条件

- 出现 401/403、WAF 验证码或登录墙 → 立即停止并上报 `blocked` / `auth_required`
- 出现 429 → 停止并记录 `retry_after_sec`
- 列表命中率 <50% 或连续多篇详情 `#article` 为空 → 判定疑似改版，按 SOP 切回探查模式起草新版技能

## 已知陷阱

- **主站 `www.foodmate.net` 与资讯中心 `news.foodmate.net` 差异** → 主站为 GB2312 且 `mid=25` 仅为质量管理；抓行业新闻与预警应直接走同域 `news.foodmate.net`（UTF-8、`mid=21`），并把 `news.foodmate.net` 写入 `allowed_hosts`。
- **页面含阿里云 WAF 脚本 `AWSC.use("ic", ...)`** → 静态 GET/`web_fetch` 即可拿到完整 HTML，不要执行脚本，也不要因此切 `browser_use`。
- **详情 URL 与日期归档 URL 易混淆** → 详情为 `/YYYY/MM/<id>.html`，日期归档为 `/{yyyy}-{mm}-{dd}.html`；误写成 `YYYY-MM-<id>.html` 会返回 `HTTP 200` 空归档页，必须原样保留 `href`。
- **日期归档页与 `/zhanhui/` 条目内含两个 `<a>`** → `span.f_r` 内第一个 `<a>` 指向日期页，必须取 `li.catlist_li > a[href]` 并校验详情 URL 正则。
- **部分静态频道页缓存滞后（如 `/guoji/`）** → 优先信任 RSS 与日期归档，避免因频道页滞后漏稿。
- **`<item>` 带 `id` 属性** → 解析 RSS 需兼容 `<item[^>]*>`。
- **跨子域编码差异** → `news.foodmate.net` 为 UTF-8，`www.foodmate.net` / `db.foodmate.net` 多为 GB2312；若详情页落到 `www.foodmate.net` 须按 GB18030 解码。
- **懒加载占位图与自动标签内链** → 须还原 `img.lazy[original]` 并剥离 `a.zdbq` 标签，否则正文残留 `lazy.gif` 与大量 `tag_*.html` 链接。
- **多频道重复出现同一文章** → 统一通过 `check_known_urls` 与服务端 URL 去重处理。

## 验收

- RSS / 列表候选命中率 ≥90%，且资讯文章链接全部匹配 `/\d{4}/\d{2}/\d+\.html$`
- 详情页标题非空、时间带 `+08:00`；常规报道正文完整（≥200 字），国际预警/法规简讯 ≥80 字
- 无 `.gg_adko` / `.sydiv` / 红字转载声明，无 `news.foodmate.net/tag_` 自动内链残留，无 `lazy.gif` 占位图与多余空 `<div>&nbsp;</div>`
- 入库文章 `metadata.parser` 标记为 `auto-www-foodmate-net:0.1.0`
