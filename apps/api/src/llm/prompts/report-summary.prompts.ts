import * as fs from "node:fs";
import * as path from "node:path";

export interface ReportSummaryPromptInput {
  title: string;
  contentMarkdown: string;
  reportType?: string;
}

const SYSTEM_PROMPT_FILE = "report-summary.system.md";
const USER_PROMPT_FILE = "report-summary.user.md";
const MAX_REPORT_CONTENT_CHARS = 16000;

const REPORT_TYPE_ZH: Record<string, string> = {
  daily: "日报",
  weekly: "周报",
  monthly: "月报",
  quarterly: "季报",
  yearly: "年报",
};

function readPromptTemplateFile(fileName: string): string {
  const candidates = [
    path.join(__dirname, fileName),
    path.resolve(__dirname, "../../../src/llm/prompts", fileName),
    path.resolve(process.cwd(), "src/llm/prompts", fileName),
    path.resolve(process.cwd(), "apps/api/src/llm/prompts", fileName),
  ];
  for (const filePath of candidates) {
    if (fs.existsSync(filePath)) {
      return fs.readFileSync(filePath, "utf8").replace(/\r\n/g, "\n").trim();
    }
  }
  throw new Error(`找不到报告导读提示词模板文件：${fileName}`);
}

/**
 * 单遍占位符替换，避免正文包含 `{{...}}` 时被二次展开。
 */
function renderPromptTemplate(
  template: string,
  variables: Record<string, string>,
): string {
  return template.replace(/\{\{([a-z0-9_]+)\}\}/gi, (match, key: string) =>
    Object.prototype.hasOwnProperty.call(variables, key) ? variables[key] : match,
  );
}

export function buildReportSummaryPrompts(input: ReportSummaryPromptInput): {
  systemPrompt: string;
  userPrompt: string;
} {
  const reportLabel = input.reportType
    ? (REPORT_TYPE_ZH[input.reportType] ?? input.reportType)
    : "研报";
  const systemPrompt = readPromptTemplateFile(SYSTEM_PROMPT_FILE);
  const userTemplate = readPromptTemplateFile(USER_PROMPT_FILE);
  const userPrompt = renderPromptTemplate(userTemplate, {
    report_title: input.title.trim(),
    report_label: reportLabel,
    content_markdown: input.contentMarkdown.trim().slice(0, MAX_REPORT_CONTENT_CHARS),
  }).trim();

  return { systemPrompt, userPrompt };
}
