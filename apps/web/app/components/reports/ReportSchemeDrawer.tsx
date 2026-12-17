"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { api } from "../../lib/api";
import { REPORT_TYPE_LABELS, REPORT_TYPES } from "../../lib/markdown";
import {
  getPromptItemKind,
  renderReportPromptTemplate,
  syncPeriodValuesInTemplate,
} from "../../lib/report-prompt-templates";
import {
  DEFAULT_REPORT_SEND_TIME,
  describePeriodScopeWindowHint,
  describeScheduleWindowHint,
  getScheduleScopeOptions,
  inferDefaultPeriodScope,
  resolveSchedulePeriodScope,
} from "../../lib/report-period";
import { resolveProfileExecutionConfig } from "../../lib/report-delivery";
import type {
  Group,
  ReportPeriodScope,
  ReportPromptConfig,
  ReportPromptEntryConfig,
  ReportPromptMode,
  ReportPromptProfile,
  ReportPromptTemplate,
  ReportSchedule,
  ReportType,
} from "../../lib/types";
import {
  ReportPromptSingleTypeEditor,
  ReportPromptTemplateDrawer,
} from "../settings/ReportPromptsSettingsSection";
import { useConfirm } from "../ui/ConfirmDialog";
import { Drawer } from "../ui/Drawer";
import { CloseIcon } from "../ui/Icons";
import { useToast } from "../ui/ToastProvider";

const WEEK_DAYS = ["周一", "周二", "周三", "周四", "周五", "周六", "周日"];
const QUARTER_MONTH_LABELS = [
  "季度第 1 个月（1/4/7/10 月）",
  "季度第 2 个月（2/5/8/11 月）",
  "季度末月（3/6/9/12 月）",
];

export interface ReportSchemeStarter {
  name?: string;
  description?: string;
  reportType?: ReportType;
  mode?: ReportPromptMode;
  fulltext?: string;
  templateId?: string;
  templateValues?: Record<string, string>;
  enableSchedule?: boolean;
}

interface ProfileUpsertResponse {
  profile: ReportPromptProfile;
  settings: ReportPromptConfig;
}

function toggleListItem(list: string[], value: string): string[] {
  return list.includes(value) ? list.filter((item) => item !== value) : [...list, value];
}

export function ReportSchemeDrawer({
  config,
  groups,
  editingProfile,
  copySource,
  starter,
  primarySchedule,
  extraScheduleCount = 0,
  canWriteSchedules,
  canSendReports,
  autoFocusSchedule = false,
  onClose,
  onSaved,
  onConfigReloaded,
}: {
  config: ReportPromptConfig;
  groups: Group[];
  editingProfile: ReportPromptProfile | null;
  copySource?: ReportPromptProfile | null;
  starter?: ReportSchemeStarter | null;
  primarySchedule?: ReportSchedule | null;
  extraScheduleCount?: number;
  canWriteSchedules: boolean;
  canSendReports: boolean;
  autoFocusSchedule?: boolean;
  onClose: () => void;
  onSaved: (result: { profile: ReportPromptProfile; settings: ReportPromptConfig }) => void;
  onConfigReloaded: (nextSettings: ReportPromptConfig) => void;
}) {
  const { toast } = useToast();
  const { confirm } = useConfirm();
  const scheduleSectionRef = useRef<HTMLElement | null>(null);

  const source = editingProfile ?? copySource ?? null;
  const initialType: ReportType = source?.reportType ?? starter?.reportType ?? "daily";
  const templateOnlyItems = config.templates.filter((item) => getPromptItemKind(item) === "template");
  const fulltextOnlyItems = config.templates.filter((item) => getPromptItemKind(item) === "fulltext");
  const defaultTemplate =
    templateOnlyItems.find((item) => item.id === starter?.templateId) ??
    templateOnlyItems[0] ??
    null;
  const defaultFulltextPrompt =
    fulltextOnlyItems.find((item) => item.id === `builtin_plain_${initialType}`)?.content ??
    fulltextOnlyItems.find((item) => item.id === "builtin_plain_standard")?.content ??
    config.defaults[initialType];

  const [name, setName] = useState(
    editingProfile?.name ??
      (copySource ? `${copySource.name}（副本）` : starter?.name ?? ""),
  );
  const [description, setDescription] = useState(
    source?.description ?? starter?.description ?? "",
  );
  const [reportType, setReportType] = useState<ReportType>(initialType);
  const [groupIds, setGroupIds] = useState<string[]>(source?.groupIds ?? []);
  const [entry, setEntry] = useState<ReportPromptEntryConfig>(() => {
    if (source) {
      return {
        mode: source.mode,
        fulltext: source.fulltext || source.renderedPrompt || config.defaults[source.reportType],
        templateId: source.templateId ?? defaultTemplate?.id ?? null,
        templateValues: { ...source.templateValues },
      };
    }
    const wantsTemplate = starter?.mode === "template";
    if (wantsTemplate && defaultTemplate) {
      const baseValues = syncPeriodValuesInTemplate(
        defaultTemplate,
        starter?.templateValues ?? {},
        initialType,
      );
      return {
        mode: "template",
        fulltext: starter?.fulltext?.trim() || defaultFulltextPrompt,
        templateId: defaultTemplate.id,
        templateValues: baseValues,
      };
    }
    return {
      mode: "fulltext",
      fulltext: starter?.fulltext?.trim() || defaultFulltextPrompt,
      templateId: defaultTemplate?.id ?? null,
      templateValues: syncPeriodValuesInTemplate(
        defaultTemplate,
        starter?.templateValues ?? {},
        initialType,
      ),
    };
  });

  // Embedded primary schedule state
  const existingSchedule = editingProfile ? primarySchedule ?? null : null;
  // 方案级执行配置：优先方案自身保存值；存量方案缺省时回退到主定时计划（含已暂停计划）
  const initialExecution = source
    ? resolveProfileExecutionConfig(source, primarySchedule ?? null)
    : { channels: [], recipients: [], periodScope: undefined };
  const initialSendTime = existingSchedule?.send_time ?? DEFAULT_REPORT_SEND_TIME;
  const initialWeekDay = existingSchedule?.week_day ?? 5;
  const initialMonthDay = existingSchedule?.month_day ?? 31;
  const initialQuarterMonth = existingSchedule?.quarter_month ?? 3;
  const initialYearMonth = existingSchedule?.year_month ?? 12;

  const [scheduleEnabled, setScheduleEnabled] = useState<boolean>(() => {
    if (autoFocusSchedule) return true;
    if (existingSchedule) return existingSchedule.enabled;
    return Boolean(starter?.enableSchedule);
  });
  const [sendTime, setSendTime] = useState(initialSendTime);
  const [weekDay, setWeekDay] = useState(initialWeekDay);
  const [monthDay, setMonthDay] = useState(initialMonthDay);
  const [quarterMonth, setQuarterMonth] = useState(initialQuarterMonth);
  const [yearMonth, setYearMonth] = useState(initialYearMonth);
  const [periodScope, setPeriodScope] = useState<ReportPeriodScope>(
    () =>
      initialExecution.periodScope ??
      inferDefaultPeriodScope({
        reportType: initialType,
        sendTime: initialSendTime,
        weekDay: initialWeekDay,
        monthDay: initialMonthDay,
        quarterMonth: initialQuarterMonth,
        yearMonth: initialYearMonth,
      }),
  );
  const [periodScopeTouched, setPeriodScopeTouched] = useState(false);
  const [channels, setChannels] = useState<string[]>(initialExecution.channels);
  const [recipients, setRecipients] = useState(
    initialExecution.recipients.filter((item) => item.includes("@")).join(", "),
  );
  const [wecomRecipients, setWecomRecipients] = useState(
    initialExecution.recipients.filter((item) => !item.includes("@")).join(", "),
  );

  const [saving, setSaving] = useState(false);
  const [templateDrawer, setTemplateDrawer] = useState<{
    open: boolean;
    editing: ReportPromptTemplate | null;
    copySource: ReportPromptTemplate | null;
    initialKind: ReportPromptMode;
  }>({ open: false, editing: null, copySource: null, initialKind: "fulltext" });

  useEffect(() => {
    if (!autoFocusSchedule) return;
    const timer = window.setTimeout(() => {
      scheduleSectionRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    }, 120);
    return () => window.clearTimeout(timer);
  }, [autoFocusSchedule]);

  function getDefaultFulltextForType(type: ReportType): string {
    return (
      fulltextOnlyItems.find((item) => item.id === `builtin_plain_${type}`)?.content ??
      fulltextOnlyItems.find((item) => item.id === "builtin_plain_standard")?.content ??
      config.defaults[type]
    );
  }

  function syncInferredPeriodScope(next: {
    reportType?: ReportType;
    sendTime?: string;
    weekDay?: number;
    monthDay?: number;
    quarterMonth?: number;
    yearMonth?: number;
  }) {
    if (periodScopeTouched) return;
    const prevInferred = inferDefaultPeriodScope({
      reportType,
      sendTime,
      weekDay,
      monthDay,
      quarterMonth,
      yearMonth,
    });
    const nextInferred = inferDefaultPeriodScope({
      reportType: next.reportType ?? reportType,
      sendTime: next.sendTime ?? sendTime,
      weekDay: next.weekDay ?? weekDay,
      monthDay: next.monthDay ?? monthDay,
      quarterMonth: next.quarterMonth ?? quarterMonth,
      yearMonth: next.yearMonth ?? yearMonth,
    });
    if (periodScope === prevInferred && nextInferred !== prevInferred) {
      setPeriodScope(nextInferred);
    }
  }

  function handleChangeReportType(nextType: ReportType) {
    const prevCandidates = new Set(
      [config.defaults[reportType].trim(), getDefaultFulltextForType(reportType).trim()].filter(
        Boolean,
      ),
    );
    const nextDefault = getDefaultFulltextForType(nextType);
    setReportType(nextType);
    syncInferredPeriodScope({ reportType: nextType });
    setEntry((curr) => {
      const tpl = config.templates.find((item) => item.id === curr.templateId) ?? defaultTemplate;
      const syncedValues = syncPeriodValuesInTemplate(tpl, curr.templateValues, nextType);
      const shouldUpdateFulltext =
        !curr.fulltext.trim() || prevCandidates.has(curr.fulltext.trim());
      return {
        ...curr,
        fulltext: shouldUpdateFulltext ? nextDefault : curr.fulltext,
        templateValues: syncedValues,
      };
    });
  }

  async function handleDeleteTemplate(template: ReportPromptTemplate) {
    const ok = await confirm({
      title: "删除自定义模板",
      description: `确定删除自定义模板「${template.name}」吗？使用该模板的方案会自动保留当前渲染文本并切换为全文模式。`,
      danger: true,
    });
    if (!ok) return;
    try {
      const result = await api<{ deleted: true; settings: ReportPromptConfig }>(
        `/v1/reports/prompt-templates/${template.id}`,
        { method: "DELETE" },
      );
      toast(`已删除模板「${template.name}」`, "warn");
      onConfigReloaded(result.settings);
      if (entry.templateId === template.id) {
        const snapshot = renderReportPromptTemplate(template, reportType, entry.templateValues);
        setEntry((curr) => ({
          ...curr,
          mode: "fulltext",
          templateId: null,
          fulltext: snapshot || config.defaults[reportType],
        }));
      }
    } catch (error) {
      toast((error as Error).message, "error");
    }
  }

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    event.stopPropagation();
    if (!name.trim()) {
      toast("请填写报告方案名称", "warn");
      return;
    }
    const parsedRecipients = [
      ...recipients
        .split(/[,，;；\n]/)
        .map((item) => item.trim())
        .filter(Boolean),
      ...wecomRecipients
        .split(/[,，;；|\s]+/)
        .map((item) => item.trim())
        .filter(Boolean),
    ];
    if (canWriteSchedules && scheduleEnabled && channels.length === 0) {
      toast("开启定时自动推送时，请至少选择一个投递渠道", "warn");
      return;
    }
    if (
      canSendReports &&
      channels.includes("email") &&
      !parsedRecipients.some((item) => item.includes("@"))
    ) {
      toast("选择邮件渠道时请填写至少一个收件人邮箱", "warn");
      return;
    }

    setSaving(true);
    try {
      const profilePayload = {
        name: name.trim(),
        description: description.trim(),
        reportType,
        groupIds,
        mode: entry.mode,
        fulltext: entry.fulltext,
        templateId: entry.mode === "template" ? entry.templateId : null,
        templateValues: entry.templateValues,
        // 投递配置归属方案本身：与定时开关无关，始终随方案保存
        deliveryChannels: channels,
        deliveryRecipients: parsedRecipients,
        periodScope,
      };
      const profileRes = editingProfile
        ? await api<ProfileUpsertResponse>(`/v1/reports/prompt-profiles/${editingProfile.id}`, {
            method: "PATCH",
            body: JSON.stringify(profilePayload),
          })
        : await api<ProfileUpsertResponse>("/v1/reports/prompt-profiles", {
            method: "POST",
            body: JSON.stringify(profilePayload),
          });

      if (canWriteSchedules && (scheduleEnabled || existingSchedule)) {
        const schedulePayload = {
          name: profileRes.profile.name,
          reportType,
          groupIds,
          timezone: existingSchedule?.timezone || "Asia/Shanghai",
          sendTime,
          weekDay,
          monthDay,
          quarterMonth,
          yearMonth,
          periodScope,
          // 主定时计划与方案共用同一套投递配置；渠道为空仅允许在暂停状态保存
          channels,
          recipients: parsedRecipients,
          promptId: profileRes.profile.id,
          enabled: scheduleEnabled,
        };
        if (existingSchedule) {
          await api(`/v1/report-schedules/${existingSchedule.id}`, {
            method: "PATCH",
            body: JSON.stringify(schedulePayload),
          });
        } else if (scheduleEnabled) {
          await api("/v1/report-schedules", {
            method: "POST",
            body: JSON.stringify(schedulePayload),
          });
        }
      }

      toast(
        editingProfile
          ? `已保存报告方案「${profileRes.profile.name}」`
          : scheduleEnabled && canWriteSchedules
            ? `已创建报告方案「${profileRes.profile.name}」并开启定时推送`
            : `已创建报告方案「${profileRes.profile.name}」`,
      );
      onSaved(profileRes);
    } catch (error) {
      toast((error as Error).message, "error");
    } finally {
      setSaving(false);
    }
  }

  const drawerTitle = editingProfile
    ? `编辑报告方案 · ${editingProfile.name}`
    : copySource
      ? "复制并新建报告方案"
      : "新建报告方案";
  const willDeliverOnImmediateRun = canSendReports && channels.length > 0;
  const deliverySectionHint = !canWriteSchedules
    ? willDeliverOnImmediateRun
      ? "立即生成会按下方统计范围与投递配置发送一次；定时自动推送需具备定时计划管理权限。"
      : "立即生成会按下方统计范围生成并归档，不自动投递；定时自动推送需具备定时计划管理权限。"
    : scheduleEnabled
      ? willDeliverOnImmediateRun
        ? "定时自动推送已开启，将按设定周期自动生成并投递；点击「立即生成并投递」也会按同一套配置额外发送一次。"
        : "定时自动推送已开启，将按设定周期自动生成并投递；当前配置下手动「立即生成」仅生成归档，不投递。"
      : willDeliverOnImmediateRun
        ? "定时自动推送已关闭，不会自动生成或发送；点击「立即生成并投递」仍会按下方投递配置发送一次。"
        : "定时自动推送已关闭，不会自动生成或发送；点击「立即生成」只会生成并归档，不投递。";

  return (
    <>
      <Drawer ariaLabel={drawerTitle} onClose={onClose}>
        <header className="reader-head">
          <div>
            <h3 style={{ margin: 0, fontSize: 16 }}>{drawerTitle}</h3>
            <span style={{ fontSize: 12.5, color: "var(--ink-3)" }}>
              一站式配置报告周期、覆盖分组、提示词侧重方向与定时自动推送
            </span>
          </div>
          <button type="button" className="icon-btn" aria-label="关闭抽屉" onClick={onClose}>
            <CloseIcon />
          </button>
        </header>

        <form
          id="report-scheme-drawer-form"
          className="drawer-form-shell"
          onSubmit={(event) => void handleSubmit(event)}
        >
          <div className="drawer-form-body">
            {/* Step 1: Basic Info & Groups */}
            <section className="scheme-step-card">
              <div className="scheme-step-head">
                <span className="scheme-step-badge">1</span>
                <div>
                  <h4>基础信息与覆盖范围</h4>
                  <p>确定报告名称、统计周期及默认汇总的文章分组。</p>
                </div>
              </div>

              <div className="form-grid-2">
                <div>
                  <label className="field-label" htmlFor="scheme-name">报告名称</label>
                  <input
                    id="scheme-name"
                    className="input"
                    required
                    maxLength={80}
                    value={name}
                    onChange={(event) => setName(event.target.value)}
                    placeholder="例如：益生菌市场日报 / 合成生物行业季报"
                  />
                </div>
                <div>
                  <label className="field-label" htmlFor="scheme-desc">简短说明（可选）</label>
                  <input
                    id="scheme-desc"
                    className="input"
                    maxLength={240}
                    value={description}
                    onChange={(event) => setDescription(event.target.value)}
                    placeholder="说明面向受众或核心关注方向"
                  />
                </div>
              </div>

              <div>
                <span className="field-label">报告周期</span>
                <div className="pill-row">
                  {REPORT_TYPES.map((type) => (
                    <button
                      key={type}
                      type="button"
                      className={`filter-pill ${reportType === type ? "active" : ""}`}
                      onClick={() => handleChangeReportType(type)}
                    >
                      {REPORT_TYPE_LABELS[type]}
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <span className="field-label">
                  <span>默认覆盖分组</span>
                  <span style={{ fontWeight: 400, color: "var(--ink-3)" }}>
                    不勾选则默认汇总当前空间全部文章
                  </span>
                </span>
                {groups.length > 0 ? (
                  <div className="check-grid">
                    {groups.map((group) => (
                      <label key={group.id} className="check-card">
                        <input
                          type="checkbox"
                          checked={groupIds.includes(group.id)}
                          onChange={() => setGroupIds((curr) => toggleListItem(curr, group.id))}
                        />
                        <span style={{ width: 8, height: 8, borderRadius: "50%", background: group.color }} />
                        <span>{group.name}</span>
                      </label>
                    ))}
                  </div>
                ) : (
                  <div style={{ fontSize: 13, color: "var(--ink-3)" }}>
                    当前空间暂无研究分组，将默认覆盖全部已入库文章。
                  </div>
                )}
              </div>
            </section>

            {/* Step 2: System Prompt */}
            <section className="scheme-step-card">
              <div className="scheme-step-head">
                <span className="scheme-step-badge">2</span>
                <div>
                  <h4>系统提示词配置</h4>
                  <p>
                    可直接「纯文本编辑」并一键载入预置提示词，或切至「模板模式」快速填入行业、公司与指标。
                  </p>
                </div>
              </div>

              <ReportPromptSingleTypeEditor
                reportType={reportType}
                entry={entry}
                defaultPrompt={config.defaults[reportType]}
                templates={config.templates}
                disabled={saving}
                titleLabel="提示词模式"
                onChange={setEntry}
                onReportTypeSync={handleChangeReportType}
                onOpenCreateTemplate={(initialKind) =>
                  setTemplateDrawer({
                    open: true,
                    editing: null,
                    copySource: null,
                    initialKind: initialKind ?? "fulltext",
                  })
                }
                onOpenDuplicateTemplate={(tpl) =>
                  setTemplateDrawer({
                    open: true,
                    editing: null,
                    copySource: tpl,
                    initialKind: getPromptItemKind(tpl),
                  })
                }
                onOpenEditTemplate={(tpl) =>
                  setTemplateDrawer({
                    open: true,
                    editing: tpl,
                    copySource: null,
                    initialKind: getPromptItemKind(tpl),
                  })
                }
                onDeleteTemplate={(tpl) => void handleDeleteTemplate(tpl)}
              />
            </section>

            {/* Step 3: Delivery config (always saved with scheme) + optional schedule */}
            <section className="scheme-step-card" ref={scheduleSectionRef}>
              <div className="scheme-step-head" style={{ justifyContent: "space-between", alignItems: "center" }}>
                <div style={{ display: "flex", alignItems: "flex-start", gap: 12 }}>
                  <span className="scheme-step-badge">3</span>
                  <div>
                    <h4>投递配置与定时推送</h4>
                    <p>{deliverySectionHint}</p>
                  </div>
                </div>
                {canWriteSchedules && (
                  <button
                    type="button"
                    className={`switch-btn ${scheduleEnabled ? "on" : ""}`}
                    aria-label={scheduleEnabled ? "关闭定时自动推送" : "开启定时自动推送"}
                    onClick={() => setScheduleEnabled((curr) => !curr)}
                  >
                    <i />
                  </button>
                )}
              </div>

              {canWriteSchedules && extraScheduleCount > 0 && (
                <div className="inline-alert" style={{ marginTop: 2 }}>
                  <span>
                    本方案还额外关联了 {extraScheduleCount} 个定时推送计划，可在方案卡片上分别调整或启停。
                  </span>
                </div>
              )}

              <div className="form-grid-2">
                {canWriteSchedules && scheduleEnabled && (
                  <>
                    <div>
                      <label className="field-label" htmlFor="scheme-send-time">
                        发送时间（Asia/Shanghai）
                      </label>
                      <input
                        id="scheme-send-time"
                        className="input"
                        type="time"
                        required
                        value={sendTime}
                        onChange={(event) => {
                          const nextTime = event.target.value;
                          setSendTime(nextTime);
                          syncInferredPeriodScope({ sendTime: nextTime });
                        }}
                      />
                    </div>

                    {reportType === "weekly" && (
                      <div>
                        <label className="field-label" htmlFor="scheme-weekday">每周发送日</label>
                        <select
                          id="scheme-weekday"
                          className="select"
                          value={weekDay}
                          onChange={(event) => {
                            const nextDay = Number(event.target.value);
                            setWeekDay(nextDay);
                            syncInferredPeriodScope({ weekDay: nextDay });
                          }}
                        >
                          {WEEK_DAYS.map((day, idx) => (
                            <option key={day} value={idx + 1}>
                              每{day}
                            </option>
                          ))}
                        </select>
                      </div>
                    )}

                    {reportType === "monthly" && (
                      <div>
                        <label className="field-label" htmlFor="scheme-monthday">每月发送日（短月按月末）</label>
                        <input
                          id="scheme-monthday"
                          className="input num"
                          type="number"
                          min={1}
                          max={31}
                          value={monthDay}
                          onChange={(event) => {
                            const nextDay = Number(event.target.value);
                            setMonthDay(nextDay);
                            syncInferredPeriodScope({ monthDay: nextDay });
                          }}
                        />
                      </div>
                    )}

                    {reportType === "quarterly" && (
                      <>
                        <div>
                          <label className="field-label" htmlFor="scheme-qmonth">每季发送月份</label>
                          <select
                            id="scheme-qmonth"
                            className="select"
                            value={quarterMonth}
                            onChange={(event) => {
                              const nextMonth = Number(event.target.value);
                              setQuarterMonth(nextMonth);
                              syncInferredPeriodScope({ quarterMonth: nextMonth });
                            }}
                          >
                            {QUARTER_MONTH_LABELS.map((label, idx) => (
                              <option key={label} value={idx + 1}>
                                {label}
                              </option>
                            ))}
                          </select>
                        </div>
                        <div className="span-2">
                          <label className="field-label" htmlFor="scheme-qday">当月发送日（短月按月末）</label>
                          <input
                            id="scheme-qday"
                            className="input num"
                            type="number"
                            min={1}
                            max={31}
                            value={monthDay}
                            onChange={(event) => {
                              const nextDay = Number(event.target.value);
                              setMonthDay(nextDay);
                              syncInferredPeriodScope({ monthDay: nextDay });
                            }}
                          />
                        </div>
                      </>
                    )}

                    {reportType === "yearly" && (
                      <>
                        <div>
                          <label className="field-label" htmlFor="scheme-ymonth">每年发送月份</label>
                          <select
                            id="scheme-ymonth"
                            className="select"
                            value={yearMonth}
                            onChange={(event) => {
                              const nextMonth = Number(event.target.value);
                              setYearMonth(nextMonth);
                              syncInferredPeriodScope({ yearMonth: nextMonth });
                            }}
                          >
                            {Array.from({ length: 12 }, (_, idx) => idx + 1).map((month) => (
                              <option key={month} value={month}>
                                {month} 月
                              </option>
                            ))}
                          </select>
                        </div>
                        <div className="span-2">
                          <label className="field-label" htmlFor="scheme-yday">当月发送日（短月按月末）</label>
                          <input
                            id="scheme-yday"
                            className="input num"
                            type="number"
                            min={1}
                            max={31}
                            value={monthDay}
                            onChange={(event) => {
                              const nextDay = Number(event.target.value);
                              setMonthDay(nextDay);
                              syncInferredPeriodScope({ monthDay: nextDay });
                            }}
                          />
                        </div>
                      </>
                    )}
                  </>
                )}

                    <div className="span-2">
                      <label className="field-label" htmlFor="scheme-period-scope">
                        统计范围
                      </label>
                      <select
                        id="scheme-period-scope"
                        className="select"
                        value={periodScope}
                        onChange={(event) => {
                          setPeriodScope(event.target.value as ReportPeriodScope);
                          setPeriodScopeTouched(true);
                        }}
                      >
                        {getScheduleScopeOptions(reportType).map((option) => (
                          <option key={option.value} value={option.value}>
                            {option.label}
                          </option>
                        ))}
                      </select>
                      <span className="field-hint">
                        {canWriteSchedules && scheduleEnabled
                          ? describeScheduleWindowHint(reportType, periodScope, sendTime)
                          : describePeriodScopeWindowHint(reportType, periodScope)}
                      </span>
                    </div>

                    <div className="span-2">
                      <span className="field-label">投递渠道</span>
                      <div style={{ display: "flex", gap: 18, flexWrap: "wrap" }}>
                        <label className="checkbox-row">
                          <input
                            type="checkbox"
                            checked={channels.includes("wecom")}
                            onChange={() => setChannels((curr) => toggleListItem(curr, "wecom"))}
                          />
                          <span>企业微信（私聊）</span>
                        </label>
                        <label className="checkbox-row">
                          <input
                            type="checkbox"
                            checked={channels.includes("email")}
                            onChange={() => setChannels((curr) => toggleListItem(curr, "email"))}
                          />
                          <span>微软邮件推送</span>
                        </label>
                        <label className="checkbox-row">
                          <input
                            type="checkbox"
                            checked={channels.includes("webhook")}
                            onChange={() => setChannels((curr) => toggleListItem(curr, "webhook"))}
                          />
                          <span>Webhook 推送</span>
                        </label>
                      </div>
                      <span className="field-hint">
                        {channels.length === 0
                          ? "未选择投递渠道：立即生成与定时任务都只生成并归档，不对外发送。"
                          : !canSendReports
                            ? "当前账号没有报告投递权限：立即生成后仅归档；其他有权限的成员立即执行时会按此配置投递。"
                            : scheduleEnabled
                              ? "立即生成与定时推送共用以上渠道和接收人；立即生成会在本次报告完成后发送一次。"
                              : "立即生成会在本次报告完成后按以上渠道和接收人发送一次。"}
                      </span>
                    </div>

                    {channels.includes("wecom") && (
                      <div className="span-2">
                        <label className="field-label" htmlFor="scheme-wecom-recipients">
                          企业微信接收人 UserID（可选，留空则使用默认接收人）
                        </label>
                        <input
                          id="scheme-wecom-recipients"
                          className="input"
                          value={wecomRecipients}
                          onChange={(event) => setWecomRecipients(event.target.value)}
                          placeholder="留空默认发送至投递配置中绑定的个人；多个用逗号分隔"
                        />
                      </div>
                    )}

                    {channels.includes("email") && (
                      <div className="span-2">
                        <label className="field-label" htmlFor="scheme-recipients">
                          邮件收件人（多个用逗号分隔）
                        </label>
                        <input
                          id="scheme-recipients"
                          className="input"
                          value={recipients}
                          onChange={(event) => setRecipients(event.target.value)}
                          placeholder="analyst@example.com, partner@example.com"
                        />
                      </div>
                    )}
              </div>
            </section>
          </div>

          <footer className="drawer-form-foot">
            <button type="button" className="btn btn-secondary" onClick={onClose}>
              取消
            </button>
            <button type="submit" className="btn btn-primary" disabled={saving}>
              {saving ? "保存中…" : editingProfile ? "保存方案" : "创建报告方案"}
            </button>
          </footer>
        </form>
      </Drawer>

      {templateDrawer.open && (
        <ReportPromptTemplateDrawer
          editingTemplate={templateDrawer.editing}
          copySource={templateDrawer.copySource}
          initialKind={templateDrawer.initialKind}
          reportType={reportType}
          onClose={() =>
            setTemplateDrawer({
              open: false,
              editing: null,
              copySource: null,
              initialKind: "fulltext",
            })
          }
          onSaved={(savedTemplate, nextSettings) => {
            setTemplateDrawer({
              open: false,
              editing: null,
              copySource: null,
              initialKind: "fulltext",
            });
            onConfigReloaded(nextSettings);
            if (getPromptItemKind(savedTemplate) === "fulltext") {
              setEntry((curr) => ({
                ...curr,
                mode: "fulltext",
                fulltext: savedTemplate.content,
              }));
            } else {
              setEntry((curr) => ({
                ...curr,
                mode: "template",
                templateId: savedTemplate.id,
                templateValues: syncPeriodValuesInTemplate(
                  savedTemplate,
                  curr.templateValues,
                  reportType,
                ),
              }));
            }
          }}
        />
      )}
    </>
  );
}
