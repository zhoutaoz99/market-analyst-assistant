export interface BuiltinSkill {
  id: string;
  title: string;
  summary: string;
  relativePath: string;
  content: string;
}

export const BUILTIN_AGENT_SKILLS: readonly BuiltinSkill[] = [
  {
    id: "intel-cli",
    title: "市场情报命令行工具（intel）",
    summary: "查询租户分组/公众号、检索并物化文章到本地 articles/、拉取与保存报告到数据库",
    relativePath: "skills/intel-cli/SKILL.md",
    content: `# intel 命令行工具手册

通过 \`bash\` 工具执行 \`intel\` 子命令访问当前工作空间（已自动绑定租户与权限隔离）的真实数据库数据，并自动将结果物化到工作区文件。

## 1. 查询分组与公众号

\`\`\`bash
intel groups
intel sources
intel sources --group grp_1,grp_2
intel sources --name 新能源
\`\`\`

- 结果会打印紧凑表格，同时自动写入 \`meta/groups.json\` 与 \`meta/sources.json\`。
- 当用户提到分组名或公众号名称时，先用这两个命令解析为真实 ID，不得猜测 ID。

## 2. 检索与读取文章

\`\`\`bash
intel articles search --after 2026-08-01T00:00:00+08:00 --before 2026-08-07T23:59:59+08:00 --limit 50
intel articles search --group grp_1 --keyword 价格 --limit 30
intel articles search --source src_1,src_2 --after 2026-08-01T00:00:00+08:00
intel articles get <articleId>
\`\`\`

- \`intel articles search\` 会将命中的文章批量物化到 \`articles/<articleId>.md\`（含来源、时间、链接与正文/摘要）并更新 \`articles/index.jsonl\`，终端仅输出紧凑索引表以节省上下文。
- 检索完成后，可用 \`grep\` 在 \`articles/\` 中交叉检索关键词，用 \`read\` 分页精读关键文章，或用 \`bash\` 管道（如 \`wc\` / \`grep\` / \`jq\` / \`sort\`）统计文章分布。
- 若某篇文章在搜索快照中被截断且需要完整原文，调用 \`intel articles get <articleId>\` 物化全文后再 \`read\`。

## 3. 查询、拉取与保存报告

\`\`\`bash
intel reports list --limit 10
intel reports pull <reportId>
intel reports create --file reports/draft.md --type daily --docs doc_1,doc_2
intel reports update <reportId> --file reports/<reportId>.md --instruction "压缩核心摘要为3条"
\`\`\`

- \`reportType\`（\`--type\`）支持：\`daily\`（日报）、\`weekly\`（周报）、\`monthly\`（月报）、\`quarterly\`（季报）、\`yearly\`（年报）。
- \`--file\` 必须是 \`reports/\` 或 \`scratch/\` 下的相对路径；报告标题直接取自文件首行一级标题（\`# 标题\`），无需重复传 \`--title\`。
- \`--docs\` 填写本次报告实际引用过的文章 ID（逗号分隔）。
`,
  },
  {
    id: "report-writing",
    title: "研报撰写与归档规范",
    summary: "日报/周报/月报/专题报告的时间口径、结构要求、引用规范与入库流程",
    relativePath: "skills/report-writing/SKILL.md",
    content: `# 研报撰写与归档规范

## 1. 标准时间口径（Asia/Shanghai）
- **日报（daily）**：默认当天 00:00:00 至当前时间。
- **周报（weekly）**：默认本周一 00:00:00 至当前时间。
- **月报（monthly）**：默认本月 1 日 00:00:00 至当前时间。
- **季报（quarterly）**：默认本季度首日 00:00:00 至当前时间。
- **年报（yearly）**：默认本年 1 月 1 日 00:00:00 至当前时间。
- 若用户明确指定时间范围（例如「昨天」「最近 7 天」「8 月份」），严格以用户要求为准。

## 2. 标准执行流程
1. 若用户限定了分组或公众号，先执行 \`intel groups\` / \`intel sources\` 获取准确 ID。
2. 执行 \`intel articles search ...\` 检索真实文章；必要时用 \`grep\` / \`read\` / \`intel articles get\` 核实核心数字与原文细节。
3. 若检索结果为 0 篇，如实告知当前范围暂无入库文章，绝不杜撰内容。
4. 使用 \`write\` 工具将完整 Markdown 报告写入 \`reports/draft.md\`（首行必须为一级标题 \`# 报告标题\`，各章节用二级标题 \`##\`；长报告可用 \`write\` 起草后再用 \`edit\` 打磨校对）。
5. 执行 \`intel reports create --file reports/draft.md --type <daily|weekly|monthly|quarterly|yearly> --docs <id1,id2,...>\` 将报告保存到报告中心（系统自动以首行 \`# 标题\` 作为报告标题）。
6. 最终给用户的回复保持简洁：概括核心结论与保存状态，提示用户可在右侧预览、下载或继续对话微调。

## 3. 报告内容结构要求
报告 Markdown 应包含以下部分：
1. **标题**（H1）
2. **统计口径**（时间范围、覆盖分组/公众号、纳入文章数）
3. **核心摘要**（提炼高信息密度要点）
4. **主题 / 公司与行业动态**
5. **关键信号**（供需、价格、订单、产能、资本开支或政策变化）
6. **风险与不确定性**
7. **后续跟踪事项**
8. **文章索引**（列出所有引用文章的发布时间、来源、标题与可点击原文链接 \`[查看原文](canonical_url)\` 或 \`[标题](canonical_url)\`，**严禁出现内部 ID 列或 \`doc_xxx\`**）

## 4. 事实与引用红线
- 只陈述 \`articles/\` 中查到的真实事实，严禁编造文章、数字、公司动作或 URL。
- 重要结论必须附 Markdown 来源链接（\`[文章标题](canonical_url)\`），并清楚区分**客观事实**与**分析判断**。
- 内部文章 ID（\`doc_xxx\`）仅用于命令行参数 \`--docs\`，**严禁出现在报告正文或文章索引表中**。
`,
  },
  {
    id: "report-editing",
    title: "存量报告精准局部修订规范",
    summary: "拉取已有报告到本地、用 edit 做局部 Diff 修订并提交新版本的标准流程",
    relativePath: "skills/report-editing/SKILL.md",
    content: `# 存量报告精准局部修订规范

当用户要求修改、精简、扩写或调整已有报告口径时，**优先使用局部 \`edit\` 而不是整篇重写**，既更快又能完好保留未要求修改的章节。

## 标准流程
1. **定位目标报告**：
   - 若上下文已给出当前关联报告 ID，直接使用；否则先运行 \`intel reports list --limit 10\` 确认目标 \`reportId\`。
2. **拉取原稿到工作区**：
   - 运行 \`intel reports pull <reportId>\`，将当前正文写入 \`reports/<reportId>.md\`。
3. **阅读并定位待修改段落**：
   - 用 \`read\` 或 \`grep\` 查看 \`reports/<reportId>.md\` 的相关行。
   - 若用户要求补充新事实，先通过 \`intel articles search\` / \`read\` 核实真实文章内容，不得凭空编造。
4. **精准局部编辑**：
   - 使用 \`edit\` 工具修改目标片段（\`oldText\` 必须精确唯一匹配原文）；多处修改可连续调用 \`edit\`。
   - 仅在用户要求彻底重写整份报告结构时才使用 \`write\` 覆写。
5. **保存为新版本**：
   - 若需修改标题，直接用 \`edit\` 修改 \`reports/<reportId>.md\` 首行的 \`# 标题\` 即可。
   - 运行 \`intel reports update <reportId> --file reports/<reportId>.md --instruction "<简述本次修改要求>"\`，系统会自动同步更新标题与正文。
6. **简洁答复用户**：
   - 说明具体修改了哪些部分、已保存新版本，并提示可在右侧预览或继续微调。
`,
  },
];
