"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { api, formatDate, relativeTime } from "../lib/api";
import {
  downloadMarkdownFile,
  extractMarkdownExcerpt,
  REPORT_STATUS_META,
  REPORT_TYPE_BADGE_CLASS,
  REPORT_TYPE_LABELS,
  REPORT_TYPE_SHORT,
  REPORT_TYPES,
} from "../lib/markdown";
import {
  getPeriodScopeShortLabel,
  resolveSchedulePeriodScope,
} from "../lib/report-period";
import { describeDeliveryTargets, resolveProfileExecutionConfig } from "../lib/report-delivery";
import { getPromptItemKind, isPeriodPlaceholderKey } from "../lib/report-prompt-templates";
import type {
  Group,
  Report,
  ReportPromptConfig,
  ReportPromptProfile,
  ReportPromptTemplate,
  ReportSchedule,
  ReportType,
} from "../lib/types";
import { useAppShell } from "./layout/AppContext";
import { GenerateReportModal } from "./reports/GenerateReportModal";
import { ReportSchemeDrawer, type ReportSchemeStarter } from "./reports/ReportSchemeDrawer";
import { ScheduleEditorDrawer } from "./reports/ScheduleEditorDrawer";
import { ReportTemplateLibrary } from "./settings/ReportPromptsSettingsSection";
import { ReportDetailDrawer } from "./shared/ReportDetailDrawer";
import { SendReportModal } from "./shared/SendReportModal";
import { useConfirm } from "./ui/ConfirmDialog";
import {
  CopyIcon,
  DownloadIcon,
  EditIcon,
  PlusIcon,
  SearchIcon,
  SparkleIcon,
  TrashIcon,
} from "./ui/Icons";
import { useToast } from "./ui/ToastProvider";

type ReportsTabId = "archive" | "schemes" | "prompts";

const WEEK_DAYS = ["周一", "周二", "周三", "周四", "周五", "周六", "周日"];

function scheduleTiming(schedule: ReportSchedule) {
  if (schedule.report_type === "weekly") return `每${WEEK_DAYS[schedule.week_day - 1] ?? "周五"} `;
  if (schedule.report_type === "monthly") return `每月 ${schedule.month_day} 日 `;
  if (schedule.report_type === "quarterly") {
    const qm = schedule.quarter_month ?? 3;
    const qLabel = qm === 3 ? "每季末月" : `每季第 ${qm} 月`;
    return `${qLabel} ${schedule.month_day} 日 `;
  }
  if (schedule.report_type === "yearly") {
    return `每年 ${schedule.year_month ?? 12} 月 ${schedule.month_day} 日 `;
  }
  return "每天 ";
}

function readInitialTab(): ReportsTabId {
  if (typeof window === "undefined") return "archive";
  const raw = new URLSearchParams(window.location.search).get("tab");
  if (raw === "schemes" || raw === "archive") return raw;
  if (raw === "prompts" || raw === "templates") return "prompts";
  return "archive";
}

interface QuickStartCardDef {
  id: string;
  badge: string;
  reportType: ReportType;
  title: string;
  description: string;
  starter: ReportSchemeStarter;
}

const QUICK_START_CARDS: QuickStartCardDef[] = [
  {
    id: "industry-daily",
    badge: "最常用",
    reportType: "daily",
    title: "行业侧重日报",
    description: "按目标赛道、重点公司与核心指标，每日自动提炼行业情报与经营启示。",
    starter: {
      name: "行业市场日报",
      description: "聚焦重点赛道与核心公司的每日情报摘要",
      reportType: "daily",
      mode: "fulltext",
      templateId: "builtin_industry_focus",
      templateValues: { 报告周期: "日报" },
    },
  },
  {
    id: "competitor-weekly",
    badge: "竞品追踪",
    reportType: "weekly",
    title: "竞品动态周报",
    description: "每周汇总重点竞争对手的新品发布、价格调整、渠道扩张与市场动作。",
    starter: {
      name: "竞品动态周报",
      description: "持续跟踪核心竞品周度动向与应对建议",
      reportType: "weekly",
      mode: "fulltext",
      templateId: "builtin_competitor_watch",
      templateValues: { 报告周期: "周报" },
    },
  },
  {
    id: "industry-quarterly",
    badge: "周期复盘",
    reportType: "quarterly",
    title: "行业季报 / 年报",
    description: "跨月度沉淀行业格局演变、法规标准与中长期趋势，支持季报与年报定时推送。",
    starter: {
      name: "行业趋势季报",
      description: "面向管理层的季度行业复盘与战略研判",
      reportType: "quarterly",
      mode: "fulltext",
      templateId: "builtin_industry_focus",
      templateValues: { 报告周期: "季报" },
    },
  },
];

export function ReportsView() {
  const { refreshShell, hasPermission } = useAppShell();
  const { toast } = useToast();
  const { confirm } = useConfirm();

  const canWriteReports = hasPermission("reports:write");
  const canSendReports = hasPermission("reports:send");
  const canReadSchedules = hasPermission("schedules:read");
  const canWriteSchedules = hasPermission("schedules:write");

  const [groups, setGroups] = useState<Group[]>([]);
  const [schedules, setSchedules] = useState<ReportSchedule[]>([]);
  const [reports, setReports] = useState<Report[]>([]);
  const [promptConfig, setPromptConfig] = useState<ReportPromptConfig | null>(null);
  const [loading, setLoading] = useState(true);

  const [activeTab, setActiveTab] = useState<ReportsTabId>(readInitialTab);

  // Archive filters
  const [archiveSearch, setArchiveSearch] = useState("");
  const [typeFilter, setTypeFilter] = useState<"all" | ReportType>("all");
  const [schemeFilter, setSchemeFilter] = useState<string>("all");

  // Schemes filters
  const [schemeTypeFilter, setSchemeTypeFilter] = useState<"all" | ReportType>("all");

  // Drawers & Modals
  const [selectedReport, setSelectedReport] = useState<Report | null>(null);
  const [sendTarget, setSendTarget] = useState<Report | null>(null);
  const [generateModal, setGenerateModal] = useState<{ open: boolean }>({ open: false });
  const [runningProfileId, setRunningProfileId] = useState<string | null>(null);

  const [schemeDrawer, setSchemeDrawer] = useState<{
    open: boolean;
    editing: ReportPromptProfile | null;
    copySource: ReportPromptProfile | null;
    starter: ReportSchemeStarter | null;
    autoFocusSchedule: boolean;
  }>({
    open: false,
    editing: null,
    copySource: null,
    starter: null,
    autoFocusSchedule: false,
  });

  const [scheduleDrawer, setScheduleDrawer] = useState<{
    open: boolean;
    editing: ReportSchedule | null;
    boundProfileId: string | null;
  }>({
    open: false,
    editing: null,
    boundProfileId: null,
  });

  const load = useCallback(async () => {
    try {
      const [nextGroups, nextSchedules, reportResult, nextPrompts] = await Promise.all([
        api<Group[]>("/v1/groups").catch(() => []),
        canReadSchedules ? api<ReportSchedule[]>("/v1/report-schedules") : Promise.resolve([]),
        api<{ items: Report[] }>("/v1/reports?limit=100"),
        api<ReportPromptConfig>("/v1/reports/prompts").catch(() => null),
      ]);
      setGroups(nextGroups);
      setSchedules(nextSchedules);
      setReports(reportResult.items);
      if (nextPrompts) setPromptConfig(nextPrompts);
    } catch (error) {
      toast((error as Error).message, "error");
    } finally {
      setLoading(false);
    }
  }, [canReadSchedules, toast]);

  useEffect(() => {
    void load();
  }, [load]);

  const hasPendingReports = useMemo(
    () => reports.some((item) => item.status === "pending"),
    [reports],
  );

  useEffect(() => {
    if (!hasPendingReports) return;
    const timer = window.setInterval(() => {
      void load();
    }, 3000);
    return () => window.clearInterval(timer);
  }, [hasPendingReports, load]);

  function selectTab(nextTab: ReportsTabId) {
    setActiveTab(nextTab);
    if (typeof window !== "undefined") {
      const nextUrl = nextTab === "archive" ? "/reports" : `/reports?tab=${nextTab}`;
      window.history.replaceState(null, "", nextUrl);
    }
  }

  const groupMap = useMemo(() => new Map(groups.map((g) => [g.id, g])), [groups]);
  const profiles = useMemo(() => promptConfig?.profiles ?? [], [promptConfig]);
  const templates = useMemo(() => promptConfig?.templates ?? [], [promptConfig]);

  const templateMap = useMemo(
    () => new Map(templates.map((tpl) => [tpl.id, tpl])),
    [templates],
  );
  const profileIds = useMemo(() => new Set(profiles.map((p) => p.id)), [profiles]);

  const schedulesByProfile = useMemo(() => {
    const map = new Map<string, ReportSchedule[]>();
    for (const schedule of schedules) {
      if (schedule.prompt_id && profileIds.has(schedule.prompt_id)) {
        const list = map.get(schedule.prompt_id) ?? [];
        list.push(schedule);
        map.set(schedule.prompt_id, list);
      }
    }
    return map;
  }, [profileIds, schedules]);

  const standaloneSchedules = useMemo(
    () => schedules.filter((s) => !s.prompt_id || !profileIds.has(s.prompt_id)),
    [profileIds, schedules],
  );

  const activeScheduleCount = useMemo(
    () => schedules.filter((s) => s.enabled).length,
    [schedules],
  );

  const filteredReports = useMemo(() => {
    const keyword = archiveSearch.trim().toLowerCase();
    return reports.filter((r) => {
      if (typeFilter !== "all" && r.report_type !== typeFilter) return false;
      if (schemeFilter !== "all" && r.prompt_id !== schemeFilter) {
        return false;
      }
      if (keyword) {
        const hay = `${r.title} ${r.prompt_name ?? ""} ${r.summary_markdown ?? ""} ${r.content_markdown ?? ""}`.toLowerCase();
        if (!hay.includes(keyword)) return false;
      }
      return true;
    });
  }, [archiveSearch, reports, schemeFilter, typeFilter]);

  const filteredProfiles = useMemo(
    () =>
      profiles.filter((profile) =>
        schemeTypeFilter === "all" ? true : profile.reportType === schemeTypeFilter,
      ),
    [profiles, schemeTypeFilter],
  );

  function openNewSchemeDrawer(starter?: ReportSchemeStarter) {
    if (!promptConfig) {
      toast("配置正在加载，请稍候重试", "warn");
      return;
    }
    setSchemeDrawer({
      open: true,
      editing: null,
      copySource: null,
      starter: starter ?? null,
      autoFocusSchedule: false,
    });
  }

  function openEditSchemeDrawer(profile: ReportPromptProfile, autoFocusSchedule = false) {
    if (!promptConfig) return;
    setSchemeDrawer({
      open: true,
      editing: profile,
      copySource: null,
      starter: null,
      autoFocusSchedule,
    });
  }

  function openCopySchemeDrawer(profile: ReportPromptProfile) {
    if (!promptConfig) return;
    setSchemeDrawer({
      open: true,
      editing: null,
      copySource: profile,
      starter: null,
      autoFocusSchedule: false,
    });
  }

  function openSchemeFromTemplate(template: ReportPromptTemplate) {
    const inferredType: ReportType =
      template.id.includes("weekly") || template.name.includes("周报")
        ? "weekly"
        : template.id.includes("monthly") || template.name.includes("月报")
          ? "monthly"
          : template.id.includes("quarterly") || template.name.includes("季报")
            ? "quarterly"
            : template.id.includes("yearly") || template.name.includes("年报")
              ? "yearly"
              : "daily";
    if (getPromptItemKind(template) === "fulltext") {
      openNewSchemeDrawer({
        mode: "fulltext",
        fulltext: template.content,
        name: template.name.replace(/提示词$/, ""),
        description: template.description,
        reportType: inferredType,
      });
      return;
    }
    openNewSchemeDrawer({
      mode: "template",
      templateId: template.id,
      reportType: inferredType,
      templateValues: { 报告周期: REPORT_TYPE_LABELS[inferredType] },
    });
  }

  async function handleDeleteProfile(profile: ReportPromptProfile) {
    const linked = schedulesByProfile.get(profile.id) ?? [];
    const ok = await confirm({
      title: "删除报告方案",
      description:
        linked.length > 0
          ? `确定删除报告方案「${profile.name}」吗？该方案关联的 ${linked.length} 个定时推送计划也会一并删除，历史已生成的报告仍会保留在报告归档中。`
          : `确定删除报告方案「${profile.name}」吗？已生成的历史报告仍会保留在报告归档中。`,
      danger: true,
    });
    if (!ok) return;

    try {
      const result = await api<{ deleted: true; settings: ReportPromptConfig }>(
        `/v1/reports/prompt-profiles/${profile.id}`,
        { method: "DELETE" },
      );
      setPromptConfig(result.settings);
      toast(`已删除报告方案「${profile.name}」`, "warn");
      await load();
      refreshShell();
    } catch (error) {
      toast((error as Error).message, "error");
    }
  }

  async function handleToggleSchedule(schedule: ReportSchedule) {
    const hasBoundProfile = Boolean(schedule.prompt_id && profileIds.has(schedule.prompt_id));
    if (!schedule.enabled && !(schedule.channels ?? []).length) {
      toast("该定时计划尚未配置投递渠道，请先编辑方案选择渠道后再启用", "warn");
      return;
    }
    try {
      await api(`/v1/report-schedules/${schedule.id}`, {
        method: "PATCH",
        body: JSON.stringify({
          name: schedule.name,
          reportType: schedule.report_type,
          groupIds: schedule.group_ids,
          timezone: schedule.timezone,
          sendTime: schedule.send_time,
          weekDay: schedule.week_day,
          monthDay: schedule.month_day,
          quarterMonth: schedule.quarter_month ?? 3,
          yearMonth: schedule.year_month ?? 12,
          periodScope: resolveSchedulePeriodScope(schedule),
          channels: schedule.channels,
          recipients: schedule.recipients,
          ...(hasBoundProfile ? { promptId: schedule.prompt_id } : {}),
          systemPrompt: schedule.system_prompt ?? "",
          enabled: !schedule.enabled,
        }),
      });
      toast(schedule.enabled ? `已暂停定时推送「${schedule.name}」` : `已启用定时推送「${schedule.name}」`);
      await load();
    } catch (error) {
      toast((error as Error).message, "error");
    }
  }

  async function handleDeleteSchedule(schedule: ReportSchedule) {
    const ok = await confirm({
      title: "删除定时推送计划",
      description: `确定删除计划「${schedule.name}」吗？报告方案本身及历史已生成的报告都会保留。`,
      danger: true,
    });
    if (!ok) return;

    try {
      // 兼容旧方案：投递配置此前只存在主定时计划上，删除计划前先回写到方案，避免丢失立即生成时的投递目标
      const linkedProfile = schedule.prompt_id
        ? profiles.find((profile) => profile.id === schedule.prompt_id) ?? null
        : null;
      const isPrimarySchedule = Boolean(
        linkedProfile && schedulesByProfile.get(linkedProfile.id)?.[0]?.id === schedule.id,
      );
      if (
        linkedProfile &&
        isPrimarySchedule &&
        linkedProfile.deliveryChannels === undefined
      ) {
        await api(`/v1/reports/prompt-profiles/${linkedProfile.id}`, {
          method: "PATCH",
          body: JSON.stringify({
            name: linkedProfile.name,
            description: linkedProfile.description,
            reportType: linkedProfile.reportType,
            groupIds: linkedProfile.groupIds ?? [],
            mode: linkedProfile.mode,
            fulltext: linkedProfile.fulltext,
            templateId: linkedProfile.templateId,
            templateValues: linkedProfile.templateValues,
            deliveryChannels: schedule.channels ?? [],
            deliveryRecipients: schedule.recipients ?? [],
            periodScope: resolveSchedulePeriodScope(schedule),
          }),
        });
      }
      await api(`/v1/report-schedules/${schedule.id}`, { method: "DELETE" });
      toast(`已删除定时计划「${schedule.name}」`, "warn");
      await load();
      refreshShell();
    } catch (error) {
      toast((error as Error).message, "error");
    }
  }

  async function handleDeleteReport(report: Report) {
    const ok = await confirm({
      title: "删除报告",
      description: `确定永久删除报告《${report.title}》吗？正文、历史编辑版本及投递记录会一并删除，此操作无法撤销。`,
      danger: true,
    });
    if (!ok) return;

    try {
      await api(`/v1/reports/${report.id}`, { method: "DELETE" });
      toast(`已删除报告《${report.title}》`, "warn");
      setReports((current) => current.filter((item) => item.id !== report.id));
      setSelectedReport((current) => (current?.id === report.id ? null : current));
      refreshShell();
    } catch (error) {
      toast((error as Error).message, "error");
    }
  }

  function handleGeneratedReport(report: Report) {
    setGenerateModal({ open: false });
    if (report.status === "pending") {
      setReports((current) => [report, ...current.filter((item) => item.id !== report.id)]);
      selectTab("archive");
    } else {
      setSelectedReport(report);
    }
    void load();
    refreshShell();
  }

  /**
   * 方案卡片的一键执行：按方案已保存的配置（周期/范围/分组/提示词/投递）立即生成一次；
   * 有可用投递配置且有投递权限时，报告生成完成后自动投递一次。不会改动任何定时计划。
   */
  async function handleRunProfileNow(profile: ReportPromptProfile) {
    if (runningProfileId) return;
    const primarySchedule = schedulesByProfile.get(profile.id)?.[0] ?? null;
    const execution = resolveProfileExecutionConfig(profile, primarySchedule);
    const shouldDeliver = canSendReports && execution.channels.length > 0;
    const targetSummary = shouldDeliver
      ? describeDeliveryTargets(execution.channels, execution.recipients)
      : "";
    setRunningProfileId(profile.id);
    try {
      const report = await api<Report>("/v1/reports/generate", {
        method: "POST",
        body: JSON.stringify({
          reportType: profile.reportType,
          periodScope: execution.periodScope,
          groupIds: profile.groupIds ?? [],
          promptId: profile.id,
          ...(shouldDeliver
            ? {
                send: true,
                channels: execution.channels,
                recipients: execution.recipients,
              }
            : {}),
        }),
      });
      if (report.status === "failed") {
        toast(report.error || "报告生成失败，请检查 LLM 配置", "error");
      } else if (report.status === "pending") {
        if (shouldDeliver) {
          toast(`已提交后台生成，完成后将自动投递至 ${targetSummary}`);
        } else {
          toast(
            canSendReports
              ? "已提交后台生成；未配置投递渠道，本次仅归档"
              : "已提交后台生成；当前账号无投递权限，本次仅归档",
          );
        }
      } else if (report.status === "delivery_failed") {
        toast(`《${report.title}》已生成，但自动投递失败，请在归档中查看原因并补发`, "error");
      } else if (report.status === "sent") {
        toast(`《${report.title}》已生成并投递至 ${targetSummary}`);
      } else {
        toast(`《${report.title}》已生成并归档`);
      }
      handleGeneratedReport(report);
    } catch (error) {
      toast((error as Error).message, "error");
    } finally {
      setRunningProfileId(null);
    }
  }

  const editingSchemeSchedules = schemeDrawer.editing
    ? schedulesByProfile.get(schemeDrawer.editing.id) ?? []
    : [];
  const copySourceSchedules = schemeDrawer.copySource
    ? schedulesByProfile.get(schemeDrawer.copySource.id) ?? []
    : [];

  return (
    <div className="container">
      <div className="page-header">
        <div>
          <h2>报告中心</h2>
          <p>
            一站式配置行业报告方案、定时推送与报告提示词（纯文本与模板），沉淀日报、周报、月报、季报与年报。
          </p>
        </div>
        {canWriteReports && (
          <div className="page-actions">
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => openNewSchemeDrawer()}
            >
              <PlusIcon />
              <span>新建报告方案</span>
            </button>
            <button
              type="button"
              className="btn btn-primary"
              title="临时生成用于预览校对：可调整周期与提示词，仅生成归档，不会自动投递"
              onClick={() => setGenerateModal({ open: true })}
            >
              <SparkleIcon />
              <span>临时生成预览</span>
            </button>
          </div>
        )}
      </div>

      {/* Primary 3-Tab Navigation */}
      <div className="reports-tab-bar">
        <div className="segmented" role="tablist" aria-label="报告中心视图">
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "archive"}
            className={activeTab === "archive" ? "active" : ""}
            onClick={() => selectTab("archive")}
          >
            报告归档（{reports.length}）
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "schemes"}
            className={activeTab === "schemes" ? "active" : ""}
            onClick={() => selectTab("schemes")}
          >
            报告方案与定时（{profiles.length}）
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "prompts"}
            className={activeTab === "prompts" ? "active" : ""}
            onClick={() => selectTab("prompts")}
          >
            报告提示词（{templates.length}）
          </button>
        </div>
      </div>

      {loading ? (
        <div className="skeleton-grid">
          <div className="skeleton-box" />
          <div className="skeleton-box" />
          <div className="skeleton-box" />
        </div>
      ) : activeTab === "archive" ? (
        /* ================= TAB 1: REPORT ARCHIVE ================= */
        <div className="prompt-editor-stack" style={{ gap: 16 }}>
          <div className="archive-toolbar">
            <div className="archive-search-wrap">
              <SearchIcon width={15} height={15} />
              <input
                type="search"
                className="input"
                value={archiveSearch}
                onChange={(event) => setArchiveSearch(event.target.value)}
                placeholder="搜索报告标题、方案名称或正文关键词…"
                aria-label="搜索报告"
              />
            </div>

            <div className="pill-row">
              <button
                type="button"
                className={`filter-pill ${typeFilter === "all" ? "active" : ""}`}
                onClick={() => setTypeFilter("all")}
              >
                全部
              </button>
              {REPORT_TYPES.map((key) => (
                <button
                  key={key}
                  type="button"
                  className={`filter-pill ${typeFilter === key ? "active" : ""}`}
                  onClick={() => setTypeFilter(key)}
                >
                  {REPORT_TYPE_LABELS[key]}
                </button>
              ))}
            </div>

            {profiles.length > 0 && (
              <select
                className="select archive-scheme-select"
                aria-label="按报告方案筛选"
                value={schemeFilter}
                onChange={(event) => setSchemeFilter(event.target.value)}
              >
                <option value="all">全部方案</option>
                {profiles.map((profile) => (
                  <option key={profile.id} value={profile.id}>
                    {profile.name}
                  </option>
                ))}
              </select>
            )}
          </div>

          {filteredReports.length > 0 ? (
            <section className="reports-grid-v2">
              {filteredReports.map((report) => {
                const statusMeta = REPORT_STATUS_META[report.status] ?? {
                  label: report.status,
                  tone: "neutral" as const,
                };
                const typeTone = REPORT_TYPE_BADGE_CLASS[report.report_type] ?? "badge-neutral";

                const isPending = report.status === "pending";

                return (
                  <article
                    key={report.id}
                    className={`report-card-v2 ${isPending ? "is-pending" : ""}`}
                    onClick={() => setSelectedReport(report)}
                  >
                    <div className="report-card-top">
                      <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                        <span className={`badge ${typeTone}`}>
                          {REPORT_TYPE_LABELS[report.report_type] ?? report.report_type}
                        </span>
                        {report.prompt_name && (
                          <span
                            className="badge badge-emerald"
                            style={{ maxWidth: 180, overflow: "hidden", textOverflow: "ellipsis" }}
                          >
                            {report.prompt_name}
                          </span>
                        )}
                      </div>
                      <span className={`badge badge-${statusMeta.tone}`}>
                        <i className={`badge-dot ${isPending ? "is-pulsing" : ""}`} />
                        {statusMeta.label}
                      </span>
                    </div>

                    <h3>{report.title}</h3>

                    <p className="report-excerpt">
                      {isPending
                        ? "Agent 正在容器沙箱中检索文章并撰写报告，完成后自动更新…"
                        : report.error
                          ? `异常说明：${report.error}`
                          : report.summary_markdown?.trim()
                            ? extractMarkdownExcerpt(report.summary_markdown, 180)
                            : extractMarkdownExcerpt(report.content_markdown)}
                    </p>

                    <div className="report-card-foot">
                      <span className="num">
                        {isPending
                          ? `后台生成中 · ${formatDate(report.created_at)}`
                          : `${report.document_count} 篇 · ${report.source_count} 源 · ${formatDate(report.created_at)}`}
                      </span>
                      <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
                        {!isPending && report.status !== "failed" && canSendReports && (
                          <button
                            type="button"
                            className="btn btn-soft btn-xs"
                            onClick={(event) => {
                              event.stopPropagation();
                              setSendTarget(report);
                            }}
                          >
                            {report.status === "delivery_failed" ? "补发" : "投递"}
                          </button>
                        )}
                        {!isPending && (
                          <button
                            type="button"
                            className="icon-btn"
                            title="下载 Markdown"
                            aria-label={`下载 ${report.title}`}
                            onClick={(event) => {
                              event.stopPropagation();
                              downloadMarkdownFile(report.title, report.content_markdown);
                              toast("已开始下载 Markdown 文件");
                            }}
                          >
                            <DownloadIcon width={15} height={15} />
                          </button>
                        )}
                        {canWriteReports && (
                          <button
                            type="button"
                            className="icon-btn danger"
                            title="删除报告"
                            aria-label={`删除 ${report.title}`}
                            onClick={(event) => {
                              event.stopPropagation();
                              void handleDeleteReport(report);
                            }}
                          >
                            <TrashIcon width={15} height={15} />
                          </button>
                        )}
                      </div>
                    </div>
                  </article>
                );
              })}
            </section>
          ) : (
            <div className="empty-state">
              <strong>
                {reports.length ? "没有符合筛选条件的报告" : "还没有已生成的市场报告"}
              </strong>
              <p>
                {reports.length
                  ? "尝试切换周期、方案筛选或清空搜索关键词。"
                  : "可先在「报告方案与定时」创建贴合行业的报告方案，或直接点击下方按钮生成首份报告。"}
              </p>
              <div className="empty-actions">
                {reports.length > 0 ? (
                  <button
                    type="button"
                    className="btn btn-secondary"
                    onClick={() => {
                      setArchiveSearch("");
                      setTypeFilter("all");
                      setSchemeFilter("all");
                    }}
                  >
                    重置筛选条件
                  </button>
                ) : (
                  <>
                    {canWriteReports && (
                      <button
                        type="button"
                        className="btn btn-secondary"
                        onClick={() => selectTab("schemes")}
                      >
                        配置报告方案
                      </button>
                    )}
                    {canWriteReports && (
                      <button
                        type="button"
                        className="btn btn-primary"
                        onClick={() => setGenerateModal({ open: true })}
                      >
                        <SparkleIcon />
                        <span>立即生成报告</span>
                      </button>
                    )}
                  </>
                )}
              </div>
            </div>
          )}
        </div>
      ) : activeTab === "schemes" ? (
        /* ================= TAB 2: REPORT SCHEMES & SCHEDULES ================= */
        <div className="prompt-editor-stack" style={{ gap: 18 }}>
          <div className="schemes-overview-bar">
            <div className="schemes-overview-meta">
              <span>
                已配置 <strong>{profiles.length}</strong> 套报告方案
                {canReadSchedules && (
                  <>
                    {" "}
                    · <strong>{activeScheduleCount}</strong> / {schedules.length} 个定时计划运行中
                  </>
                )}
              </span>
              {profiles.length > 0 && (
                <div className="pill-row">
                  <button
                    type="button"
                    className={`filter-pill ${schemeTypeFilter === "all" ? "active" : ""}`}
                    style={{ padding: "3px 10px", fontSize: 12 }}
                    onClick={() => setSchemeTypeFilter("all")}
                  >
                    全部
                  </button>
                  {REPORT_TYPES.map((type) => (
                    <button
                      key={type}
                      type="button"
                      className={`filter-pill ${schemeTypeFilter === type ? "active" : ""}`}
                      style={{ padding: "3px 10px", fontSize: 12 }}
                      onClick={() => setSchemeTypeFilter(type)}
                    >
                      {REPORT_TYPE_LABELS[type]}
                    </button>
                  ))}
                </div>
              )}
            </div>

            {canWriteReports && profiles.length > 0 && (
              <div className="prompt-editor-actions">
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  onClick={() => openNewSchemeDrawer()}
                >
                  <PlusIcon />
                  <span>新建报告方案</span>
                </button>
              </div>
            )}
          </div>

          {profiles.length > 0 ? (
            filteredProfiles.length > 0 ? (
              <div className="schemes-grid">
                {filteredProfiles.map((profile) => {
                  const tpl = profile.templateId ? templateMap.get(profile.templateId) : null;
                  const linkedSchedules = schedulesByProfile.get(profile.id) ?? [];
                  const primarySchedule = linkedSchedules[0] ?? null;
                  const execution = resolveProfileExecutionConfig(profile, primarySchedule);
                  const willDeliver = canSendReports && execution.channels.length > 0;
                  const deliverySummary = willDeliver
                    ? describeDeliveryTargets(execution.channels, execution.recipients)
                    : "";
                  const executionHint = willDeliver
                    ? `点击立即生成：完成后自动投递至 ${deliverySummary}`
                    : !canSendReports
                      ? "点击立即生成：仅生成归档（当前账号无投递权限）"
                      : execution.channels.length === 0
                        ? "点击立即生成：仅生成归档（未配置投递渠道）"
                        : "点击立即生成：仅生成归档";
                  const filledTags =
                    profile.mode === "template" && tpl
                      ? tpl.fields
                          .filter((field) => !isPeriodPlaceholderKey(field.key))
                          .map((field) => ({
                            label: field.label,
                            value: profile.templateValues[field.key]?.trim() ?? "",
                          }))
                          .filter((item) => item.value)
                      : [];
                  const resolvedGroups = (profile.groupIds ?? [])
                    .map((id) => groupMap.get(id))
                    .filter((item): item is Group => Boolean(item));

                  return (
                    <article key={profile.id} className="scheme-card">
                      <div className="scheme-card-head">
                        <div className="prompt-profile-title-wrap">
                          <span className={`badge ${REPORT_TYPE_BADGE_CLASS[profile.reportType]}`}>
                            {REPORT_TYPE_LABELS[profile.reportType]}
                          </span>
                          <strong>{profile.name}</strong>
                          <span className="badge badge-neutral">
                            {profile.mode === "template"
                              ? `模板 · ${tpl?.name ?? "自定义"}`
                              : "纯文本提示词"}
                          </span>
                        </div>
                      </div>

                      {profile.description && (
                        <p className="prompt-profile-desc">{profile.description}</p>
                      )}

                      <div className="prompt-profile-tags">
                        {resolvedGroups.length > 0 ? (
                          resolvedGroups.map((group) => (
                            <span key={group.id} className="prompt-field-chip scheme-group-chip">
                              <i style={{ background: group.color }} />
                              {group.name}
                            </span>
                          ))
                        ) : (
                          <span className="prompt-field-chip">覆盖：全部分组</span>
                        )}
                        {filledTags.slice(0, 3).map((item) => (
                          <span key={item.label} className="prompt-field-chip">
                            {item.label}：{item.value}
                          </span>
                        ))}
                        {filledTags.length > 3 && (
                          <span className="prompt-field-chip">+{filledTags.length - 3} 项</span>
                        )}
                      </div>

                      <p className="prompt-profile-excerpt">{profile.renderedPrompt}</p>

                      {/* Embedded Schedule Strip */}
                      {canReadSchedules && (
                        <div className="scheme-schedule-strip">
                          {linkedSchedules.length > 0 ? (
                            <>
                              {linkedSchedules.map((schedule, scheduleIndex) => {
                                const channelText =
                                  (schedule.channels ?? [])
                                    .map((c) => (c === "wecom" ? "企业微信" : c === "email" ? "邮件" : "Webhook"))
                                    .join(" + ") || "未选通道";
                                const scopeText = getPeriodScopeShortLabel(
                                  schedule.report_type,
                                  resolveSchedulePeriodScope(schedule),
                                );
                                return (
                                  <div key={schedule.id} className="scheme-schedule-row">
                                    <div className="scheme-schedule-info">
                                      <span
                                        className={`scheme-schedule-dot ${
                                          schedule.enabled ? "on" : "off"
                                        }`}
                                      />
                                      <div className="scheme-schedule-text">
                                        <strong>
                                          {scheduleTiming(schedule)}
                                          {schedule.send_time} · {scopeText}
                                        </strong>
                                        <span>
                                          {channelText} ·{" "}
                                          {schedule.last_run_at
                                            ? `上次 ${relativeTime(schedule.last_run_at)}`
                                            : "尚未执行"}
                                        </span>
                                      </div>
                                    </div>
                                    {canWriteSchedules ? (
                                      <div className="scheme-schedule-actions">
                                        <button
                                          type="button"
                                          className="icon-btn"
                                          title={
                                            scheduleIndex === 0
                                              ? "在方案中编辑主定时计划与投递配置"
                                              : "编辑定时推送"
                                          }
                                          aria-label={`编辑定时 ${schedule.name}`}
                                          onClick={() =>
                                            scheduleIndex === 0
                                              ? openEditSchemeDrawer(profile, true)
                                              : setScheduleDrawer({
                                                  open: true,
                                                  editing: schedule,
                                                  boundProfileId: profile.id,
                                                })
                                          }
                                        >
                                          <EditIcon width={14} height={14} />
                                        </button>
                                        <button
                                          type="button"
                                          className="icon-btn danger"
                                          title="删除定时推送"
                                          aria-label={`删除定时 ${schedule.name}`}
                                          onClick={() => void handleDeleteSchedule(schedule)}
                                        >
                                          <TrashIcon width={14} height={14} />
                                        </button>
                                        <button
                                          type="button"
                                          className={`switch-btn ${schedule.enabled ? "on" : ""}`}
                                          aria-label={
                                            schedule.enabled ? "暂停定时推送" : "启用定时推送"
                                          }
                                          onClick={() => void handleToggleSchedule(schedule)}
                                        >
                                          <i />
                                        </button>
                                      </div>
                                    ) : (
                                      <span
                                        className={`badge ${
                                          schedule.enabled ? "badge-emerald" : "badge-neutral"
                                        }`}
                                      >
                                        {schedule.enabled ? "运行中" : "已暂停"}
                                      </span>
                                    )}
                                  </div>
                                );
                              })}
                              {canWriteSchedules && (
                                <div className="scheme-schedule-more">
                                  <button
                                    type="button"
                                    className="btn btn-ghost btn-xs"
                                    onClick={() =>
                                      setScheduleDrawer({
                                        open: true,
                                        editing: null,
                                        boundProfileId: profile.id,
                                      })
                                    }
                                  >
                                    <PlusIcon width={12} height={12} />
                                    <span>再加一条定时推送</span>
                                  </button>
                                </div>
                              )}
                            </>
                          ) : (
                            <div className="scheme-schedule-empty">
                              <span>当前仅手动生成，尚未开启定时推送</span>
                              {canWriteSchedules && canWriteReports && (
                                <button
                                  type="button"
                                  className="btn btn-ghost btn-xs"
                                  onClick={() => openEditSchemeDrawer(profile, true)}
                                >
                                  <PlusIcon width={12} height={12} />
                                  <span>开启定时推送</span>
                                </button>
                              )}
                            </div>
                          )}
                        </div>
                      )}

                      <p
                        className="scheme-execution-hint"
                        title={willDeliver ? `本次将投递至：${deliverySummary}` : executionHint}
                      >
                        {executionHint}
                      </p>

                      <div className="scheme-card-foot">
                        {canWriteReports && (
                          <button
                            type="button"
                            className="btn btn-soft btn-sm"
                            disabled={Boolean(runningProfileId)}
                            title={
                              willDeliver
                                ? `按方案配置立即生成一次，完成后自动投递至：${deliverySummary}`
                                : "按方案配置立即生成一次，仅归档，不自动投递"
                            }
                            onClick={() => void handleRunProfileNow(profile)}
                          >
                            <SparkleIcon width={14} height={14} />
                            <span>
                              {runningProfileId === profile.id
                                ? "正在提交…"
                                : willDeliver
                                  ? "立即生成并投递"
                                  : "立即生成"}
                            </span>
                          </button>
                        )}
                        {canWriteReports && (
                          <div className="prompt-editor-actions" style={{ marginLeft: "auto" }}>
                            <button
                              type="button"
                              className="btn btn-ghost btn-xs"
                              onClick={() => openEditSchemeDrawer(profile)}
                            >
                              <EditIcon width={13} height={13} />
                              <span>编辑</span>
                            </button>
                            <button
                              type="button"
                              className="btn btn-ghost btn-xs"
                              onClick={() => openCopySchemeDrawer(profile)}
                            >
                              <CopyIcon width={13} height={13} />
                              <span>复制</span>
                            </button>
                            <button
                              type="button"
                              className="btn btn-danger-ghost btn-xs"
                              onClick={() => void handleDeleteProfile(profile)}
                            >
                              <TrashIcon width={13} height={13} />
                              <span>删除</span>
                            </button>
                          </div>
                        )}
                      </div>
                    </article>
                  );
                })}
              </div>
            ) : (
              <div className="prompt-empty-box">
                <strong>当前周期下暂无报告方案</strong>
                <p>
                  {schemeTypeFilter !== "all"
                    ? `可以新建一套${REPORT_TYPE_LABELS[schemeTypeFilter]}方案，或切换至「全部」查看已有方案。`
                    : "可以新建一套报告方案。"}
                </p>
                {canWriteReports && (
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    onClick={() =>
                      openNewSchemeDrawer(
                        schemeTypeFilter !== "all"
                          ? {
                              reportType: schemeTypeFilter,
                              templateValues: { 报告周期: REPORT_TYPE_LABELS[schemeTypeFilter] },
                            }
                          : undefined,
                      )
                    }
                  >
                    <PlusIcon />
                    <span>
                      {schemeTypeFilter !== "all"
                        ? `新建${REPORT_TYPE_LABELS[schemeTypeFilter]}方案`
                        : "新建报告方案"}
                    </span>
                  </button>
                )}
              </div>
            )
          ) : (
            /* Quick-start Onboarding Gallery when 0 schemes exist */
            <section className="card quick-start-panel">
              <div className="quick-start-head">
                <div>
                  <h3>从常用场景快速创建您的第一套报告方案</h3>
                  <p>
                    一套报告方案将「报告周期、覆盖分组、提示词侧重方向与定时自动推送」收口在一起。创建后即可一键生成，或开启定时自动送达。
                  </p>
                </div>
                {canWriteReports && (
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    onClick={() => openNewSchemeDrawer()}
                  >
                    <PlusIcon />
                    <span>从空白新建</span>
                  </button>
                )}
              </div>

              <div className="quick-start-grid">
                {QUICK_START_CARDS.map((card) => (
                  <button
                    key={card.id}
                    type="button"
                    className="quick-start-card"
                    disabled={!canWriteReports}
                    onClick={() => openNewSchemeDrawer(card.starter)}
                  >
                    <div className="quick-start-card-top">
                      <span className={`badge ${REPORT_TYPE_BADGE_CLASS[card.reportType]}`}>
                        {REPORT_TYPE_LABELS[card.reportType]}
                      </span>
                      <span className="badge badge-neutral">{card.badge}</span>
                    </div>
                    <strong>{card.title}</strong>
                    <p>{card.description}</p>
                    <span className="quick-start-cta">
                      <SparkleIcon width={13} height={13} />
                      <span>快速配置此方案</span>
                    </span>
                  </button>
                ))}
              </div>
            </section>
          )}

          {/* Legacy unlinked schedules migration strip (disappears once bound or deleted) */}
          {canReadSchedules && standaloneSchedules.length > 0 && (
            <section className="card">
              <div className="card-head">
                <div>
                  <h3>待关联方案的历史定时计划（{standaloneSchedules.length}）</h3>
                  <p>
                    定时推送计划需归属于具体的报告方案。请将以下历史计划关联到已有方案或直接删除，清理完成后此提示区将自动消失。
                  </p>
                </div>
              </div>
              <div>
                {standaloneSchedules.map((schedule) => {
                  const groupLabels = schedule.group_ids?.length
                    ? schedule.group_ids.map((id) => groupMap.get(id)?.name ?? "已删除分组")
                    : ["全部分组"];
                  const channelLabels = (schedule.channels ?? []).map((c) =>
                    c === "wecom" ? "企业微信" : c === "email" ? "邮件" : "Webhook",
                  );

                  const builtinPrompt = schedule.prompt_id ? templateMap.get(schedule.prompt_id) : null;

                  return (
                    <div className="schedule-item" key={schedule.id}>
                      <div className={`sched-badge ${schedule.report_type}`}>
                        {REPORT_TYPE_SHORT[schedule.report_type] ?? "报"}
                      </div>
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                          <strong style={{ fontSize: 15 }}>{schedule.name}</strong>
                          <span className="badge badge-amber">待关联方案</span>
                          {schedule.system_prompt?.trim() ? (
                            <span className="badge badge-indigo">含自定义提示词</span>
                          ) : builtinPrompt ? (
                            <span className="badge badge-neutral">{builtinPrompt.name}</span>
                          ) : null}
                          {groupLabels.map((label) => (
                            <span key={label} className="badge badge-neutral">
                              {label}
                            </span>
                          ))}
                        </div>
                        <div style={{ fontSize: 13, color: "var(--ink-3)", marginTop: 4 }}>
                          {scheduleTiming(schedule)}
                          {schedule.send_time}（{schedule.timezone} ·{" "}
                          {getPeriodScopeShortLabel(
                            schedule.report_type,
                            resolveSchedulePeriodScope(schedule),
                          )}
                          ） · 通道：
                          {channelLabels.join(" + ") || "未选"} · 上次执行：
                          {schedule.last_run_at ? relativeTime(schedule.last_run_at) : "尚未执行"}
                        </div>
                      </div>
                      {canWriteSchedules ? (
                        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                          {profiles.length > 0 && (
                            <button
                              type="button"
                              className="btn btn-soft btn-sm"
                              onClick={() =>
                                setScheduleDrawer({
                                  open: true,
                                  editing: schedule,
                                  boundProfileId: profiles[0]?.id ?? null,
                                })
                              }
                            >
                              <EditIcon />
                              <span>关联到方案</span>
                            </button>
                          )}
                          <button
                            type="button"
                            className="icon-btn danger"
                            title="删除计划"
                            aria-label={`删除计划 ${schedule.name}`}
                            onClick={() => void handleDeleteSchedule(schedule)}
                          >
                            <TrashIcon />
                          </button>
                          <button
                            type="button"
                            className={`switch-btn ${schedule.enabled ? "on" : ""}`}
                            aria-label={schedule.enabled ? "暂停定时计划" : "启用定时计划"}
                            onClick={() => void handleToggleSchedule(schedule)}
                          >
                            <i />
                          </button>
                        </div>
                      ) : (
                        <span
                          className={`badge ${schedule.enabled ? "badge-emerald" : "badge-neutral"}`}
                        >
                          {schedule.enabled ? "运行中" : "已暂停"}
                        </span>
                      )}
                    </div>
                  );
                })}
              </div>
            </section>
          )}

        </div>
      ) : (
        /* ================= TAB 3: PROMPT TEMPLATE LIBRARY ================= */
        promptConfig && (
          <ReportTemplateLibrary
            config={promptConfig}
            canWrite={canWriteReports}
            onConfigChange={(next) => {
              setPromptConfig(next);
              refreshShell();
            }}
            onUseTemplate={canWriteReports ? openSchemeFromTemplate : undefined}
          />
        )
      )}

      {/* Lightweight Generate Report Confirmation Modal */}
      {generateModal.open && (
        <GenerateReportModal
          promptConfig={promptConfig}
          groups={groups}
          onClose={() => setGenerateModal({ open: false })}
          onGenerated={handleGeneratedReport}
        />
      )}

      {/* Slide-over Drawer: Create / Edit / Copy Report Scheme (+ Embedded Primary Schedule) */}
      {schemeDrawer.open && promptConfig && (
        <ReportSchemeDrawer
          config={promptConfig}
          groups={groups}
          editingProfile={schemeDrawer.editing}
          copySource={schemeDrawer.copySource}
          starter={schemeDrawer.starter}
          primarySchedule={
            schemeDrawer.editing
              ? editingSchemeSchedules[0] ?? null
              : schemeDrawer.copySource
                ? copySourceSchedules[0] ?? null
                : null
          }
          extraScheduleCount={Math.max(0, editingSchemeSchedules.length - 1)}
          canWriteSchedules={canWriteSchedules}
          canSendReports={canSendReports}
          autoFocusSchedule={schemeDrawer.autoFocusSchedule}
          onClose={() =>
            setSchemeDrawer({
              open: false,
              editing: null,
              copySource: null,
              starter: null,
              autoFocusSchedule: false,
            })
          }
          onConfigReloaded={(nextSettings) => setPromptConfig(nextSettings)}
          onSaved={(result) => {
            setPromptConfig(result.settings);
            setSchemeDrawer({
              open: false,
              editing: null,
              copySource: null,
              starter: null,
              autoFocusSchedule: false,
            });
            selectTab("schemes");
            void load();
            refreshShell();
          }}
        />
      )}

      {/* Slide-over Drawer: Add Extra Schedule or Edit Standalone Schedule */}
      {scheduleDrawer.open && (
        <ScheduleEditorDrawer
          promptConfig={promptConfig}
          groups={groups}
          editingSchedule={scheduleDrawer.editing}
          boundProfileId={scheduleDrawer.boundProfileId}
          onClose={() =>
            setScheduleDrawer({ open: false, editing: null, boundProfileId: null })
          }
          onSaved={() => {
            setScheduleDrawer({ open: false, editing: null, boundProfileId: null });
            selectTab("schemes");
            void load();
            refreshShell();
          }}
        />
      )}

      {/* Report Reader & Delivery Drawers */}
      {selectedReport && (
        <ReportDetailDrawer
          report={selectedReport}
          onClose={() => setSelectedReport(null)}
          onUpdated={(next) => {
            setSelectedReport(next);
            setReports((current) => current.map((item) => (item.id === next.id ? next : item)));
          }}
          onDeleted={(reportId) => {
            setReports((current) => current.filter((item) => item.id !== reportId));
            setSelectedReport(null);
            refreshShell();
          }}
        />
      )}

      {sendTarget && (
        <SendReportModal
          report={sendTarget}
          onClose={() => setSendTarget(null)}
          onSent={() => {
            setSendTarget(null);
            void load();
          }}
        />
      )}
    </div>
  );
}
