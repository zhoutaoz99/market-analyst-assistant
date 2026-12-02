---
name: foodmate
description: 食品伙伴网资讯抓取：RSS 优先，频道列表补齐，日期归档兜底，详情页抽取标题、时间、来源、正文。Use when collecting food safety news from news.foodmate.net.
metadata:
  octop:
    emoji: "🍎"
    label:
      zh: "食品伙伴网采集"
      en: "Foodmate Collector"
    summary:
      zh: "抓取食品伙伴网食品资讯、预警、国内、国际等频道。"
      en: "Collect food safety news from Foodmate."
    version: "0.1.0"
---

# 食品伙伴网

## 何时用

来源配置 `site_url` 为 `https://news.foodmate.net/`，或 host 为 `news.foodmate.net`。

## 站点与入口

- 入口：`https://news.foodmate.net/`
- 编码：`news.foodmate.net` 为 UTF-8；`www.foodmate.net` 为 GB2312
- RSS：`https://news.foodmate.net/feed/rss.php?mid=21`（食品资讯，约 50 条）
- 频道：`/yujing/` 预警、`/guonei/` 国内、`/guoji/` 国际、`/quanwei/` 权威、`/keji/` 科技、`/daodu/` 导读、`/qiye/` 企业、`/zhanhui/` 展会
- 分页：`list_2.html`、`list_3.html`，每页约 50 条
- 日期归档：`https://news.foodmate.net/YYYY-MM-DD.html`

## 抓取顺序

1. RSS：解析 `https://news.foodmate.net/feed/rss.php?mid=21` 收集候选链接；`<item>` 可能带 `id` 属性，解析时用 `<item[^>]*>`。
2. 频道列表页：按配置抓目标频道第 1–2 页；条目 `li.catlist_li`，收集候选链接。
3. 日期归档：仅当 RSS 与列表都没有新内容时，抓当天页面 `https://news.foodmate.net/YYYY-MM-DD.html` 补充候选链接。
4. 前置查重：调用 `check_known_urls` 过滤出未入库且非墓碑的 `new_urls`。
5. 详情页：仅抓取 `new_urls`，避免对已入库文章重复请求。

## 列表页

- 条目：`li.catlist_li`
- 标题/链接：条目内 `a[href]`，优先 `title` 属性
- 时间：`span.f_r.px11.f_gray`，格式 `YYYY-MM-DD HH:mm`；日期归档为 `YYYY-MM-DD`
- 过滤：跳过 `javascript:`、`#`、站外链接；跳过 `/member/`、`/api/`

## 详情页

- 标题：`h1#title`（回退 `h1`）
- 信息行：`.left_box .info`，形如 `时间：2026-12-02 09:51 来源：食品伙伴网 作者：泽夕`
- 导语：`.introduce`（核心提示）
- 正文：`#article`（回退 `.content`）
- 移除：`.gg_adko`、`[style*='display:none']`、`.recommend`、`.related`

## 时间与作者

- 时间：从 `.left_box .info` 提取 `时间：` 后的 `YYYY-MM-DD HH:mm`，补 `+08:00`
- 作者：从 `作者：` 后提取；为空则省略
- 来源：从 `来源：` 后提取，用于核对，不单独成字段

## 清洗规则

- 移除脚本、样式、iframe、广告、推荐位、隐藏节点（`.gg_adko`、`[style*='display:none']`、`.recommend`、`.related`）
- **去标签保留文本**：正文内的自动关键词标签内链 `a.zdbq`（指向 `news.foodmate.net/tag_*.html`）须剥离 `<a>` 标签但保留链接文字，避免 Markdown 充斥无用标签链接
- 表格保留；合并单元格不展开
- 相对链接转绝对；图片保留在 HTML 中，Markdown 由服务端移除
- 正文少于 80 字的页面跳过

## 频率与上限

- 同 host 请求间隔 ≥1500ms
- 每轮最多 20 个页面、50 篇详情
- 列表页最多翻 2 页；归档只取当天

## 已知陷阱

- 列表页含阿里云 WAF 脚本 `AWSC.use("ic", ...)`；正常 GET 可解析，不要执行脚本。
- `<item>` 标签可能带 `id` 属性，正则解析需兼容。
- `news.foodmate.net` 为 UTF-8，`www.foodmate.net` / `db.foodmate.net` 多为 GB2312；若详情页落到 `www.foodmate.net`，须按页面声明编码（GB18030）解码，勿硬按 UTF-8 解析。
- 正文含大量 `a.zdbq` 站内自动关键词链接，需剥离链接保留纯文本，避免污染 Markdown 与 AI 摘要。
- 文章可能同时出现在多个频道；统一通过 `check_known_urls` 与服务端 URL 去重处理。
- 详情页可能有表格和图片，不要丢弃表格。

## 验收

- 列表页条目数 ≥40
- 详情页标题非空、正文 ≥200 字
- 时间带 `+08:00`
- 无 `.gg_adko` 内容，无 `news.foodmate.net/tag_` 自动内链残留
