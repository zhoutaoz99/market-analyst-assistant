import { REPORT_TYPE_LABELS, REPORT_TYPES } from "./markdown";
import type {
  ReportPromptConfigsMap,
  ReportPromptEntryConfig,
  ReportPromptMap,
  ReportPromptTemplate,
  ReportPromptTemplateField,
  ReportType,
} from "./types";

export const REPORT_PROMPT_MAX_LENGTH = 8000;
export const MAX_TEMPLATE_FIELDS = 20;
export const REPORT_PERIOD_OPTIONS = ["日报", "周报", "月报", "季报", "年报"] as const;

const PLACEHOLDER_KEY_PATTERN = "[A-Za-z0-9_\\-\\u4e00-\\u9fa5]{1,40}";
const PERIOD_PLACEHOLDER_KEYS = new Set(["report_period", "reportType", "report_type", "报告周期", "报告类型"]);

const LABEL_TO_REPORT_TYPE: Record<string, ReportType> = {
  日报: "daily",
  周报: "weekly",
  月报: "monthly",
  季报: "quarterly",
  年报: "yearly",
};

export const DEFAULT_CUSTOM_TEMPLATE_STARTER = [
  "你是一名严谨的中文市场情报分析师{{#行业}}，长期深耕「{{行业}}」领域研究{{/行业}}。请基于给定文章形成{{报告周期}}。",
  "{{#行业}}核心侧重行业：{{行业}}，优先筛选与该行业强相关的动态。{{/行业}}",
  "{{#重点公司}}重点关注公司与品牌：{{重点公司}}。{{/重点公司}}",
  "{{#关注指标}}核心追踪方向与指标：{{关注指标}}。{{/关注指标}}",
  "事实与格式要求：只使用输入中的事实，不杜撰；区分事实与判断；每条重要结论附文章标题作为来源。输出 Markdown：首行使用一级标题（# 报告标题），各章节使用二级标题（## 章节名）。结构应包含：核心摘要、公司与行业动态、关键信号、风险与不确定性、后续跟踪事项、文章索引。",
].join("\n");

export const DEFAULT_CUSTOM_FULLTEXT_STARTER = [
  "你是一名严谨的中文市场情报分析师。请基于给定文章形成结构化市场情报报告。",
  "要求：只使用输入中的事实，不杜撰；区分客观事实与趋势判断；保留关键数字、公司名称、细分行业与时间节点；每条重要结论后附文章标题作为来源。",
  "输出 Markdown：首行使用一级标题（# 报告标题），各章节使用二级标题（## 章节名）。结构包含：核心摘要、公司与行业动态、关键信号、风险与不确定性、后续跟踪事项、文章索引。",
].join("\n");

export function getPromptItemKind(item: Pick<ReportPromptTemplate, "kind"> | null | undefined): "template" | "fulltext" {
  return item?.kind === "fulltext" ? "fulltext" : "template";
}

export function isPeriodPlaceholderKey(key: string): boolean {
  return PERIOD_PLACEHOLDER_KEYS.has(key);
}

export function periodLabelToReportType(label: string): ReportType | null {
  return LABEL_TO_REPORT_TYPE[label.trim()] ?? null;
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

export function syncTemplateFieldsWithContent(
  content: string,
  existingFields: ReportPromptTemplateField[],
): ReportPromptTemplateField[] {
  const keys = extractTemplateFieldKeys(content);
  const byKey = new Map(existingFields.map((field) => [field.key, field]));
  return keys.map((key) => {
    const prev = byKey.get(key);
    if (prev) return prev;
    const isPeriod = isPeriodPlaceholderKey(key);
    return {
      key,
      label: isPeriod ? "报告周期" : key,
      placeholder: isPeriod ? "例如：日报、周报、月报、季报、年报" : "",
      defaultValue: "",
      multiline: false,
      ...(isPeriod ? { options: [...REPORT_PERIOD_OPTIONS] } : {}),
    };
  });
}

export function syncPeriodValuesInTemplate(
  template: Pick<ReportPromptTemplate, "fields"> | null | undefined,
  currentValues: Record<string, string>,
  nextReportType: ReportType,
): Record<string, string> {
  if (!template) return currentValues;
  const nextLabel = REPORT_TYPE_LABELS[nextReportType];
  let changed = false;
  const nextValues = { ...currentValues };
  for (const field of template.fields) {
    if (!isPeriodPlaceholderKey(field.key)) continue;
    const prevVal = nextValues[field.key]?.trim() ?? "";
    if (!prevVal || Boolean(periodLabelToReportType(prevVal))) {
      if (prevVal !== nextLabel) {
        nextValues[field.key] = nextLabel;
        changed = true;
      }
    }
  }
  return changed ? nextValues : currentValues;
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
      .slice(0, REPORT_PROMPT_MAX_LENGTH);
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

  const inlineBlockRegex = new RegExp(
    `\\{\\{#(${PLACEHOLDER_KEY_PATTERN})\\}\\}([\\s\\S]*?)\\{\\{\\/\\1\\}\\}`,
    "g",
  );
  rendered = rendered.replace(inlineBlockRegex, (_match, key: string, inner: string) => {
    const value = getValue(key);
    return value ? inner : "";
  });

  const varRegex = new RegExp(`\\{\\{(${PLACEHOLDER_KEY_PATTERN})\\}\\}`, "g");
  rendered = rendered.replace(varRegex, (_match, key: string) => getValue(key));

  return rendered
    .replace(/\r\n/g, "\n")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
    .slice(0, REPORT_PROMPT_MAX_LENGTH);
}

export function cloneEntryConfig(entry: ReportPromptEntryConfig): ReportPromptEntryConfig {
  return {
    mode: entry.mode,
    fulltext: entry.fulltext,
    templateId: entry.templateId,
    templateValues: { ...entry.templateValues },
  };
}

export function createEmptyEntryConfig(): ReportPromptEntryConfig {
  return {
    mode: "fulltext",
    fulltext: "",
    templateId: null,
    templateValues: {},
  };
}

export function createEmptyConfigsMap(): ReportPromptConfigsMap {
  const out = {} as ReportPromptConfigsMap;
  for (const type of REPORT_TYPES) {
    out[type] = createEmptyEntryConfig();
  }
  return out;
}

export function resolveEffectivePromptFromEntry(
  entry: ReportPromptEntryConfig,
  templates: ReportPromptTemplate[],
  defaultPrompt: string,
  reportType: ReportType,
): string {
  if (entry.mode === "template") {
    const template = templates.find((item) => item.id === entry.templateId) ?? templates[0];
    if (template) {
      const rendered = renderReportPromptTemplate(template, reportType, entry.templateValues);
      if (rendered) return rendered;
    }
  }
  return entry.fulltext.trim() || defaultPrompt;
}

function normalizeEntryForCompare(entry: ReportPromptEntryConfig, defaultPrompt: string) {
  const cleanedFulltext =
    entry.fulltext.trim() === defaultPrompt.trim() ? "" : entry.fulltext.trim();
  const cleanedValues = Object.fromEntries(
    Object.entries(entry.templateValues)
      .map(([k, v]) => [k, v.trim()] as const)
      .filter(([, v]) => Boolean(v))
      .sort(([a], [b]) => a.localeCompare(b)),
  );
  return {
    mode: entry.mode,
    fulltext: cleanedFulltext,
    templateId: entry.mode === "template" ? entry.templateId : null,
    templateValues: entry.mode === "template" ? cleanedValues : {},
  };
}

export function isPromptEntryEqual(
  left: ReportPromptEntryConfig,
  right: ReportPromptEntryConfig,
  defaultPrompt: string,
): boolean {
  return (
    JSON.stringify(normalizeEntryForCompare(left, defaultPrompt)) ===
    JSON.stringify(normalizeEntryForCompare(right, defaultPrompt))
  );
}

export function isPromptConfigsEqual(
  left: ReportPromptConfigsMap,
  right: ReportPromptConfigsMap,
  defaults: ReportPromptMap,
): boolean {
  return REPORT_TYPES.every((type) => isPromptEntryEqual(left[type], right[type], defaults[type]));
}
