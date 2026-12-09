import * as fs from "node:fs";
import * as path from "node:path";
import { formatPeriodScopeLabel } from "../../reports/report-period";
import { REPORT_TYPE_LABELS, ReportPeriodScope, ReportType } from "../../reports/reports.types";

export interface ReportAgentPromptVariablesInput {
  reportType: ReportType;
  periodScope?: ReportPeriodScope;
  suggestedTitle: string;
  userReportPrompt: string;
  startIso: string;
  endIso: string;
  timezone?: string;
  currentTimeLabel: string;
  groupIds: string[];
  groupNames: string[];
  maxDocuments: number;
}

const SYSTEM_PROMPT_FILE = "report-agent.system.md";
const USER_PROMPT_FILE = "report-agent.user.md";

function readPromptTemplateFile(fileName: string): string {
  const candidates = [
    path.join(__dirname, fileName),
    path.resolve(__dirname, "../../../src/agent/prompts", fileName),
    path.resolve(process.cwd(), "src/agent/prompts", fileName),
    path.resolve(process.cwd(), "apps/api/src/agent/prompts", fileName),
  ];
  for (const filePath of candidates) {
    if (fs.existsSync(filePath)) {
      return fs.readFileSync(filePath, "utf8").replace(/\r\n/g, "\n").trim();
    }
  }
  throw new Error(`找不到报告 Agent 提示词模板文件：${fileName}`);
}

/**
 * 单遍占位符替换，避免替换值自身包含 `{{...}}` 时被二次展开。
 */
export function renderPromptTemplate(
  template: string,
  variables: Record<string, string>,
): string {
  return template.replace(/\{\{([a-z0-9_]+)\}\}/gi, (match, key: string) =>
    Object.prototype.hasOwnProperty.call(variables, key) ? variables[key] : match,
  );
}

export function buildReportAgentPrompts(input: ReportAgentPromptVariablesInput): {
  systemPrompt: string;
  userPrompt: string;
} {
  const reportLabel = REPORT_TYPE_LABELS[input.reportType];
  const groupsText =
    input.groupIds.length > 0
      ? input.groupIds
          .map((id, idx) => (input.groupNames[idx] ? `${input.groupNames[idx]}（${id}）` : id))
          .join("、")
      : "全部分组（不限制 --group）";
  const groupFlag = input.groupIds.length > 0 ? ` --group ${input.groupIds.join(",")}` : "";
  const searchLimit = Math.min(Math.max(Math.trunc(input.maxDocuments), 1), 100);
  const initialSearchCmd = `intel articles search --after ${input.startIso} --before ${input.endIso}${groupFlag} --limit ${searchLimit}`;
  const periodScopeLabel = formatPeriodScopeLabel(input.reportType, input.periodScope ?? "current");
  const timezone = input.timezone?.trim() || "Asia/Shanghai";

  const systemPrompt = readPromptTemplateFile(SYSTEM_PROMPT_FILE);
  const userTemplate = readPromptTemplateFile(USER_PROMPT_FILE);
  const userPrompt = renderPromptTemplate(userTemplate, {
    report_label: reportLabel,
    report_type: input.reportType,
    period_scope_label: periodScopeLabel,
    suggested_title: input.suggestedTitle,
    start_iso: input.startIso,
    end_iso: input.endIso,
    timezone,
    current_time: input.currentTimeLabel,
    groups_text: groupsText,
    max_documents: String(input.maxDocuments),
    user_report_prompt: input.userReportPrompt.trim(),
    initial_search_cmd: initialSearchCmd,
  }).trim();

  return { systemPrompt, userPrompt };
}
