"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { api } from "../../lib/api";
import { REPORT_TYPE_BADGE_CLASS, REPORT_TYPE_LABELS } from "../../lib/markdown";
import {
  DEFAULT_CUSTOM_FULLTEXT_STARTER,
  DEFAULT_CUSTOM_TEMPLATE_STARTER,
  getPromptItemKind,
  isPeriodPlaceholderKey,
  periodLabelToReportType,
  renderReportPromptTemplate,
  REPORT_PERIOD_OPTIONS,
  REPORT_PROMPT_MAX_LENGTH,
  syncPeriodValuesInTemplate,
  syncTemplateFieldsWithContent,
} from "../../lib/report-prompt-templates";
import type {
  ReportPromptConfig,
  ReportPromptEntryConfig,
  ReportPromptMode,
  ReportPromptTemplate,
  ReportPromptTemplateField,
  ReportType,
} from "../../lib/types";
import { useConfirm } from "../ui/ConfirmDialog";
import { Drawer } from "../ui/Drawer";
import {
  CloseIcon,
  CopyIcon,
  EditIcon,
  ExternalIcon,
  PlusIcon,
  SparkleIcon,
  TrashIcon,
} from "../ui/Icons";
import { useToast } from "../ui/ToastProvider";

export { REPORT_PROMPT_MAX_LENGTH };

const STARTER_TEMPLATE_FIELDS: ReportPromptTemplateField[] = [
  {
    key: "报告周期",
    label: "报告周期",
    placeholder: "例如：日报、周报、月报、季报、年报",
    options: [...REPORT_PERIOD_OPTIONS],
  },
  { key: "行业", label: "目标行业 / 赛道", placeholder: "例如：益生菌、生物制造、AI 算力芯片" },
  { key: "重点公司", label: "重点关注公司 / 品牌", placeholder: "例如：锦旗生物、微康益生菌、慕恩生物" },
  { key: "关注指标", label: "核心追踪方向 / 指标", placeholder: "例如：新菌株获批、临床循证、价格与订单" },
];

const QUICK_INSERT_TOKENS: Array<{ label: string; snippet: string }> = [
  { label: "+ 报告周期", snippet: "{{报告周期}}" },
  { label: "+ 行业", snippet: "{{行业}}" },
  { label: "+ 重点公司", snippet: "{{#重点公司}}重点关注公司：{{重点公司}}。{{/重点公司}}" },
  { label: "+ 关注指标", snippet: "{{#关注指标}}重点追踪指标：{{关注指标}}。{{/关注指标}}" },
  { label: "+ 目标读者", snippet: "{{#目标读者}}目标读者：{{目标读者}}。{{/目标读者}}" },
  { label: "+ 忽略内容", snippet: "{{#忽略内容}}弱化或忽略：{{忽略内容}}。{{/忽略内容}}" },
];

interface TemplateUpsertResponse {
  template: ReportPromptTemplate;
  settings: ReportPromptConfig;
}

export function ReportPromptTemplateDrawer({
  editingTemplate,
  copySource,
  initialKind,
  reportType = "daily",
  onClose,
  onSaved,
}: {
  editingTemplate: ReportPromptTemplate | null;
  copySource?: ReportPromptTemplate | null;
  initialKind?: ReportPromptMode;
  reportType?: ReportType;
  onClose: () => void;
  onSaved: (template: ReportPromptTemplate, settings: ReportPromptConfig) => void;
}) {
  const { toast } = useToast();
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  const resolvedInitialKind: ReportPromptMode = editingTemplate
    ? getPromptItemKind(editingTemplate)
    : copySource
      ? getPromptItemKind(copySource)
      : initialKind ?? "fulltext";

  const initialContent =
    editingTemplate?.content ??
    copySource?.content ??
    (resolvedInitialKind === "fulltext"
      ? DEFAULT_CUSTOM_FULLTEXT_STARTER
      : DEFAULT_CUSTOM_TEMPLATE_STARTER);

  const initialFields = editingTemplate
    ? editingTemplate.fields.map((field) => ({ ...field }))
    : copySource
      ? copySource.fields.map((field) => ({ ...field }))
      : resolvedInitialKind === "fulltext"
        ? []
        : syncTemplateFieldsWithContent(DEFAULT_CUSTOM_TEMPLATE_STARTER, STARTER_TEMPLATE_FIELDS);

  const [kind, setKind] = useState<ReportPromptMode>(resolvedInitialKind);
  const [name, setName] = useState(
    editingTemplate?.name ?? (copySource ? `${copySource.name}（自定义）` : ""),
  );
  const [description, setDescription] = useState(
    editingTemplate?.description ?? copySource?.description ?? "",
  );
  const [content, setContent] = useState(initialContent);
  const [fields, setFields] = useState<ReportPromptTemplateField[]>(initialFields);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    const minHeight = kind === "fulltext" ? 210 : 180;
    const maxHeight = 520;
    const targetHeight = Math.min(Math.max(el.scrollHeight + 2, minHeight), maxHeight);
    el.style.height = `${targetHeight}px`;
    el.style.overflowY = el.scrollHeight + 2 > maxHeight ? "auto" : "hidden";
  }, [content, kind]);

  function handleKindChange(nextKind: ReportPromptMode) {
    if (nextKind === kind) return;
    setKind(nextKind);
    if (nextKind === "fulltext") {
      if (!content.trim() || content.trim() === DEFAULT_CUSTOM_TEMPLATE_STARTER.trim()) {
        setContent(DEFAULT_CUSTOM_FULLTEXT_STARTER);
      }
    } else {
      const nextContent =
        !content.trim() || content.trim() === DEFAULT_CUSTOM_FULLTEXT_STARTER.trim()
          ? DEFAULT_CUSTOM_TEMPLATE_STARTER
          : content;
      setContent(nextContent);
      setFields((curr) =>
        syncTemplateFieldsWithContent(
          nextContent,
          curr.length > 0 ? curr : STARTER_TEMPLATE_FIELDS,
        ),
      );
    }
  }

  function handleContentChange(nextContent: string) {
    setContent(nextContent);
    if (kind === "template") {
      setFields((curr) => syncTemplateFieldsWithContent(nextContent, curr));
    }
  }

  function insertSnippet(snippet: string) {
    const el = textareaRef.current;
    if (!el) {
      handleContentChange(content ? `${content}\n${snippet}` : snippet);
      return;
    }
    const start = el.selectionStart ?? content.length;
    const end = el.selectionEnd ?? content.length;
    const next = `${content.slice(0, start)}${snippet}${content.slice(end)}`;
    handleContentChange(next);
    requestAnimationFrame(() => {
      el.focus();
      const cursor = start + snippet.length;
      el.setSelectionRange(cursor, cursor);
    });
  }

  function updateField(key: string, patch: Partial<ReportPromptTemplateField>) {
    setFields((curr) => curr.map((field) => (field.key === key ? { ...field, ...patch } : field)));
  }

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    event.stopPropagation();
    if (!name.trim()) {
      toast("请填写报告提示词名称", "warn");
      return;
    }
    if (!content.trim()) {
      toast("请填写提示词正文", "warn");
      return;
    }

    setSaving(true);
    try {
      const payload = {
        name: name.trim(),
        description: description.trim(),
        kind,
        content: content.trim(),
        fields:
          kind === "fulltext"
            ? []
            : fields.map((field) => ({
                key: field.key,
                label: field.label.trim() || field.key,
                ...(field.placeholder?.trim() ? { placeholder: field.placeholder.trim() } : {}),
                ...(field.defaultValue?.trim() ? { defaultValue: field.defaultValue.trim() } : {}),
                ...(field.multiline ? { multiline: true } : {}),
                ...(field.options?.length ? { options: field.options } : {}),
              })),
      };
      const result = editingTemplate
        ? await api<TemplateUpsertResponse>(`/v1/reports/prompt-templates/${editingTemplate.id}`, {
            method: "PATCH",
            body: JSON.stringify(payload),
          })
        : await api<TemplateUpsertResponse>("/v1/reports/prompt-templates", {
            method: "POST",
            body: JSON.stringify(payload),
          });
      toast(
        editingTemplate
          ? `报告提示词「${result.template.name}」已更新`
          : `已创建报告提示词「${result.template.name}」`,
      );
      onSaved(result.template, result.settings);
    } catch (error) {
      toast((error as Error).message, "error");
    } finally {
      setSaving(false);
    }
  }

  const sampleValues = Object.fromEntries(
    fields.map((field) => [
      field.key,
      isPeriodPlaceholderKey(field.key)
        ? REPORT_TYPE_LABELS[reportType]
        : field.defaultValue?.trim() ||
          field.placeholder?.replace(/^例如[：:]\s*/, "").trim() ||
          `示例${field.label}`,
    ]),
  );
  const samplePreview =
    kind === "template"
      ? renderReportPromptTemplate({ content, fields, kind }, reportType, sampleValues)
      : content.trim();

  const drawerTitle = editingTemplate
    ? "编辑自定义报告提示词"
    : copySource
      ? "复制并新建报告提示词"
      : "新建报告提示词";

  return (
    <Drawer ariaLabel={drawerTitle} onClose={onClose}>
      <header className="reader-head">
        <div>
          <h3 style={{ margin: 0, fontSize: 16 }}>{drawerTitle}</h3>
          <span style={{ fontSize: 12.5, color: "var(--ink-3)" }}>
            支持创建开箱直用的「纯文本提示词」或带动态字段的「模板提示词」，可在多套报告方案中复用
          </span>
        </div>
        <button type="button" className="icon-btn" aria-label="关闭抽屉" onClick={onClose}>
          <CloseIcon />
        </button>
      </header>

      <form
        id="prompt-template-editor-form"
        className="drawer-form-shell"
        onSubmit={(event) => void handleSubmit(event)}
      >
        <div className="drawer-form-body">
          <section className="scheme-step-card">
            <div className="scheme-step-head">
              <span className="scheme-step-badge">1</span>
              <div>
                <h4>基本信息与提示词类型</h4>
                <p>选择「纯文本」可直接编写完整系统提示词，选择「模板」可定义可填字段。</p>
              </div>
            </div>

            <div>
              <span className="field-label">提示词类型</span>
              <div className="segmented" role="group" aria-label="报告提示词类型">
                <button
                  type="button"
                  className={kind === "fulltext" ? "active" : ""}
                  onClick={() => handleKindChange("fulltext")}
                >
                  纯文本（直接编写全文）
                </button>
                <button
                  type="button"
                  className={kind === "template" ? "active" : ""}
                  onClick={() => handleKindChange("template")}
                >
                  模板（含可填字段）
                </button>
              </div>
            </div>

            <div className="form-grid-2">
              <div>
                <label className="field-label" htmlFor="ptpl-name">
                  提示词名称
                </label>
                <input
                  id="ptpl-name"
                  className="input"
                  required
                  maxLength={80}
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                  placeholder={
                    kind === "template"
                      ? "例如：益生菌赛道通用研报模板"
                      : "例如：益生菌高管每日决策简报提示词"
                  }
                />
              </div>
              <div>
                <label className="field-label" htmlFor="ptpl-desc">
                  适用说明（可选）
                </label>
                <input
                  id="ptpl-desc"
                  className="input"
                  maxLength={240}
                  value={description}
                  onChange={(event) => setDescription(event.target.value)}
                  placeholder="简述该提示词侧重的分析方向与使用场景"
                />
              </div>
            </div>
          </section>

          <section className="scheme-step-card">
            <div className="scheme-step-head">
              <span className="scheme-step-badge">2</span>
              <div>
                <h4>{kind === "template" ? "模板正文与占位符" : "纯文本提示词正文"}</h4>
                <p>
                  {kind === "template" ? (
                    <>
                      用 <code>{"{{字段名}}"}</code> 定义输入框，用{" "}
                      <code>{"{{#字段名}}...{{/字段名}}"}</code> 包裹仅在填写时生效的可选段落。
                    </>
                  ) : (
                    "直接编写完整的系统提示词文本，不做占位符解析，在报告方案「全文编辑」中可一键载入或直接新建方案。"
                  )}
                </p>
              </div>
            </div>

            {kind === "template" && (
              <div className="prompt-token-bar">
                <span className="prompt-token-label">快捷插入：</span>
                {QUICK_INSERT_TOKENS.map((item) => (
                  <button
                    key={item.label}
                    type="button"
                    className="filter-pill"
                    style={{ padding: "3px 10px", fontSize: 12 }}
                    onClick={() => insertSnippet(item.snippet)}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            )}

            <textarea
              ref={textareaRef}
              id="ptpl-content"
              className="textarea prompt-textarea"
              rows={kind === "fulltext" ? 10 : 7}
              required
              maxLength={REPORT_PROMPT_MAX_LENGTH}
              value={content}
              onChange={(event) => handleContentChange(event.target.value)}
            />
            <div className="prompt-meta-bar">
              <span className="field-hint" style={{ marginTop: 0 }}>
                {kind === "template"
                  ? "输入占位符后，下方会自动识别并生成字段配置项。"
                  : "生成报告时将按原文直接作为 System Prompt 发送给大模型。"}
              </span>
              <span className="num prompt-char-count">
                {content.trim().length} / {REPORT_PROMPT_MAX_LENGTH}
              </span>
            </div>
          </section>

          {kind === "template" && (
            <>
              <section className="scheme-step-card">
                <div className="scheme-step-head">
                  <span className="scheme-step-badge">3</span>
                  <div>
                    <h4>已识别的定制化字段（{fields.length}）</h4>
                    <p>可自定义每个字段的显示名称、示例提示与默认值。</p>
                  </div>
                </div>

                {fields.length > 0 ? (
                  <div className="prompt-field-def-list">
                    {fields.map((field) => (
                      <div key={field.key} className="prompt-field-def-card">
                        <div className="prompt-field-def-head">
                          <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                            <code className="prompt-var-pill">{`{{${field.key}}}`}</code>
                            {isPeriodPlaceholderKey(field.key) && (
                              <span className="badge badge-emerald" style={{ fontSize: 11 }}>
                                周期占位符
                              </span>
                            )}
                          </div>
                          <label className="checkbox-row" style={{ minHeight: 24, fontSize: 12.5 }}>
                            <input
                              type="checkbox"
                              checked={Boolean(field.multiline)}
                              onChange={(event) =>
                                updateField(field.key, { multiline: event.target.checked })
                              }
                            />
                            <span>多行输入</span>
                          </label>
                        </div>
                        <div className="prompt-field-def-grid">
                          <div>
                            <label className="field-label" style={{ fontSize: 12 }}>
                              字段显示名
                            </label>
                            <input
                              className="input"
                              style={{ height: 34, fontSize: 13 }}
                              maxLength={60}
                              value={field.label}
                              onChange={(event) =>
                                updateField(field.key, { label: event.target.value })
                              }
                              placeholder={field.key}
                            />
                          </div>
                          <div>
                            <label className="field-label" style={{ fontSize: 12 }}>
                              输入提示（示例）
                            </label>
                            <input
                              className="input"
                              style={{ height: 34, fontSize: 13 }}
                              maxLength={160}
                              value={field.placeholder ?? ""}
                              onChange={(event) =>
                                updateField(field.key, { placeholder: event.target.value })
                              }
                              placeholder={`例如：填写${field.label || field.key}`}
                            />
                          </div>
                          <div>
                            <label className="field-label" style={{ fontSize: 12 }}>
                              默认值（可选）
                            </label>
                            <input
                              className="input"
                              style={{ height: 34, fontSize: 13 }}
                              maxLength={500}
                              value={field.defaultValue ?? ""}
                              onChange={(event) =>
                                updateField(field.key, { defaultValue: event.target.value })
                              }
                              placeholder={
                                isPeriodPlaceholderKey(field.key)
                                  ? "留空默认取所选周期"
                                  : "留空则按实际填写输出"
                              }
                            />
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div style={{ fontSize: 13, color: "var(--ink-3)" }}>
                    暂未检测到 <code>{"{{字段名}}"}</code> 占位符。点击上方「快捷插入」添加字段，或切换至「纯文本」类型。
                  </div>
                )}
              </section>

              <details className="prompt-default-details">
                <summary>预览示例渲染效果（按{REPORT_TYPE_LABELS[reportType]}口径）</summary>
                <pre className="prompt-default-preview">{samplePreview || "（模板正文为空）"}</pre>
              </details>
            </>
          )}
        </div>

        <footer className="drawer-form-foot">
          <button type="button" className="btn btn-secondary" onClick={onClose}>
            取消
          </button>
          <button type="submit" className="btn btn-primary" disabled={saving}>
            {saving ? "保存中…" : editingTemplate ? "保存修改" : "创建报告提示词"}
          </button>
        </footer>
      </form>
    </Drawer>
  );
}

export function ReportPromptSingleTypeEditor({
  reportType,
  entry,
  defaultPrompt,
  templates,
  onChange,
  onReportTypeSync,
  onOpenCreateTemplate,
  onOpenDuplicateTemplate,
  onOpenEditTemplate,
  onDeleteTemplate,
  disabled,
  compact = false,
  titleLabel,
  statusLabelOverride,
  statusToneOverride,
  extraActions,
}: {
  reportType: ReportType;
  entry: ReportPromptEntryConfig;
  defaultPrompt: string;
  templates: ReportPromptTemplate[];
  onChange: (next: ReportPromptEntryConfig) => void;
  onReportTypeSync?: (nextType: ReportType) => void;
  onOpenCreateTemplate?: (initialKind?: ReportPromptMode) => void;
  onOpenDuplicateTemplate?: (template: ReportPromptTemplate) => void;
  onOpenEditTemplate?: (template: ReportPromptTemplate) => void;
  onDeleteTemplate?: (template: ReportPromptTemplate) => void;
  disabled?: boolean;
  compact?: boolean;
  titleLabel?: string;
  statusLabelOverride?: string;
  statusToneOverride?: "emerald" | "amber" | "neutral";
  extraActions?: React.ReactNode;
}) {
  const fulltextRef = useRef<HTMLTextAreaElement | null>(null);
  const templateItems = templates.filter((item) => getPromptItemKind(item) === "template");
  const fulltextItems = templates.filter((item) => getPromptItemKind(item) === "fulltext");

  useEffect(() => {
    if (entry.mode !== "fulltext") return;
    const el = fulltextRef.current;
    if (!el) return;
    el.style.height = "auto";
    const minHeight = compact ? 150 : 180;
    const maxHeight = compact ? 380 : 520;
    const targetHeight = Math.min(Math.max(el.scrollHeight + 2, minHeight), maxHeight);
    el.style.height = `${targetHeight}px`;
    el.style.overflowY = el.scrollHeight + 2 > maxHeight ? "auto" : "hidden";
  }, [compact, entry.fulltext, entry.mode]);

  const selectedTemplate =
    templateItems.find((item) => item.id === entry.templateId) ?? templateItems[0] ?? null;

  const statusLabel =
    statusLabelOverride ?? (entry.mode === "template" ? "模板模式" : "纯文本编辑");
  const statusTone = statusToneOverride ?? "emerald";

  const renderedTemplatePrompt =
    selectedTemplate && entry.mode === "template"
      ? renderReportPromptTemplate(selectedTemplate, reportType, entry.templateValues)
      : "";

  const hasAnyFilledField = selectedTemplate
    ? selectedTemplate.fields.some((field) => Boolean(entry.templateValues[field.key]?.trim()))
    : false;

  function switchMode(nextMode: "template" | "fulltext") {
    if (nextMode === entry.mode) return;
    if (nextMode === "template") {
      const targetTpl = selectedTemplate ?? templateItems[0] ?? null;
      const syncedValues = syncPeriodValuesInTemplate(targetTpl, entry.templateValues, reportType);
      onChange({
        ...entry,
        mode: "template",
        templateId: targetTpl?.id ?? null,
        templateValues: syncedValues,
      });
    } else {
      onChange({
        ...entry,
        mode: "fulltext",
        fulltext: entry.fulltext.trim() ? entry.fulltext : renderedTemplatePrompt || defaultPrompt,
      });
    }
  }

  function handleFieldValueChange(field: ReportPromptTemplateField, nextValue: string) {
    const nextValues = {
      ...entry.templateValues,
      [field.key]: nextValue,
    };
    onChange({
      ...entry,
      templateValues: nextValues,
    });
    if (isPeriodPlaceholderKey(field.key) && onReportTypeSync) {
      const matchedType = periodLabelToReportType(nextValue);
      if (matchedType && matchedType !== reportType) {
        onReportTypeSync(matchedType);
      }
    }
  }

  return (
    <div className="prompt-editor-stack">
      <div className="prompt-mode-bar">
        <div className="prompt-mode-title">
          <span className="field-label" style={{ marginBottom: 0 }}>
            <span>{titleLabel ?? "系统提示词配置"}</span>
            <span className={`badge badge-${statusTone}`}>{statusLabel}</span>
          </span>
        </div>

        <div className="prompt-mode-right">
          {extraActions}
          <div className="segmented" style={{ padding: 2 }} role="group" aria-label="编辑模式切换">
            <button
              type="button"
              disabled={disabled}
              className={entry.mode === "fulltext" ? "active" : ""}
              style={{ padding: "4px 11px", fontSize: 12.5 }}
              onClick={() => switchMode("fulltext")}
            >
              纯文本编辑
            </button>
            <button
              type="button"
              disabled={disabled}
              className={entry.mode === "template" ? "active" : ""}
              style={{ padding: "4px 11px", fontSize: 12.5 }}
              onClick={() => switchMode("template")}
            >
              模板模式
            </button>
          </div>
        </div>
      </div>

      {entry.mode === "template" ? (
        selectedTemplate ? (
          <div className="prompt-editor-stack" style={{ gap: 12 }}>
            <div>
              <div className="prompt-editor-head">
                <span className="field-label" style={{ marginBottom: 0 }}>
                  <span>选择模板（{templateItems.length}）</span>
                </span>
                <div className="prompt-editor-actions">
                  {onOpenDuplicateTemplate && (
                    <button
                      type="button"
                      className="btn btn-ghost btn-xs"
                      disabled={disabled}
                      onClick={() => onOpenDuplicateTemplate(selectedTemplate)}
                    >
                      <CopyIcon width={13} height={13} />
                      <span>复制为自定义</span>
                    </button>
                  )}
                  {!selectedTemplate.builtin && onOpenEditTemplate && (
                    <button
                      type="button"
                      className="btn btn-ghost btn-xs"
                      disabled={disabled}
                      onClick={() => onOpenEditTemplate(selectedTemplate)}
                    >
                      <EditIcon width={13} height={13} />
                      <span>编辑模板</span>
                    </button>
                  )}
                  {!selectedTemplate.builtin && onDeleteTemplate && (
                    <button
                      type="button"
                      className="btn btn-danger-ghost btn-xs"
                      disabled={disabled}
                      onClick={() => onDeleteTemplate(selectedTemplate)}
                    >
                      <TrashIcon width={13} height={13} />
                      <span>删除</span>
                    </button>
                  )}
                  {onOpenCreateTemplate && (
                    <button
                      type="button"
                      className="btn btn-soft btn-xs"
                      disabled={disabled}
                      onClick={() => onOpenCreateTemplate("template")}
                    >
                      <PlusIcon width={13} height={13} />
                      <span>新建模板</span>
                    </button>
                  )}
                </div>
              </div>

              <div className={`prompt-template-grid ${compact ? "compact" : ""}`}>
                {templateItems.map((tpl) => {
                  const active = tpl.id === selectedTemplate.id;
                  return (
                    <button
                      key={tpl.id}
                      type="button"
                      disabled={disabled}
                      className={`prompt-template-card ${active ? "active" : ""}`}
                      onClick={() =>
                        onChange({
                          ...entry,
                          mode: "template",
                          templateId: tpl.id,
                          templateValues: syncPeriodValuesInTemplate(
                            tpl,
                            entry.templateValues,
                            reportType,
                          ),
                        })
                      }
                    >
                      <span className="prompt-template-card-head">
                        <strong>{tpl.name}</strong>
                        <span className={`badge ${tpl.builtin ? "badge-neutral" : "badge-purple"}`}>
                          {tpl.builtin ? "预置" : "自定义"}
                        </span>
                      </span>
                      {tpl.description && <small>{tpl.description}</small>}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="prompt-fields-box">
              <div className="prompt-editor-head" style={{ marginBottom: 10 }}>
                <span className="field-label" style={{ marginBottom: 0 }}>
                  <span>定制化字段（{selectedTemplate.name}）</span>
                </span>
                {hasAnyFilledField && (
                  <button
                    type="button"
                    className="btn btn-ghost btn-xs"
                    disabled={disabled}
                    onClick={() => {
                      const nextValues = { ...entry.templateValues };
                      for (const field of selectedTemplate.fields) {
                        delete nextValues[field.key];
                      }
                      onChange({ ...entry, templateValues: nextValues });
                    }}
                  >
                    清空已填字段
                  </button>
                )}
              </div>

              {selectedTemplate.fields.length > 0 ? (
                <div className="form-grid-2">
                  {selectedTemplate.fields.map((field) => {
                    const inputId = `tpl-field-${reportType}-${field.key}`;
                    const currentVal = entry.templateValues[field.key] ?? "";
                    const isPeriod = isPeriodPlaceholderKey(field.key);
                    const effectiveOptions =
                      !isPeriod && field.options?.length ? field.options : [];

                    return (
                      <div key={field.key} className={field.multiline ? "span-2" : undefined}>
                        <label className="field-label" htmlFor={inputId}>
                          <span>{field.label}</span>
                          {!currentVal && (field.defaultValue || isPeriod) && (
                            <span style={{ fontWeight: 400, fontSize: 12, color: "var(--ink-3)" }}>
                              默认：{field.defaultValue || REPORT_TYPE_LABELS[reportType]}
                            </span>
                          )}
                        </label>
                        {effectiveOptions.length > 0 && (
                          <div className="prompt-field-options">
                            {effectiveOptions.map((opt) => {
                              const activeOpt = currentVal.trim() === opt;
                              return (
                                <button
                                  key={opt}
                                  type="button"
                                  disabled={disabled}
                                  className={`filter-pill ${activeOpt ? "active" : ""}`}
                                  style={{ padding: "2px 9px", fontSize: 12 }}
                                  onClick={() => handleFieldValueChange(field, opt)}
                                >
                                  {opt}
                                </button>
                              );
                            })}
                          </div>
                        )}
                        {field.multiline ? (
                          <textarea
                            id={inputId}
                            className="textarea"
                            rows={2}
                            maxLength={1000}
                            disabled={disabled}
                            value={currentVal}
                            onChange={(event) => handleFieldValueChange(field, event.target.value)}
                            placeholder={field.placeholder || `填写${field.label}（可选）`}
                          />
                        ) : (
                          <input
                            id={inputId}
                            className="input"
                            maxLength={1000}
                            disabled={disabled}
                            value={currentVal}
                            onChange={(event) => handleFieldValueChange(field, event.target.value)}
                            placeholder={field.placeholder || `填写${field.label}（可选）`}
                          />
                        )}
                      </div>
                    );
                  })}
                </div>
              ) : (
                <div style={{ fontSize: 13, color: "var(--ink-3)" }}>
                  该模板未定义动态字段，将直接应用模板正文作为系统提示词。
                </div>
              )}
            </div>

            <div className="prompt-preview-box">
              <div className="prompt-editor-head" style={{ marginBottom: 6 }}>
                <span className="field-label" style={{ marginBottom: 0 }}>
                  <span>生成的系统提示词预览</span>
                </span>
                <div className="prompt-editor-actions">
                  <span className="num prompt-char-count">
                    {renderedTemplatePrompt.length} / {REPORT_PROMPT_MAX_LENGTH}
                  </span>
                  <button
                    type="button"
                    className="btn btn-ghost btn-xs"
                    disabled={disabled}
                    onClick={() =>
                      onChange({
                        ...entry,
                        mode: "fulltext",
                        fulltext: renderedTemplatePrompt || defaultPrompt,
                      })
                    }
                  >
                    转为纯文本精修
                  </button>
                </div>
              </div>
              <pre className={`prompt-default-preview ${compact ? "compact" : ""}`}>
                {renderedTemplatePrompt || defaultPrompt}
              </pre>
            </div>
          </div>
        ) : (
          <div style={{ fontSize: 13, color: "var(--ink-3)" }}>暂无可用模板，请切换至纯文本编辑模式。</div>
        )
      ) : (
        <div className="prompt-editor-stack" style={{ gap: 10 }}>
          {fulltextItems.length > 0 && (
            <div className="prompt-token-bar" style={{ marginBottom: 0 }}>
              <span className="prompt-token-label">载入纯文本提示词：</span>
              {fulltextItems.map((item) => {
                const matched = entry.fulltext.trim() === item.content.trim();
                return (
                  <button
                    key={item.id}
                    type="button"
                    disabled={disabled}
                    className={`filter-pill ${matched ? "active" : ""}`}
                    style={{ padding: "3px 10px", fontSize: 12 }}
                    onClick={() =>
                      onChange({
                        ...entry,
                        mode: "fulltext",
                        fulltext: item.content,
                      })
                    }
                  >
                    {item.name}
                  </button>
                );
              })}
              {onOpenCreateTemplate && (
                <button
                  type="button"
                  className="btn btn-soft btn-xs"
                  disabled={disabled}
                  onClick={() => onOpenCreateTemplate("fulltext")}
                >
                  <PlusIcon width={12} height={12} />
                  <span>新建纯文本</span>
                </button>
              )}
            </div>
          )}

          <div>
            <div className="prompt-editor-head">
              <label
                className="field-label"
                htmlFor={`report-prompt-${reportType}`}
                style={{ marginBottom: 0 }}
              >
                <span>完整系统提示词内容</span>
              </label>
            </div>

            <textarea
              ref={fulltextRef}
              id={`report-prompt-${reportType}`}
              className="textarea prompt-textarea"
              rows={compact ? 5 : 7}
              maxLength={REPORT_PROMPT_MAX_LENGTH}
              disabled={disabled}
              value={entry.fulltext}
              onChange={(event) =>
                onChange({
                  ...entry,
                  mode: "fulltext",
                  fulltext: event.target.value,
                })
              }
              placeholder="输入完整系统提示词，或点击上方预置提示词一键载入"
            />

            <div className="prompt-meta-bar">
              <span className="field-hint" style={{ marginTop: 0 }}>
                生成报告时将直接作为 System Prompt 发送给大模型。
              </span>
              <span className="num prompt-char-count">
                {entry.fulltext.trim().length} / {REPORT_PROMPT_MAX_LENGTH}
              </span>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export function ReportTemplateLibrary({
  config,
  canWrite,
  onConfigChange,
  onUseTemplate,
}: {
  config: ReportPromptConfig;
  canWrite: boolean;
  onConfigChange: (next: ReportPromptConfig) => void;
  onUseTemplate?: (template: ReportPromptTemplate) => void;
}) {
  const { toast } = useToast();
  const { confirm } = useConfirm();

  const [kindFilter, setKindFilter] = useState<"all" | ReportPromptMode>("all");
  const [drawerState, setDrawerState] = useState<{
    open: boolean;
    editing: ReportPromptTemplate | null;
    copySource: ReportPromptTemplate | null;
    initialKind: ReportPromptMode;
  }>({ open: false, editing: null, copySource: null, initialKind: "fulltext" });

  const templateItems = config.templates
    .filter((item) => getPromptItemKind(item) === "template")
    .sort((a, b) => Number(a.builtin) - Number(b.builtin));
  const fulltextItems = config.templates
    .filter((item) => getPromptItemKind(item) === "fulltext")
    .sort((a, b) => Number(a.builtin) - Number(b.builtin));

  const showTemplates = kindFilter === "all" || kindFilter === "template";
  const showFulltexts = kindFilter === "all" || kindFilter === "fulltext";

  async function handleDeleteTemplate(template: ReportPromptTemplate) {
    const isFulltext = getPromptItemKind(template) === "fulltext";
    const ok = await confirm({
      title: isFulltext ? "删除自定义纯文本提示词" : "删除自定义提示词模板",
      description: isFulltext
        ? `确定删除纯文本提示词「${template.name}」吗？已创建并保存的报告方案不受影响。`
        : `确定删除提示词模板「${template.name}」吗？使用该模板的报告方案会自动转为纯文本模式并保留当前提示词内容。`,
      danger: true,
    });
    if (!ok) return;
    try {
      const result = await api<{ deleted: true; settings: ReportPromptConfig }>(
        `/v1/reports/prompt-templates/${template.id}`,
        { method: "DELETE" },
      );
      onConfigChange(result.settings);
      toast(`已删除报告提示词「${template.name}」`, "warn");
    } catch (error) {
      toast((error as Error).message, "error");
    }
  }

  function renderCard(tpl: ReportPromptTemplate) {
    const itemKind = getPromptItemKind(tpl);
    const isFulltext = itemKind === "fulltext";
    return (
      <article key={tpl.id} className="template-lib-card">
        <div className="template-lib-head">
          <div className="prompt-profile-title-wrap">
            <strong>{tpl.name}</strong>
            <span className={`badge ${isFulltext ? "badge-emerald" : "badge-indigo"}`}>
              {isFulltext ? "纯文本" : "模板"}
            </span>
            <span className={`badge ${tpl.builtin ? "badge-neutral" : "badge-purple"}`}>
              {tpl.builtin ? "系统预置" : "自定义"}
            </span>
            {!isFulltext && (
              <span className="badge badge-neutral">{tpl.fields.length} 个字段</span>
            )}
          </div>
        </div>

        {tpl.description && <p className="prompt-profile-desc">{tpl.description}</p>}

        {!isFulltext && tpl.fields.length > 0 && (
          <div className="prompt-profile-tags">
            {tpl.fields.map((field) => (
              <span key={field.key} className="prompt-field-chip">
                {field.label}
              </span>
            ))}
          </div>
        )}

        <p className={`prompt-profile-excerpt ${isFulltext ? "is-fulltext" : ""}`}>
          {tpl.content}
        </p>

        {canWrite && (
          <div className="template-lib-foot">
            {onUseTemplate && (
              <button
                type="button"
                className="btn btn-soft btn-xs"
                onClick={() => onUseTemplate(tpl)}
              >
                <SparkleIcon width={13} height={13} />
                <span>用此提示词新建报告</span>
              </button>
            )}
            <div className="prompt-editor-actions" style={{ marginLeft: "auto" }}>
              <button
                type="button"
                className="btn btn-ghost btn-xs"
                onClick={() =>
                  setDrawerState({
                    open: true,
                    editing: null,
                    copySource: tpl,
                    initialKind: itemKind,
                  })
                }
              >
                <CopyIcon width={13} height={13} />
                <span>复制为自定义</span>
              </button>
              {!tpl.builtin && (
                <button
                  type="button"
                  className="btn btn-ghost btn-xs"
                  onClick={() =>
                    setDrawerState({
                      open: true,
                      editing: tpl,
                      copySource: null,
                      initialKind: itemKind,
                    })
                  }
                >
                  <EditIcon width={13} height={13} />
                  <span>编辑</span>
                </button>
              )}
              {!tpl.builtin && (
                <button
                  type="button"
                  className="btn btn-danger-ghost btn-xs"
                  onClick={() => void handleDeleteTemplate(tpl)}
                >
                  <TrashIcon width={13} height={13} />
                  <span>删除</span>
                </button>
              )}
            </div>
          </div>
        )}
      </article>
    );
  }

  return (
    <>
      <div className="prompt-editor-stack" style={{ gap: 20 }}>
        <div className="schemes-overview-bar">
          <div className="schemes-overview-meta">
            <span>
              共 <strong>{config.templates.length}</strong> 条报告提示词（纯文本类型 {fulltextItems.length} · 模板类型{" "}
              {templateItems.length}）
            </span>
            <div className="pill-row">
              <button
                type="button"
                className={`filter-pill ${kindFilter === "all" ? "active" : ""}`}
                style={{ padding: "3px 10px", fontSize: 12 }}
                onClick={() => setKindFilter("all")}
              >
                全部（{config.templates.length}）
              </button>
              <button
                type="button"
                className={`filter-pill ${kindFilter === "fulltext" ? "active" : ""}`}
                style={{ padding: "3px 10px", fontSize: 12 }}
                onClick={() => setKindFilter("fulltext")}
              >
                纯文本类型（{fulltextItems.length}）
              </button>
              <button
                type="button"
                className={`filter-pill ${kindFilter === "template" ? "active" : ""}`}
                style={{ padding: "3px 10px", fontSize: 12 }}
                onClick={() => setKindFilter("template")}
              >
                模板类型（{templateItems.length}）
              </button>
            </div>
          </div>
          {canWrite && (
            <button
              type="button"
              className="btn btn-primary btn-sm"
              onClick={() =>
                setDrawerState({
                  open: true,
                  editing: null,
                  copySource: null,
                  initialKind: kindFilter === "template" ? "template" : "fulltext",
                })
              }
            >
              <PlusIcon />
              <span>新建报告提示词</span>
            </button>
          )}
        </div>

        {showFulltexts && (
          <section className="prompt-type-group">
            <div className="prompt-type-section-head">
              <div>
                <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                  <h4>纯文本类型</h4>
                  <span className="badge badge-emerald">{fulltextItems.length} 套</span>
                </div>
                <p>
                  直接编写完整系统提示词，不拆字段、不解析占位符，可在新建方案或纯文本编辑中一键载入。
                </p>
              </div>
            </div>

            {fulltextItems.length > 0 ? (
              <div className="template-lib-grid">{fulltextItems.map(renderCard)}</div>
            ) : (
              <div className="prompt-empty-box">
                <strong>暂无纯文本类型提示词</strong>
                <p>点击「新建纯文本」保存一份可复用的完整系统提示词。</p>
              </div>
            )}
          </section>
        )}

        {showTemplates && (
          <section className="prompt-type-group">
            <div className="prompt-type-section-head">
              <div>
                <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                  <h4>模板类型</h4>
                  <span className="badge badge-indigo">{templateItems.length} 套</span>
                </div>
                <p>
                  通过 <code>{"{{报告周期}}"}</code>、<code>{"{{行业}}"}</code> 等占位符定义可填字段，新建报告方案时填表即可生成定制提示词。
                </p>
              </div>
            </div>

            {templateItems.length > 0 ? (
              <div className="template-lib-grid">{templateItems.map(renderCard)}</div>
            ) : (
              <div className="prompt-empty-box">
                <strong>暂无模板类型提示词</strong>
                <p>点击「新建模板」创建带可填字段的报告提示词模板。</p>
              </div>
            )}
          </section>
        )}
      </div>

      {drawerState.open && (
        <ReportPromptTemplateDrawer
          editingTemplate={drawerState.editing}
          copySource={drawerState.copySource}
          initialKind={drawerState.initialKind}
          onClose={() =>
            setDrawerState({ open: false, editing: null, copySource: null, initialKind: "fulltext" })
          }
          onSaved={(_template, nextSettings) => {
            setDrawerState({
              open: false,
              editing: null,
              copySource: null,
              initialKind: "fulltext",
            });
            onConfigChange(nextSettings);
          }}
        />
      )}
    </>
  );
}

export function ReportPromptsSettingsSection({
  config,
  onNavigateToReports,
}: {
  config: ReportPromptConfig;
  onNavigateToReports: (tab: "schemes" | "prompts") => void;
}) {
  const templateCount = config.templates.filter((item) => getPromptItemKind(item) === "template").length;
  const fulltextCount = config.templates.filter((item) => getPromptItemKind(item) === "fulltext").length;

  return (
    <section className="card settings-panel">
      <div className="card-head">
        <div>
          <h3>研报系统提示词</h3>
          <p>
            报告方案、定时推送与报告提示词库（纯文本与模板）已统一收口至「报告中心」，方便按行业与周期（日报 / 周报 / 月报 / 季报 / 年报）一站式管理与即时生成。
          </p>
        </div>
        <button
          type="button"
          className="btn btn-primary btn-sm"
          onClick={() => onNavigateToReports("schemes")}
        >
          <span>前往报告中心配置</span>
          <ExternalIcon width={14} height={14} />
        </button>
      </div>

      <div className="settings-section">
        <div className="prompt-overview-stats">
          <div className="prompt-overview-stat-card">
            <span className="prompt-overview-stat-label">已配置报告方案</span>
            <strong className="num">{config.profiles.length}</strong>
            <small>支持多套行业/周期方案并绑定定时推送</small>
          </div>
          <div className="prompt-overview-stat-card">
            <span className="prompt-overview-stat-label">可用报告提示词</span>
            <strong className="num">{config.templates.length}</strong>
            <small>
              纯文本 {fulltextCount} 套 · 模板 {templateCount} 套
            </small>
          </div>
          <div className="prompt-overview-stat-card">
            <span className="prompt-overview-stat-label">支持报告周期</span>
            <strong>5 种</strong>
            <small>日报 / 周报 / 月报 / 季报 / 年报</small>
          </div>
        </div>

        {config.profiles.length > 0 ? (
          <div style={{ marginTop: 16 }}>
            <div className="field-label" style={{ marginBottom: 8 }}>
              <span>当前工作空间报告方案</span>
            </div>
            <div className="prompt-profile-tags">
              {config.profiles.map((profile) => (
                <button
                  key={profile.id}
                  type="button"
                  className="prompt-scheme-pill-btn"
                  onClick={() => onNavigateToReports("schemes")}
                >
                  <span>{profile.name}</span>
                  <span className={`badge ${REPORT_TYPE_BADGE_CLASS[profile.reportType]}`}>
                    {REPORT_TYPE_LABELS[profile.reportType]}
                  </span>
                </button>
              ))}
            </div>
          </div>
        ) : (
          <div className="inline-alert" style={{ marginTop: 16 }}>
            <span>
              当前工作空间尚未创建自定义报告方案，前往「报告中心」可基于预置提示词快速创建日报、周报、月报、季报或年报方案。
            </span>
          </div>
        )}
      </div>

      <div className="card-foot">
        <small style={{ color: "var(--ink-3)", fontSize: 13 }}>
          投递通道（企业微信 / 微软邮件 / Webhook）仍在当前页面「报告投递通道」中统一维护。
        </small>
        <div className="settings-foot-actions">
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={() => onNavigateToReports("prompts")}
          >
            管理报告提示词
          </button>
          <button
            type="button"
            className="btn btn-primary btn-sm"
            onClick={() => onNavigateToReports("schemes")}
          >
            管理报告方案与定时
          </button>
        </div>
      </div>
    </section>
  );
}
