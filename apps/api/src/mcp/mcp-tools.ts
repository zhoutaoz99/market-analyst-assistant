import { z } from "zod";
import { ServiceTokenScope } from "../service-tokens/service-tokens.types";

export const listSourcesInputSchema = z.object({
  enabled: z.boolean().optional(),
  group_id: z.string().min(1).max(64).optional(),
  cursor: z.string().nullable().optional(),
  limit: z.number().int().min(1).max(100).optional(),
});

export const getSourceInputSchema = z.object({
  source_id: z.string().min(1).max(64),
});

export const claimDueSourcesInputSchema = z.object({
  limit: z.number().int().min(1).max(10).optional(),
  lease_seconds: z.number().int().min(300).max(1800).optional(),
});

export const renewLeaseInputSchema = z.object({
  source_id: z.string().min(1).max(64),
  lease_id: z.string().min(1).max(128),
  extend_seconds: z.number().int().min(60).max(900).optional(),
});

export const checkKnownUrlsInputSchema = z.object({
  source_id: z.string().min(1).max(64),
  urls: z.array(z.string().min(1).max(2048)).min(1).max(100),
});

export const ingestArticleItemSchema = z.object({
  external_id: z.string().max(256).nullable().optional(),
  url: z.string().min(1).max(2048),
  title: z.string().min(1).max(512),
  author: z.string().max(256).nullable().optional(),
  published_at: z.string().max(64).nullable().optional(),
  content_html: z.string().nullable().optional(),
  content_markdown: z.string().nullable().optional(),
  metadata: z.record(z.string(), z.unknown()).nullable().optional(),
});

export const ingestArticlesInputSchema = z.object({
  source_id: z.string().min(1).max(64),
  lease_id: z.string().min(1).max(128),
  articles: z.array(ingestArticleItemSchema).min(1),
});

export const completeSourceSyncInputSchema = z.object({
  source_id: z.string().min(1).max(64),
  lease_id: z.string().min(1).max(128),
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
  lease_id: z.string().min(1).max(128),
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

export const updateSourceProfileInputSchema = z.object({
  source_id: z.string().min(1).max(64),
  lease_id: z.string().min(1).max(128),
  expected_version: z.number().int().min(1),
  profile: z.record(z.string(), z.unknown()),
});

export const searchDocumentsInputSchema = z.object({
  query: z.string().max(256).optional(),
  source_id: z.string().min(1).max(64).optional(),
  published_after: z.string().max(64).optional(),
  limit: z.number().int().min(1).max(100).optional(),
});

export const getDocumentInputSchema = z.object({
  document_id: z.string().min(1).max(64),
  include_content: z.boolean().optional(),
});

export interface McpToolSpec {
  name: string;
  description: string;
  requiredScope: ServiceTokenScope;
  inputSchema: z.ZodTypeAny;
  jsonSchema: Record<string, unknown>;
}

function buildToolSpec(
  name: string,
  description: string,
  requiredScope: ServiceTokenScope,
  inputSchema: z.ZodTypeAny,
): McpToolSpec {
  const rawSchema = z.toJSONSchema(inputSchema) as Record<string, unknown>;
  const { $schema: _ignored, ...cleanSchema } = rawSchema;
  return {
    name,
    description,
    requiredScope,
    inputSchema,
    jsonSchema: cleanSchema,
  };
}

export const MCP_TOOLS: readonly McpToolSpec[] = [
  buildToolSpec(
    "list_sources",
    "列出当前令牌所属工作空间下的网站来源与同步状态（用于人工排查或全量盘点；定时运行建议首步直接调用 claim_due_sources）",
    "sources:read",
    listSourcesInputSchema,
  ),
  buildToolSpec(
    "get_source",
    "读取单个网站来源的完整配置、游标、统计与租约状态",
    "sources:read",
    getSourceInputSchema,
  ),
  buildToolSpec(
    "update_source_profile",
    "在租约内写回站点探查得到的 RSS、频道、白名单域名、详情选择器与技能版本（带乐观锁与 PSL 域名校验）",
    "sources:profile",
    updateSourceProfileInputSchema,
  ),
  buildToolSpec(
    "claim_due_sources",
    "原子领取当前工作空间到期且未加锁的 MCP 网站来源并发放租约，返回配置与游标",
    "sync:claim",
    claimDueSourcesInputSchema,
  ),
  buildToolSpec(
    "renew_lease",
    "为正在采集的长任务续租（单次同步累计租约时长上限 60 分钟）",
    "sync:claim",
    renewLeaseInputSchema,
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
    "结束一次来源同步，释放租约、推进游标并计算下次采集时间",
    "sync:claim",
    completeSourceSyncInputSchema,
  ),
  buildToolSpec(
    "report_source_error",
    "上报来源采集失败并释放租约，由服务端按退避矩阵设置下次重试时间",
    "sync:claim",
    reportSourceErrorInputSchema,
  ),
  buildToolSpec(
    "search_documents",
    "按关键词、来源与发布时间检索当前工作空间已入库文章元数据（不返回正文）",
    "documents:read",
    searchDocumentsInputSchema,
  ),
  buildToolSpec(
    "get_document",
    "读取单篇已入库文章的元数据，可选返回截断至 200KB 内的 Markdown 正文",
    "documents:read",
    getDocumentInputSchema,
  ),
];

export const MCP_TOOL_BY_NAME = new Map<string, McpToolSpec>(
  MCP_TOOLS.map((tool) => [tool.name, tool]),
);
