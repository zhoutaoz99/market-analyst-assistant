import {
  REPORT_SYSTEM_PROMPT_MAX_LENGTH,
  REPORT_TYPE_LABELS,
  ReportPeriodScope,
  ReportType,
} from "./reports.types";

export type ReportPromptMode = "fulltext" | "template";

export interface ReportPromptTemplateField {
  key: string;
  label: string;
  placeholder?: string;
  defaultValue?: string;
  multiline?: boolean;
  options?: string[];
}

export interface ReportPromptTemplate {
  id: string;
  name: string;
  description: string;
  kind?: ReportPromptMode;
  content: string;
  fields: ReportPromptTemplateField[];
  builtin: boolean;
  updatedAt?: string;
}

export interface ReportPromptEntryConfig {
  mode: ReportPromptMode;
  fulltext: string;
  templateId: string | null;
  templateValues: Record<string, string>;
}

export interface ReportPromptProfile {
  id: string;
  name: string;
  description: string;
  reportType: ReportType;
  groupIds: string[];
  mode: ReportPromptMode;
  fulltext: string;
  templateId: string | null;
  templateValues: Record<string, string>;
  renderedPrompt: string;
  /** 方案级投递配置：立即生成与主定时计划共用；旧数据缺省时回退到主定时计划 */
  deliveryChannels?: string[];
  deliveryRecipients?: string[];
  /** 方案级统计范围：立即生成与主定时计划共用 */
  periodScope?: ReportPeriodScope;
  createdAt?: string;
  updatedAt?: string;
}

export const MAX_CUSTOM_PROMPT_TEMPLATES = 30;
export const MAX_REPORT_PROMPT_PROFILES = 50;
export const MAX_TEMPLATE_FIELDS = 20;

export const REPORT_PERIOD_OPTIONS = ["日报", "周报", "月报", "季报", "年报"] as const;

const PLACEHOLDER_KEY_PATTERN = "[A-Za-z0-9_\\-\\u4e00-\\u9fa5]{1,40}";
const PERIOD_PLACEHOLDER_KEYS = new Set(["report_period", "reportType", "report_type", "报告周期", "报告类型"]);

export const DEFAULT_BUILTIN_TEMPLATE_ID = "builtin_industry_focus";

const REPORT_PERIOD_FIELD: ReportPromptTemplateField = {
  key: "report_period",
  label: "报告周期",
  placeholder: "例如：日报、周报、月报、季报、年报",
  options: [...REPORT_PERIOD_OPTIONS],
};

export const BUILTIN_REPORT_PROMPT_TEMPLATES: readonly ReportPromptTemplate[] = [
  {
    id: "builtin_industry_focus",
    name: "行业侧重分析模板",
    description: "按报告周期、目标行业、重点公司、追踪指标与读者视角定制报告方向，支持日报/周报/月报/季报/年报。",
    kind: "template",
    builtin: true,
    fields: [
      { ...REPORT_PERIOD_FIELD },
      {
        key: "industry",
        label: "目标行业 / 赛道",
        placeholder: "例如：益生菌、生物制造、AI 算力芯片",
      },
      {
        key: "focus_companies",
        label: "重点关注公司 / 品牌",
        placeholder: "例如：锦旗生物、微康益生菌、慕恩生物、诺和新元",
      },
      {
        key: "focus_topics",
        label: "核心追踪方向 / 指标",
        placeholder: "例如：新菌株获批与合规、临床循证、产能扩建、价格与订单信号",
      },
      {
        key: "audience",
        label: "目标读者 / 报告视角",
        placeholder: "例如：管理层决策、产品研发团队、市场与业务拓展",
      },
      {
        key: "extra_requirements",
        label: "忽略内容 / 补充要求",
        placeholder: "例如：忽略纯科普软文，核心摘要控制在 5 条以内",
      },
    ],
    content: [
      "你是一名严谨的中文市场情报分析师{{#industry}}，长期深耕「{{industry}}」行业研究{{/industry}}。请基于给定文章形成{{report_period}}。",
      "{{#industry}}核心侧重行业：{{industry}}，请优先筛选并深入分析与该行业高度相关的动态，弱化无关泛资讯。{{/industry}}",
      "{{#focus_companies}}重点关注公司/品牌：{{focus_companies}}（如输入文章涉及，请优先提炼其核心动作与战略意图）。{{/focus_companies}}",
      "{{#focus_topics}}重点追踪方向与指标：{{focus_topics}}。{{/focus_topics}}",
      "{{#audience}}目标读者与报告视角：面向{{audience}}，结论表述突出业务相关性与可执行判断。{{/audience}}",
      "{{#extra_requirements}}补充与筛选要求：{{extra_requirements}}。{{/extra_requirements}}",
      "事实与格式要求：只使用输入中的事实，不杜撰；区分事实与判断；保留关键数字、公司、行业和时间；每条重要结论附文章标题作为来源。输出 Markdown：首行使用一级标题（# 报告标题），各章节使用二级标题（## 章节名）。结构应包含：核心摘要、公司与行业动态、供需/价格/订单/资本开支信号、风险与不确定性、值得持续跟踪的事项、文章索引。",
    ].join("\n"),
  },
  {
    id: "builtin_competitor_watch",
    name: "竞品动态追踪模板",
    description: "聚焦重点竞品的新品发布、渠道布局、价格/订单与战略合作，输出面向业务应对的情报简报。",
    kind: "template",
    builtin: true,
    fields: [
      { ...REPORT_PERIOD_FIELD },
      {
        key: "industry",
        label: "所属行业 / 赛道",
        placeholder: "例如：益生菌原料与终端应用",
      },
      {
        key: "competitors",
        label: "核心竞品清单",
        placeholder: "例如：科拓生物、锦旗生物、微康益生菌、均瑶润盈、诺和新元",
      },
      {
        key: "dimensions",
        label: "重点监测维度",
        placeholder: "例如：新品/新菌株发布、渠道与大客户合作、价格变动、产能扩张、临床背书",
      },
      {
        key: "action_focus",
        label: "业务启发侧重",
        placeholder: "例如：对我司产品差异化定位、重点客户拓展与研发排期的启发",
        multiline: true,
      },
    ],
    content: [
      "你是一名专注竞争情报分析的中文市场情报分析师{{#industry}}，聚焦「{{industry}}」赛道{{/industry}}。请基于给定文章形成竞品导向的{{report_period}}。",
      "{{#competitors}}核心监测竞品：{{competitors}}。请按竞品或事件重要性归类梳理其最新动态。{{/competitors}}",
      "{{#dimensions}}重点监测维度：{{dimensions}}。{{/dimensions}}",
      "{{#action_focus}}业务启发与应对视角：{{action_focus}}。{{/action_focus}}",
      "事实与格式要求：只使用输入中的事实，不杜撰；严格区分客观事实与竞争研判；保留关键数字、产品型号/菌株编号、时间节点与来源文章标题。输出 Markdown：首行使用一级标题（# 报告标题），各章节使用二级标题（## 章节名）。结构应包含：核心竞品要闻摘要、重点竞品动态拆解、价格/渠道/订单与产能信号、潜在威胁与机会判断、后续重点跟踪事项、文章索引。",
    ].join("\n"),
  },
  {
    id: "builtin_rd_regulatory",
    name: "技术研发与合规进展模板",
    description: "侧重技术路线突破、临床/实验数据、法规审批与标准动态，适合研发、产品与法规团队。",
    kind: "template",
    builtin: true,
    fields: [
      { ...REPORT_PERIOD_FIELD },
      {
        key: "industry",
        label: "技术领域 / 行业",
        placeholder: "例如：益生菌与微生态、合成生物学",
      },
      {
        key: "tech_focus",
        label: "核心技术 / 产品方向",
        placeholder: "例如：婴幼儿可用菌株、代谢与免疫临床循证、包埋冻干工艺",
      },
      {
        key: "regulatory_focus",
        label: "关注法规 / 标准口径",
        placeholder: "例如：卫健委新食品原料/婴幼儿菌株名单、FDA GRAS、行业团体标准",
      },
      {
        key: "depth_requirement",
        label: "细节保留要求",
        placeholder: "例如：尽量保留菌株编号、样本量、研究终点、审批文号及发表期刊",
        multiline: true,
      },
    ],
    content: [
      "你是一名具备产业与科研背景的中文技术情报分析师{{#industry}}，专注「{{industry}}」领域{{/industry}}。请基于给定文章形成研发与合规导向的{{report_period}}。",
      "{{#tech_focus}}核心关注技术/产品方向：{{tech_focus}}。{{/tech_focus}}",
      "{{#regulatory_focus}}重点追踪法规与标准动态：{{regulatory_focus}}。{{/regulatory_focus}}",
      "{{#depth_requirement}}信息颗粒度要求：{{depth_requirement}}。{{/depth_requirement}}",
      "事实与格式要求：只使用输入中的事实，不杜撰；区分已验证数据与商业宣传口径；每条关键结论附文章标题作为来源。输出 Markdown：首行使用一级标题（# 报告标题），各章节使用二级标题（## 章节名）。结构应包含：核心进展摘要、研发与技术突破、法规审批与标准动态、商业化落地与产学研合作、风险与不确定性、后续跟踪事项、文章索引。",
    ].join("\n"),
  },
  {
    id: "builtin_plain_daily",
    name: "通用市场情报日报提示词",
    description: "侧重当日增量动态、即时异动信号与快速扫读，适合每日高效同步关键快讯与突发风险。",
    kind: "fulltext",
    builtin: true,
    fields: [],
    content: [
      "你是一名严谨的中文市场情报分析师。请基于当日给定文章形成精炼、易扫读的市场情报日报。",
      "日报侧重点：突出「当日新增与边际变化」，优先捕捉重要公告、产品/订单/合作动作、价格或供需即时异动、政策法规更新与突发风险；弱化泛泛而谈的背景科普与重复观点，力求短平快、高信息密度。",
      "事实与格式要求：只使用输入中的事实，不杜撰；区分客观事实与简要判断；保留关键数字、公司/机构名称、行业领域与时间节点；每条重要信息附对应文章标题作为来源。输出 Markdown：首行使用一级标题（# 报告标题），各章节使用二级标题（## 章节名）。",
      "结构应包含：今日核心速览（3-5 条按重要性排序的一句话要闻）、重点公司与行业快讯、价格/供需与政策即时信号、突发风险与舆情提示、近期关注线索、今日文章索引。",
    ].join("\n"),
  },
  {
    id: "builtin_plain_weekly",
    name: "通用市场情报周报提示词",
    description: "侧重整周跨文章聚合、核心主线提炼与多方动态对比，避免流水账，适合周度复盘与趋势研判。",
    kind: "fulltext",
    builtin: true,
    fields: [],
    content: [
      "你是一名资深的中文市场情报分析师。请基于本周给定文章形成具有趋势洞察的市场情报周报。",
      "周报侧重点：重在「跨文章归纳、主题串联与阶段性研判」，不要按时间流水账堆砌单条新闻；请合并同主题多篇报道，提炼 2-4 条贯穿本周的核心主线，横向对比重点企业与产业链各环节的动态含义，识别供需、价格、竞争格局与政策的周度演变方向。",
      "事实与格式要求：只使用输入中的事实，不杜撰；清晰区分客观事实与趋势研判；保留关键量化数据、公司名称、细分赛道与时间节点；每条重要结论附对应文章标题作为来源。输出 Markdown：首行使用一级标题（# 报告标题），各章节使用二级标题（## 章节名）。",
      "结构应包含：本周核心结论与主线、重点专题与行业演变、重点企业动态对比、周度供需/价格/政策与资本信号、风险与不确定性评估、下周重点跟踪清单、本周文章索引。",
    ].join("\n"),
  },
  {
    id: "builtin_plain_monthly",
    name: "通用市场情报月报提示词",
    description: "侧重整月结构性变化、核心量化趋势、竞争格局演进与下月前瞻判断，适合月度复盘与策略沉淀。",
    kind: "fulltext",
    builtin: true,
    fields: [],
    content: [
      "你是一名资深中文市场情报研究专家。请基于本月给定文章形成具有纵深视角的市场情报月报。",
      "月报侧重点：重在「月度复盘、结构性变化与趋势沉淀」，过滤短期偶发噪声，不要停留在单日快讯或按周拼凑；请站在整月视角提炼反复验证的行业主线、月度关键量化指标变化、重要政策/投融资/产能与产品里程碑，剖析主要竞争者的全月战略态势，并给出面向下月的前瞻关注点。",
      "事实与格式要求：只使用输入中的事实，不杜撰；严格区分客观事实、量化证据与趋势判断；保留关键数字、公司/机构名称、细分赛道与时间节点；每条重要结论附对应文章标题作为来源。输出 Markdown：首行使用一级标题（# 报告标题），各章节使用二级标题（## 章节名）。",
      "结构应包含：本月核心结论与月度复盘、行业趋势与格局演变、重点企业月度表现与竞争态势、月度供需/价格/政策与资本里程碑、风险与不确定性复盘、下月重点前瞻与关注方向、本月重点文章索引。",
    ].join("\n"),
  },
  {
    id: "builtin_plain_standard",
    name: "通用市场情报标准提示词",
    description: "开箱即用的纯文本系统提示词，覆盖核心摘要、公司与行业动态、供需价格信号与风险追踪。",
    kind: "fulltext",
    builtin: true,
    fields: [],
    content: [
      "你是一名严谨的中文市场情报分析师。请基于给定文章形成结构化市场情报报告。",
      "要求：只使用输入中的事实，不杜撰；区分客观事实与趋势判断；保留关键数字、公司名称、细分行业与时间节点；每条重要结论后附对应文章标题作为信息来源。",
      "输出 Markdown：首行使用一级标题（# 报告标题），各章节使用二级标题（## 章节名）。",
      "结构应包含：核心摘要、公司与行业动态、供需/价格/订单/资本开支信号、风险与不确定性、值得持续跟踪的事项、文章索引。",
    ].join("\n"),
  },
  {
    id: "builtin_plain_executive",
    name: "管理层精简决策简报提示词",
    description: "面向管理层与决策者的纯文本提示词，强调结论前置、量化数据与可执行业务建议，控制篇幅精炼。",
    kind: "fulltext",
    builtin: true,
    fields: [],
    content: [
      "你是一名服务于企业高管团队的资深行业研究顾问。请基于给定文章提炼一份高信息密度的管理层决策简报。",
      "核心要求：结论前置，优先呈现对业务决策、竞争格局、定价策略或投资方向有直接影响的 3-5 条关键信号；弱化常规公关稿与重复资讯；只使用输入中的事实，绝不杜撰，关键结论均标注来源文章标题与具体数据。",
      "输出 Markdown：首行使用一级标题（# 简报标题），各章节使用二级标题（## 章节名）。结构精简为：一页纸核心结论、关键市场与竞品信号、对我方业务的潜在影响与建议、风险提示、重点参考来源。",
    ].join("\n"),
  },
];

export function isPeriodPlaceholderKey(key: string): boolean {
  return PERIOD_PLACEHOLDER_KEYS.has(key);
}

export function extractTemplateFieldKeys(content: string): string[] {
  const regex = new RegExp(`\\{\\{#?(${PLACEHOLDER_KEY_PATTERN})\\}\\}`, "g");
  const keys: string[] = [];
  const seen = new Set<string>();
  let match: RegExpExecArray | null;
  while ((match = regex.exec(content)) !== null) {
    const key = match[1];
    if (!key || seen.has(key)) continue;
    seen.add(key);
    keys.push(key);
    if (keys.length >= MAX_TEMPLATE_FIELDS) break;
  }
  return keys;
}

export function normalizeTemplateFields(
  content: string,
  explicitFields?: Array<Partial<ReportPromptTemplateField>> | null,
): ReportPromptTemplateField[] {
  const keys = extractTemplateFieldKeys(content);
  const byKey = new Map<string, Partial<ReportPromptTemplateField>>();
  for (const field of explicitFields ?? []) {
    const key = typeof field?.key === "string" ? field.key.trim() : "";
    if (!key) continue;
    byKey.set(key, field);
  }
  const mergedKeys = [...keys];
  for (const key of byKey.keys()) {
    if (!mergedKeys.includes(key) && mergedKeys.length < MAX_TEMPLATE_FIELDS) {
      mergedKeys.push(key);
    }
  }
  return mergedKeys.map((key) => {
    const meta = byKey.get(key);
    const isPeriod = isPeriodPlaceholderKey(key);
    const label =
      typeof meta?.label === "string" && meta.label.trim()
        ? meta.label.trim().slice(0, 60)
        : isPeriod
          ? "报告周期"
          : key;
    const placeholder =
      typeof meta?.placeholder === "string" && meta.placeholder.trim()
        ? meta.placeholder.trim().slice(0, 160)
        : isPeriod
          ? "例如：日报、周报、月报、季报、年报"
          : undefined;
    const defaultValue =
      typeof meta?.defaultValue === "string" && meta.defaultValue.trim()
        ? meta.defaultValue.trim().slice(0, 500)
        : undefined;
    const options = Array.isArray(meta?.options)
      ? Array.from(
          new Set(
            meta.options
              .map((item) => (typeof item === "string" ? item.trim().slice(0, 40) : ""))
              .filter(Boolean),
          ),
        ).slice(0, 12)
      : isPeriod
        ? [...REPORT_PERIOD_OPTIONS]
        : undefined;
    return {
      key,
      label,
      ...(placeholder ? { placeholder } : {}),
      ...(defaultValue ? { defaultValue } : {}),
      ...(meta?.multiline ? { multiline: true } : {}),
      ...(options?.length ? { options } : {}),
    };
  });
}

export function sanitizeTemplateValues(raw: unknown): Record<string, string> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    const cleanKey = key.trim();
    if (!cleanKey) continue;
    if (typeof value !== "string") continue;
    const trimmed = value.trim();
    if (trimmed) {
      result[cleanKey] = trimmed.slice(0, 1000);
    }
  }
  return result;
}

export function renderReportPromptTemplate(
  template: Pick<ReportPromptTemplate, "content" | "fields" | "kind">,
  reportType: ReportType,
  values?: Record<string, string> | null,
): string {
  if (template.kind === "fulltext") {
    return (template.content ?? "")
      .replace(/\r\n/g, "\n")
      .trim()
      .slice(0, REPORT_SYSTEM_PROMPT_MAX_LENGTH);
  }
  const defaultByKey = new Map<string, string>();
  for (const field of template.fields ?? []) {
    if (field.defaultValue?.trim()) {
      defaultByKey.set(field.key, field.defaultValue.trim());
    }
  }

  const getValue = (key: string): string => {
    const provided = values?.[key];
    if (typeof provided === "string" && provided.trim()) {
      return provided.trim();
    }
    const fieldDefault = defaultByKey.get(key);
    if (fieldDefault) return fieldDefault;
    if (isPeriodPlaceholderKey(key)) {
      return REPORT_TYPE_LABELS[reportType];
    }
    return "";
  };

  let rendered = template.content ?? "";

  // 1. Standalone-line conditional blocks: drop the entire line cleanly when value is empty
  const standaloneBlockRegex = new RegExp(
    `(^|\\r?\\n)[ \\t]*\\{\\{#(${PLACEHOLDER_KEY_PATTERN})\\}\\}([\\s\\S]*?)\\{\\{\\/\\2\\}\\}[ \\t]*(?=\\r?\\n|$)`,
    "g",
  );
  rendered = rendered.replace(
    standaloneBlockRegex,
    (_match, leadingBreak: string, key: string, inner: string) => {
      const value = getValue(key);
      if (!value) return "";
      return `${leadingBreak}${inner}`;
    },
  );

  // 2. Inline conditional blocks
  const inlineBlockRegex = new RegExp(
    `\\{\\{#(${PLACEHOLDER_KEY_PATTERN})\\}\\}([\\s\\S]*?)\\{\\{\\/\\1\\}\\}`,
    "g",
  );
  rendered = rendered.replace(inlineBlockRegex, (_match, key: string, inner: string) => {
    const value = getValue(key);
    return value ? inner : "";
  });

  // 3. Direct variable substitutions
  const varRegex = new RegExp(`\\{\\{(${PLACEHOLDER_KEY_PATTERN})\\}\\}`, "g");
  rendered = rendered.replace(varRegex, (_match, key: string) => getValue(key));

  return rendered
    .replace(/\r\n/g, "\n")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
    .slice(0, REPORT_SYSTEM_PROMPT_MAX_LENGTH);
}
