"use client";

import { useMemo, useState, type FormEvent } from "react";
import { api } from "../../lib/api";
import { REPORT_TYPE_BADGE_CLASS, REPORT_TYPE_LABELS, REPORT_TYPES } from "../../lib/markdown";
import {
  formatManualWindowPreview,
  getManualScopeOptions,
} from "../../lib/report-period";
import {
  cloneEntryConfig,
  createEmptyEntryConfig,
  getPromptItemKind,
  isPromptEntryEqual,
  resolveEffectivePromptFromEntry,
  syncPeriodValuesInTemplate,
} from "../../lib/report-prompt-templates";
import type {
  Group,
  Report,
  ReportPeriodScope,
  ReportPromptConfig,
  ReportPromptEntryConfig,
  ReportPromptProfile,
  ReportType,
} from "../../lib/types";
import { ReportPromptSingleTypeEditor } from "../settings/ReportPromptsSettingsSection";
import { SparkleIcon } from "../ui/Icons";
import { Modal } from "../ui/Modal";
import { useToast } from "../ui/ToastProvider";

const GENERATE_PERIOD_LABELS: Record<ReportType, string> = {
  daily: "日报",
  weekly: "周报",
  monthly: "月报",
  quarterly: "季报",
  yearly: "年报",
};

function firstTemplateId(config: ReportPromptConfig | null): string | null {
  return config?.templates.find((item) => getPromptItemKind(item) === "template")?.id ?? null;
}

function buildEntryFromProfile(
  profile: ReportPromptProfile,
  config: ReportPromptConfig,
): ReportPromptEntryConfig {
  return {
    mode: profile.mode,
    fulltext: profile.fulltext || profile.renderedPrompt || config.defaults[profile.reportType],
    templateId: profile.templateId ?? firstTemplateId(config),
    templateValues: { ...profile.templateValues },
  };
}

function buildDefaultEntryForType(
  reportType: ReportType,
  config: ReportPromptConfig | null,
): ReportPromptEntryConfig {
  if (!config) return createEmptyEntryConfig();
  return {
    mode: "fulltext",
    fulltext: config.defaults[reportType],
    templateId: firstTemplateId(config),
    templateValues: {},
  };
}

function toggleGroup(list: string[], id: string): string[] {
  return list.includes(id) ? list.filter((item) => item !== id) : [...list, id];
}

export function GenerateReportModal({
  promptConfig,
  groups,
  initialProfileId,
  onClose,
  onGenerated,
}: {
  promptConfig: ReportPromptConfig | null;
  groups: Group[];
  initialProfileId?: string | null;
  onClose: () => void;
  onGenerated: (report: Report) => void;
}) {
  const { toast } = useToast();
  const profiles = promptConfig?.profiles ?? [];
  const builtinPlainPrompts = useMemo(
    () =>
      (promptConfig?.templates ?? []).filter(
        (item) => item.builtin && getPromptItemKind(item) === "fulltext",
      ),
    [promptConfig],
  );
  const profileMap = useMemo(() => new Map(profiles.map((item) => [item.id, item])), [profiles]);
  const builtinPlainMap = useMemo(
    () => new Map(builtinPlainPrompts.map((item) => [item.id, item])),
    [builtinPlainPrompts],
  );

  const initialProfile =
    (initialProfileId ? profileMap.get(initialProfileId) : null) ??
    (initialProfileId === undefined ? profiles[0] ?? null : null);
  const initialBuiltinPrompt =
    !initialProfile
      ? (initialProfileId ? builtinPlainMap.get(initialProfileId) : null) ??
        builtinPlainPrompts[0] ??
        null
      : null;

  const [profileId, setProfileId] = useState<string>(
    initialProfile?.id ?? initialBuiltinPrompt?.id ?? "",
  );
  const [reportType, setReportType] = useState<ReportType>(initialProfile?.reportType ?? "daily");
  const [periodScope, setPeriodScope] = useState<ReportPeriodScope>("current");
  const [groupIds, setGroupIds] = useState<string[]>(initialProfile?.groupIds ?? []);
  const [entry, setEntry] = useState<ReportPromptEntryConfig>(() => {
    if (initialProfile && promptConfig) {
      return buildEntryFromProfile(initialProfile, promptConfig);
    }
    if (initialBuiltinPrompt && promptConfig) {
      return {
        mode: "fulltext",
        fulltext: initialBuiltinPrompt.content,
        templateId: firstTemplateId(promptConfig),
        templateValues: {},
      };
    }
    return buildDefaultEntryForType(initialProfile?.reportType ?? "daily", promptConfig);
  });
  const [promptExpanded, setPromptExpanded] = useState(false);
  const [generating, setGenerating] = useState(false);

  const selectedProfile = profileId ? profileMap.get(profileId) ?? null : null;
  const selectedBuiltinPrompt = profileId ? builtinPlainMap.get(profileId) ?? null : null;
  const defaultPrompt = promptConfig?.defaults[reportType] ?? "";
  const baseEntry = useMemo(() => {
    if (!promptConfig) return createEmptyEntryConfig();
    if (selectedProfile) return buildEntryFromProfile(selectedProfile, promptConfig);
    if (selectedBuiltinPrompt) {
      return {
        mode: "fulltext" as const,
        fulltext: selectedBuiltinPrompt.content,
        templateId: firstTemplateId(promptConfig),
        templateValues: {},
      };
    }
    return buildDefaultEntryForType(reportType, promptConfig);
  }, [promptConfig, reportType, selectedBuiltinPrompt, selectedProfile]);

  const isPromptModified =
    Boolean(promptConfig) && !isPromptEntryEqual(entry, baseEntry, defaultPrompt);

  const resolvedPromptPreview = promptConfig
    ? resolveEffectivePromptFromEntry(entry, promptConfig.templates, defaultPrompt, reportType)
    : "";

  const activeTemplateName = useMemo(() => {
    if (!promptConfig || entry.mode !== "template") return null;
    return promptConfig.templates.find((item) => item.id === entry.templateId)?.name ?? null;
  }, [entry.mode, entry.templateId, promptConfig]);

  function handleSelectProfile(nextProfileId: string) {
    setProfileId(nextProfileId);
    if (!promptConfig) return;
    if (nextProfileId) {
      const target = profileMap.get(nextProfileId);
      if (target) {
        setReportType(target.reportType);
        setGroupIds(target.groupIds ?? []);
        setEntry(buildEntryFromProfile(target, promptConfig));
        return;
      }
      const builtinTarget = builtinPlainMap.get(nextProfileId);
      if (builtinTarget) {
        setGroupIds([]);
        setEntry({
          mode: "fulltext",
          fulltext: builtinTarget.content,
          templateId: firstTemplateId(promptConfig),
          templateValues: {},
        });
        return;
      }
    }
    setGroupIds([]);
    setEntry(buildDefaultEntryForType(reportType, promptConfig));
  }

  function handleSelectType(nextType: ReportType) {
    const prevDefault = promptConfig?.defaults[reportType] ?? "";
    const nextDefault = promptConfig?.defaults[nextType] ?? "";
    setReportType(nextType);
    if (!promptConfig) return;
    setEntry((curr) => {
      const tpl =
        promptConfig.templates.find((item) => item.id === curr.templateId) ??
        promptConfig.templates[0];
      const shouldReplaceFulltext =
        !selectedProfile && (!curr.fulltext.trim() || curr.fulltext.trim() === prevDefault.trim());
      return {
        ...curr,
        fulltext: shouldReplaceFulltext ? nextDefault : curr.fulltext,
        templateValues: syncPeriodValuesInTemplate(tpl, curr.templateValues, nextType),
      };
    });
  }

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    setGenerating(true);
    try {
      const payload: {
        reportType: ReportType;
        periodScope: ReportPeriodScope;
        groupIds: string[];
        promptId?: string;
        systemPrompt?: string;
        promptConfig?: ReportPromptEntryConfig;
      } = {
        reportType,
        periodScope,
        groupIds,
      };
      if (profileId) {
        payload.promptId = profileId;
      }
      if (promptConfig && (isPromptModified || !profileId)) {
        if (entry.mode === "template" && entry.templateId) {
          payload.promptConfig = {
            mode: "template",
            fulltext: entry.fulltext,
            templateId: entry.templateId,
            templateValues: entry.templateValues,
          };
        } else {
          const resolved = resolveEffectivePromptFromEntry(
            entry,
            promptConfig.templates,
            defaultPrompt,
            reportType,
          );
          if (isPromptModified || resolved !== defaultPrompt) {
            payload.systemPrompt = resolved;
          }
        }
      }
      const report = await api<Report>("/v1/reports/generate", {
        method: "POST",
        body: JSON.stringify(payload),
      });
      if (report.status === "failed") {
        toast(report.error || "报告生成失败，请检查 LLM 配置", "error");
      } else if (report.status === "pending") {
        toast(`已提交后台生成，《${report.title}》正由 Agent 检索撰写中…`);
      } else {
        toast(`《${report.title}》已生成并归档`);
      }
      onGenerated(report);
    } catch (error) {
      toast((error as Error).message, "error");
    } finally {
      setGenerating(false);
    }
  }

  return (
    <Modal
      title="立即生成市场报告"
      wide={promptExpanded}
      onClose={onClose}
      footer={(
        <>
          <button type="button" className="btn btn-secondary" onClick={onClose}>
            取消
          </button>
          <button
            type="submit"
            form="generate-report-confirm-form"
            className="btn btn-primary"
            disabled={generating}
          >
            <SparkleIcon />
            <span>{generating ? "正在提交任务…" : "开始生成"}</span>
          </button>
        </>
      )}
    >
      <form
        id="generate-report-confirm-form"
        onSubmit={(event) => void handleSubmit(event)}
        style={{ display: "flex", flexDirection: "column", gap: 16 }}
      >
        {(profiles.length > 0 || builtinPlainPrompts.length > 0) && (
          <div>
            <label className="field-label" htmlFor="gen-scheme-select">
              <span>选择报告方案 / 系统预置提示词</span>
              {selectedProfile && (
                <span className={`badge ${REPORT_TYPE_BADGE_CLASS[selectedProfile.reportType]}`}>
                  {REPORT_TYPE_LABELS[selectedProfile.reportType]}
                </span>
              )}
              {!selectedProfile && selectedBuiltinPrompt && (
                <span className="badge badge-emerald">系统预置</span>
              )}
            </label>
            <select
              id="gen-scheme-select"
              className="select"
              value={profileId}
              onChange={(event) => handleSelectProfile(event.target.value)}
            >
              {profiles.length > 0 && (
                <optgroup label="当前空间报告方案">
                  {profiles.map((profile) => (
                    <option key={profile.id} value={profile.id}>
                      {profile.name}（{REPORT_TYPE_LABELS[profile.reportType]} ·{" "}
                      {profile.mode === "template" ? "模板" : "纯文本"}）
                    </option>
                  ))}
                </optgroup>
              )}
              {builtinPlainPrompts.length > 0 && (
                <optgroup label="系统预置提示词">
                  {builtinPlainPrompts.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.name}（系统预置）
                    </option>
                  ))}
                </optgroup>
              )}
            </select>
          </div>
        )}

        <div>
          <span className="field-label">报告周期</span>
          <div className="pill-row">
            {REPORT_TYPES.map((key) => (
              <button
                key={key}
                type="button"
                className={`filter-pill ${reportType === key ? "active" : ""}`}
                onClick={() => handleSelectType(key)}
              >
                {GENERATE_PERIOD_LABELS[key]}
              </button>
            ))}
          </div>
        </div>

        <div>
          <span className="field-label">统计范围</span>
          <div className="pill-row">
            {getManualScopeOptions(reportType).map((option) => (
              <button
                key={option.value}
                type="button"
                className={`filter-pill ${periodScope === option.value ? "active" : ""}`}
                onClick={() => setPeriodScope(option.value)}
              >
                {option.shortLabel}
              </button>
            ))}
          </div>
          <span className="field-hint">
            统计区间（Asia/Shanghai）：{formatManualWindowPreview(reportType, periodScope)}
          </span>
        </div>

        <div>
          <span className="field-label">
            <span>覆盖研究分组</span>
            <span style={{ fontWeight: 400, color: "var(--ink-3)" }}>
              {groupIds.length ? `已选 ${groupIds.length} 个分组` : "不勾选则覆盖全部分组"}
            </span>
          </span>
          {groups.length > 0 ? (
            <div className="check-grid">
              {groups.map((group) => (
                <label key={group.id} className="check-card">
                  <input
                    type="checkbox"
                    checked={groupIds.includes(group.id)}
                    onChange={() => setGroupIds((curr) => toggleGroup(curr, group.id))}
                  />
                  <span style={{ width: 8, height: 8, borderRadius: "50%", background: group.color }} />
                  <span>{group.name}</span>
                </label>
              ))}
            </div>
          ) : (
            <div style={{ fontSize: 13, color: "var(--ink-3)" }}>
              当前暂无研究分组，将汇总全部已入库文章。
            </div>
          )}
        </div>

        {promptConfig && (
          <div className="generate-prompt-summary">
            <div className="generate-prompt-summary-head">
              <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap", minWidth: 0 }}>
                <strong style={{ fontSize: 13, color: "var(--ink-2)" }}>本次系统提示词</strong>
                <span
                  className={`badge ${
                    isPromptModified
                      ? "badge-amber"
                      : selectedProfile || selectedBuiltinPrompt
                        ? "badge-emerald"
                        : "badge-neutral"
                  }`}
                >
                  {isPromptModified
                    ? "已临时微调"
                    : selectedProfile
                      ? activeTemplateName
                        ? `模板 · ${activeTemplateName}`
                        : "方案自定义"
                      : selectedBuiltinPrompt
                        ? `系统预置 · ${selectedBuiltinPrompt.name}`
                        : "纯文本提示词"}
                </span>
              </div>
              <div style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
                {isPromptModified && (
                  <button
                    type="button"
                    className="btn btn-ghost btn-xs"
                    onClick={() => setEntry(cloneEntryConfig(baseEntry))}
                  >
                    还原
                  </button>
                )}
                <button
                  type="button"
                  className="btn btn-soft btn-xs"
                  onClick={() => setPromptExpanded((curr) => !curr)}
                >
                  {promptExpanded ? "收起微调" : "查看 / 临时微调"}
                </button>
              </div>
            </div>

            {!promptExpanded ? (
              <p className="prompt-profile-excerpt" style={{ marginTop: 6 }}>
                {resolvedPromptPreview}
              </p>
            ) : (
              <div style={{ marginTop: 12 }}>
                <ReportPromptSingleTypeEditor
                  reportType={reportType}
                  entry={entry}
                  defaultPrompt={defaultPrompt}
                  templates={promptConfig.templates}
                  compact
                  disabled={generating}
                  titleLabel="临时微调本次提示词（不影响原方案）"
                  statusLabelOverride={isPromptModified ? "本次已微调" : "跟随方案"}
                  statusToneOverride={isPromptModified ? "amber" : "emerald"}
                  onChange={setEntry}
                  onReportTypeSync={handleSelectType}
                />
              </div>
            )}
          </div>
        )}
      </form>
    </Modal>
  );
}
