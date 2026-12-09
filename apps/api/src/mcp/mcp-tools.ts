import { z } from "zod";
import { ServiceTokenScope } from "../service-tokens/service-tokens.types";

export const listSourcesInputSchema = z.object({
  enabled: z.boolean().optional(),
  due_only: z
    .boolean()
    .optional()
    .describe("仅返回当前已启用且已到期可采集的来源（next_poll_at <= now()），并附带完整 provider_config 与 cursor"),
  group_id: z.string().min(1).max(64).optional(),
  offset: z
    .number()
    .int()
    .min(0)
    .optional()
    .describe("分页偏移量（非负整数，默认 0；翻下一页时传上次返回的 next_offset）"),
  limit: z.number().int().min(1).max(100).optional(),
});

export const getSourceInputSchema = z.object({
  source_id: z.string().min(1).max(64),
});

export const checkKnownUrlsInputSchema = z.object({
  source_id: z.string().min(1).max(64),
  urls: z.array(z.string().min(1).max(2048)).min(1).max(100),
});

export const ingestArticleItemSchema = z.object({
  external_id: z.string().max(256).nullable().optional(),
  url: z.string().min(1).max(2048).describe("文章详情页绝对 URL（保留原始 href，移除 utm_*/spm/from 与 fragment）"),
  title: z.string().min(1).max(512),
  author: z.string().max(256).nullable().optional(),
  published_at: z.string().max(64).nullable().optional().describe("ISO 8601 发布时间（带时区，如 2026-12-04T09:30:00+08:00）"),
  content_html: z.string().nullable().optional().describe("清洗后的正文 HTML（与 content_markdown 二选一即可，优先仅传 content_html，由服务端自动生成 Markdown）"),
  content_markdown: z.string().nullable().optional().describe("正文 Markdown（若已传 content_html 则可省略，避免重复占满输出长度）"),
  metadata: z.record(z.string(), z.unknown()).nullable().optional(),
});

export const ingestArticlesInputSchema = z.object({
  source_id: z.string().min(1).max(64),
  articles: z.array(ingestArticleItemSchema).min(1).describe("文章列表（建议每批合并 5–10 篇提交，单批上限 20 篇）"),
});

export const completeSourceSyncInputSchema = z.object({
  source_id: z.string().min(1).max(64),
  status: z.enum(["success", "no_updates", "partial"]),
  stats: z.record(z.string(), z.unknown()).nullable().optional(),
  next_poll_at: z.string().max(64).nullable().optional(),
  message: z.string().max(1000).nullable().optional(),
  cursor: z.object({
    last_seen_published_at: z.string().max(64).nullable().optional(),
  }).nullable().optional(),
});

export const reportSourceErrorInputSchema = z.object({
  source_id: z.string().min(1).max(64),
  kind: z.enum(["transient", "rate_limited", "auth_required", "parse_failed", "blocked"]),
  message: z.string().min(1).max(1000),
  retry_after_sec: z.number().int().positive().nullable().optional(),
  details: z.object({
    url: z.string().max(2048).optional(),
    http_status: z.number().int().optional(),
    stage: z.string().max(64).optional(),
    selector: z.string().max(256).optional(),
  }).nullable().optional(),
});

export const startSourceSyncInputSchema = z.object({
  source_ids: z
    .array(z.string().min(1).max(64))
    .min(1)
    .max(20)
    .describe("本轮实际开始采集/探查的网站来源 ID 列表（1–20 个，仅传本轮确定派工的来源）"),
});

export const sourceProfileChannelSchema = z.object({
  key: z.string().min(1).max(64).describe("频道英文标识"),
  name: z.string().min(1).max(128).optional().describe("频道显示名称"),
  list_url: z.string().min(1).max(2048).describe("同注册域列表页绝对 URL（字段名必须为 list_url）"),
  max_pages: z.number().int().min(1).max(10).optional().describe("单轮最多翻页数（1–10，默认 2）"),
});

export const sourceProfileDetailSchema = z.object({
  title: z.array(z.string().min(1).max(200)).max(20).optional().describe("标题 CSS 选择器数组（按优先级）"),
  meta: z.array(z.string().min(1).max(200)).max(20).optional().describe("信息行/发布时间 CSS 选择器数组"),
  summary: z.array(z.string().min(1).max(200)).max(20).optional().describe("导语/摘要 CSS 选择器数组"),
  content: z.array(z.string().min(1).max(200)).max(20).optional().describe("正文容器 CSS 选择器数组"),
  remove: z.array(z.string().min(1).max(200)).max(50).optional().describe("需移除的噪声节点 CSS 选择器数组"),
  unwrap: z.array(z.string().min(1).max(200)).max(50).optional().describe("需去标签保留文本的 CSS 选择器数组"),
});

export const sourceProfileInputSchema = z.object({
  site_name: z
    .string()
    .min(1)
    .max(128)
    .nullable()
    .optional()
    .describe("网站实际显示名称（默认填写简洁准确的中文名称，如从首页标题、Logo 或品牌名提取并去除“首页/官网/口号”后缀；外文站点优先填通行中文名，无中文名时保留官方名称，禁止仅填域名；提交后会自动同步为系统来源显示名称，但不会覆盖用户手动设置的别名）"),
  skill: z
    .string()
    .regex(/^[a-z0-9][a-z0-9-]{0,63}$/)
    .nullable()
    .optional()
    .describe("绑定技能名（自动生成固定为 auto-<host>，小写并保留完整子域，'.' 替换为 '-'）"),
  skill_version: z
    .string()
    .regex(/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/)
    .nullable()
    .optional()
    .describe("技能 semver 版本号，如 0.1.0"),
  skill_origin: z.enum(["auto", "manual"]).nullable().optional().describe("技能来源：auto 或 manual"),
  allowed_hosts: z
    .array(z.string().min(1).max(255))
    .min(1)
    .max(20)
    .nullable()
    .optional()
    .describe("允许抓取的同注册域主机名列表"),
  encoding: z
    .string()
    .regex(/^[A-Za-z0-9_-]{2,32}$/)
    .nullable()
    .optional()
    .describe("页面字符编码，如 utf-8、gb18030"),
  strategy: z
    .array(z.enum(["rss", "list", "daily_archive", "browser"]))
    .min(1)
    .max(4)
    .nullable()
    .optional()
    .describe("抓取策略顺序数组，仅支持 rss / list / daily_archive / browser"),
  rss: z
    .object({
      url: z.string().min(1).max(2048).describe("同注册域 RSS/Atom 订阅地址"),
      item_limit: z.number().int().min(1).max(200).optional().describe("单次解析条目上限（默认 50）"),
    })
    .nullable()
    .optional()
    .describe("RSS 入口配置，站点无 RSS 时传 null"),
  channels: z
    .array(sourceProfileChannelSchema)
    .max(50)
    .nullable()
    .optional()
    .describe("频道列表页配置数组，每项必须包含 key 与 list_url"),
  daily_archive: z
    .object({
      url_template: z
        .string()
        .min(1)
        .max(512)
        .describe("同注册域日期归档 URL 模板，占位符使用 {yyyy}、{mm}、{dd}"),
      lookback_days: z.number().int().min(1).max(30).optional().describe("最多回溯天数（默认 2）"),
    })
    .nullable()
    .optional()
    .describe("日期归档配置，无日期归档时传 null"),
  detail: sourceProfileDetailSchema
    .nullable()
    .optional()
    .describe("详情页选择器配置（所有子字段均为字符串数组；无法获取 DOM 属性时可传空对象 {}）"),
  rate_limit: z
    .object({
      min_interval_ms: z.number().int().min(500).max(60000).optional().describe("同 host 最小请求间隔毫秒（默认 1500）"),
      max_pages_per_run: z.number().int().min(1).max(200).optional().describe("单轮最多抓取页面数（默认 20）"),
      max_details_per_run: z.number().int().min(1).max(200).optional().describe("单轮最多抓取详情数（默认 50）"),
    })
    .nullable()
    .optional()
    .describe("抓取频率与单轮上限配置"),
});

export const updateSourceProfileInputSchema = z.object({
  source_id: z.string().min(1).max(64),
  expected_version: z.number().int().min(1),
  profile: sourceProfileInputSchema.describe("要写回的站点派生画像字段（省略的字段保持不变，传 null 清空该字段；site_url 不可修改）"),
});

export const searchDocumentsInputSchema = z.object({
  query: z.string().max(256).optional(),
  source_id: z.string().min(1).max(64).optional(),
  platform: z
    .enum(["web_site", "wechat_mp"])
    .optional()
    .describe("按订阅源类型筛选（web_site=网站，wechat_mp=微信公众号；不传默认查全部）"),
  published_after: z.string().max(64).optional(),
  offset: z
    .number()
    .int()
    .min(0)
    .optional()
    .describe("分页偏移量（非负整数，默认 0；翻下一页时传上次返回的 next_offset，不要传超过 total 的值）"),
  limit: z.number().int().min(1).max(100).optional(),
});

export const getDocumentInputSchema = z.object({
  document_id: z.string().min(1).max(64),
  include_content: z.boolean().optional(),
});

export const deleteDocumentInputSchema = z.object({
  document_id: z
    .string()
    .min(1)
    .max(64)
    .describe("要删除的文章 ID（仅允许删除当前工作空间私有文档）"),
  expected_url: z
    .string()
    .min(1)
    .max(2048)
    .describe("要删除文章的预期原文 URL（服务端按规范化 URL 核对一致后才执行删除，防止填错 ID 误删）"),
  reason: z
    .string()
    .min(1)
    .max(500)
    .describe("删除原因（写入审计日志并展示在人工审批卡上，如：补录写错网址产生的重复记录）"),
  record_tombstone: z
    .boolean()
    .optional()
    .describe("删除 web_site 文章时是否写入本空间 URL 墓碑防止后续再次采集入库（默认 true；仅当删除残缺稿且希望同 URL 重新入库时传 false）"),
});

export const deleteDocumentItemSchema = z.object({
  document_id: z
    .string()
    .min(1)
    .max(64)
    .describe("要删除的文章 ID（仅允许删除当前工作空间私有文档）"),
  expected_url: z
    .string()
    .min(1)
    .max(2048)
    .describe("对应文章的预期原文 URL（服务端按规范化 URL 核对一致后才删除）"),
});

export const deleteDocumentsInputSchema = z.object({
  items: z
    .array(deleteDocumentItemSchema)
    .min(1)
    .max(50)
    .describe("待删除文章列表（1–50 篇；每项必须提供 document_id 与 expected_url 双重校验，单条失败不影响其余条目）"),
  reason: z
    .string()
    .min(1)
    .max(500)
    .describe("本批删除原因（写入审计日志并展示在人工审批卡上，如：清理与目标行业无关的存量资讯）"),
  record_tombstone: z
    .boolean()
    .optional()
    .describe("删除 web_site 文章时是否写入本空间 URL 墓碑防止后续再次采集入库（默认 true）"),
});

export interface McpToolAnnotations {
  readOnlyHint?: boolean;
  destructiveHint?: boolean;
  idempotentHint?: boolean;
  openWorldHint?: boolean;
}

export interface McpToolSpec {
  name: string;
  description: string;
  requiredScope: ServiceTokenScope;
  inputSchema: z.ZodTypeAny;
  jsonSchema: Record<string, unknown>;
  annotations?: McpToolAnnotations;
}

function buildToolSpec(
  name: string,
  description: string,
  requiredScope: ServiceTokenScope,
  inputSchema: z.ZodTypeAny,
  annotations?: McpToolAnnotations,
): McpToolSpec {
  const rawSchema = z.toJSONSchema(inputSchema) as Record<string, unknown>;
  const { $schema: _ignored, ...cleanSchema } = rawSchema;
  return {
    name,
    description,
    requiredScope,
    inputSchema,
    jsonSchema: cleanSchema,
    ...(annotations ? { annotations } : {}),
  };
}

export const MCP_TOOLS: readonly McpToolSpec[] = [
  buildToolSpec(
    "list_sources",
    "列出当前令牌所属工作空间下的网站来源、同步状态与游标（传 due_only=true 仅返回当前到期可采集的启用来源）",
    "sources:read",
    listSourcesInputSchema,
  ),
  buildToolSpec(
    "get_source",
    "读取单个网站来源的完整配置、游标与统计信息",
    "sources:read",
    getSourceInputSchema,
  ),
  buildToolSpec(
    "update_source_profile",
    "写回站点探查得到的网站实际显示名称（默认中文名）、RSS、频道、白名单域名、详情选择器与技能版本（带乐观锁与 PSL 域名校验）",
    "sources:profile",
    updateSourceProfileInputSchema,
  ),
  buildToolSpec(
    "check_known_urls",
    "在抓取详情页前批量过滤候选 URL，返回本工作空间尚未入库且未命中墓碑的 new_urls",
    "sources:read",
    checkKnownUrlsInputSchema,
  ),
  buildToolSpec(
    "ingest_articles",
    "批量幂等入库文章至当前工作空间私有文档库（单批最多 20 篇；仅传 content_html 时服务端自动生成 Markdown）",
    "documents:write",
    ingestArticlesInputSchema,
  ),
  buildToolSpec(
    "complete_source_sync",
    "结束一次来源同步，推进游标、更新统计并计算下次采集时间",
    "sync:claim",
    completeSourceSyncInputSchema,
  ),
  buildToolSpec(
    "report_source_error",
    "上报来源采集失败，由服务端按退避矩阵设置下次重试时间",
    "sync:claim",
    reportSourceErrorInputSchema,
  ),
  buildToolSpec(
    "start_source_sync",
    "批量标记本轮已开始采集的网站来源（仅用于控制台「采集中」状态展示，30 分钟无收尾自动回落；不触发采集、不加锁、不阻断返工/续采/重置，失败可重试）",
    "sync:claim",
    startSourceSyncInputSchema,
  ),
  buildToolSpec(
    "search_documents",
    "按关键词、来源、订阅源类型（platform=web_site 网站 / wechat_mp 公众号，不传默认查全部）与发布时间分页检索当前工作空间已入库文章元数据（不返回正文；每条含 platform；使用数字 offset/limit 翻页，next_offset 为 null 时停止）",
    "documents:read",
    searchDocumentsInputSchema,
  ),
  buildToolSpec(
    "get_document",
    "读取单篇已入库文章的元数据，可选返回截断至 200KB 内的 Markdown 正文",
    "documents:read",
    getDocumentInputSchema,
  ),
  buildToolSpec(
    "delete_document",
    "按 ID 单条永久删除当前工作空间私有文档（需核对 expected_url 一致并说明删除原因；高危不可逆操作，调用方应配置为需人工审批）",
    "documents:delete",
    deleteDocumentInputSchema,
    {
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: false,
      openWorldHint: false,
    },
  ),
  buildToolSpec(
    "delete_documents",
    "按 ID 批量永久删除当前工作空间私有文档（单批 1–50 篇，每条均核对 expected_url 一致并支持单条容错隔离；高危不可逆操作，调用方应配置为需人工审批）",
    "documents:delete",
    deleteDocumentsInputSchema,
    {
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: false,
      openWorldHint: false,
    },
  ),
];

export const MCP_TOOL_BY_NAME = new Map<string, McpToolSpec>(
  MCP_TOOLS.map((tool) => [tool.name, tool]),
);
