"use client";

import { FormEvent, useCallback, useEffect, useMemo, useState } from "react";
import { api, formatDate, relativeTime } from "../lib/api";
import {
  downloadMarkdownFile,
  extractMarkdownExcerpt,
  REPORT_STATUS_META,
  REPORT_TYPE_LABELS,
  REPORT_TYPE_SHORT,
} from "../lib/markdown";
import type { Group, Report, ReportSchedule, ReportType } from "../lib/types";
import { useAppShell } from "./layout/AppContext";
import { ReportDetailDrawer } from "./shared/ReportDetailDrawer";
import { SendReportModal } from "./shared/SendReportModal";
import { useConfirm } from "./ui/ConfirmDialog";
import {
  DownloadIcon,
  EditIcon,
  PlusIcon,
  SparkleIcon,
  TrashIcon,
} from "./ui/Icons";
import { Modal } from "./ui/Modal";
import { useToast } from "./ui/ToastProvider";

const weekDays = ["周一", "周二", "周三", "周四", "周五", "周六", "周日"];

function scheduleTiming(schedule: ReportSchedule) {
  if (schedule.report_type === "weekly") return `每${weekDays[schedule.week_day - 1] ?? "周五"} `;
  if (schedule.report_type === "monthly") return `每月 ${schedule.month_day} 日（短月按月末） `;
  return "每天 ";
}

const defaultScheduleForm = {
  name: "每日市场情报",
  reportType: "daily" as ReportType,
  groupIds: [] as string[],
  timezone: "Asia/Shanghai",
  sendTime: "18:00",
  weekDay: 5,
  monthDay: 31,
  channels: ["email"] as string[],
  recipients: "",
  enabled: true,
};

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
  const [loading, setLoading] = useState(true);

  const [activeTab, setActiveTab] = useState<"archive" | "schedules">("archive");
  const [typeFilter, setTypeFilter] = useState<"all" | ReportType>("all");
  const [selectedReport, setSelectedReport] = useState<Report | null>(null);
  const [sendTarget, setSendTarget] = useState<Report | null>(null);

  // Generate report modal
  const [generateOpen, setGenerateOpen] = useState(false);
  const [genType, setGenType] = useState<ReportType>("daily");
  const [genGroupIds, setGenGroupIds] = useState<string[]>([]);
  const [generating, setGenerating] = useState(false);

  // Schedule modal (create & edit)
  const [scheduleModalOpen, setScheduleModalOpen] = useState(false);
  const [editingScheduleId, setEditingScheduleId] = useState<string | null>(null);
  const [scheduleForm, setScheduleForm] = useState(defaultScheduleForm);
  const [savingSchedule, setSavingSchedule] = useState(false);

  const load = useCallback(async () => {
    try {
      const [nextGroups, nextSchedules, reportResult] = await Promise.all([
        api<Group[]>("/v1/groups").catch(() => []),
        canReadSchedules ? api<ReportSchedule[]>("/v1/report-schedules") : Promise.resolve([]),
        api<{ items: Report[] }>("/v1/reports?limit=100"),
      ]);
      setGroups(nextGroups);
      setSchedules(nextSchedules);
      setReports(reportResult.items);
    } catch (error) {
      toast((error as Error).message, "error");
    } finally {
      setLoading(false);
    }
  }, [canReadSchedules, toast]);

  useEffect(() => {
    void load();
  }, [load]);

  const groupMap = useMemo(() => new Map(groups.map((g) => [g.id, g.name])), [groups]);

  const filteredReports = useMemo(
    () => reports.filter((r) => typeFilter === "all" || r.report_type === typeFilter),
    [reports, typeFilter],
  );

  async function handleGenerateReport(event: FormEvent) {
    event.preventDefault();
    setGenerating(true);
    try {
      const report = await api<Report>("/v1/reports/generate", {
        method: "POST",
        body: JSON.stringify({
          reportType: genType,
          groupIds: genGroupIds,
        }),
      });
      setGenerateOpen(false);
      setSelectedReport(report);
      if (report.status === "failed") {
        toast(report.error || "报告生成失败，请检查 LLM 配置", "error");
      } else {
        toast(`《${report.title}》已生成并归档`);
      }
      await load();
      refreshShell();
    } catch (error) {
      toast((error as Error).message, "error");
    } finally {
      setGenerating(false);
    }
  }

  function openNewSchedule() {
    setEditingScheduleId(null);
    setScheduleForm(defaultScheduleForm);
    setScheduleModalOpen(true);
  }

  function openEditSchedule(schedule: ReportSchedule) {
    setEditingScheduleId(schedule.id);
    setScheduleForm({
      name: schedule.name,
      reportType: schedule.report_type,
      groupIds: schedule.group_ids ?? [],
      timezone: schedule.timezone || "Asia/Shanghai",
      sendTime: schedule.send_time || "18:00",
      weekDay: schedule.week_day ?? 5,
      monthDay: schedule.month_day ?? 31,
      channels: schedule.channels?.length ? schedule.channels : ["email"],
      recipients: (schedule.recipients ?? []).join(", "),
      enabled: schedule.enabled,
    });
    setScheduleModalOpen(true);
  }

  async function handleSaveSchedule(event: FormEvent) {
    event.preventDefault();
    if (!scheduleForm.name.trim()) {
      toast("请填写定时计划名称", "warn");
      return;
    }
    if (!scheduleForm.channels.length) {
      toast("请至少选择一个投递渠道", "warn");
      return;
    }

    setSavingSchedule(true);
    const payload = {
      name: scheduleForm.name.trim(),
      reportType: scheduleForm.reportType,
      groupIds: scheduleForm.groupIds,
      timezone: scheduleForm.timezone,
      sendTime: scheduleForm.sendTime,
      weekDay: scheduleForm.weekDay,
      monthDay: scheduleForm.monthDay,
      channels: scheduleForm.channels,
      recipients: scheduleForm.recipients
        .split(/[,，;；\n]/)
        .map((item) => item.trim())
        .filter(Boolean),
      enabled: scheduleForm.enabled,
    };

    try {
      if (editingScheduleId) {
        await api(`/v1/report-schedules/${editingScheduleId}`, {
          method: "PATCH",
          body: JSON.stringify(payload),
        });
        toast("定时推送计划已更新");
      } else {
        await api("/v1/report-schedules", {
          method: "POST",
          body: JSON.stringify(payload),
        });
        toast("定时推送计划已创建并启用");
      }
      setScheduleModalOpen(false);
      setActiveTab("schedules");
      await load();
      refreshShell();
    } catch (error) {
      toast((error as Error).message, "error");
    } finally {
      setSavingSchedule(false);
    }
  }

  async function handleToggleSchedule(schedule: ReportSchedule) {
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
          channels: schedule.channels,
          recipients: schedule.recipients,
          enabled: !schedule.enabled,
        }),
      });
      toast(schedule.enabled ? `已暂停计划「${schedule.name}」` : `已启用计划「${schedule.name}」`);
      await load();
    } catch (error) {
      toast((error as Error).message, "error");
    }
  }

  async function handleDeleteSchedule(schedule: ReportSchedule) {
    const ok = await confirm({
      title: "删除定时推送计划",
      description: `确定删除计划「${schedule.name}」吗？历史已生成的报告仍会保留在报告归档中。`,
      danger: true,
    });
    if (!ok) return;

    try {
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

  function toggleArrayField<T extends string>(list: T[], value: T): T[] {
    return list.includes(value) ? list.filter((item) => item !== value) : [...list, value];
  }

  return (
    <div className="container">
      <div className="page-header">
        <div>
          <h2>报告中心</h2>
          <p>定时沉淀日报、周报与月报，支持在线精修、版本追溯以及邮件 / Webhook 一键投递补发。</p>
        </div>
        {(canWriteSchedules || canWriteReports) && (
          <div className="page-actions">
            {canWriteSchedules && (
              <button type="button" className="btn btn-secondary" onClick={openNewSchedule}>
                <PlusIcon />
                <span>新建定时计划</span>
              </button>
            )}
            {canWriteReports && (
              <button type="button" className="btn btn-primary" onClick={() => setGenerateOpen(true)}>
                <SparkleIcon />
                <span>立即生成报告</span>
              </button>
            )}
          </div>
        )}
      </div>

      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
        <div className="segmented">
          <button
            type="button"
            className={activeTab === "archive" ? "active" : ""}
            onClick={() => setActiveTab("archive")}
          >
            报告归档（{reports.length}）
          </button>
          {canReadSchedules && (
            <button
              type="button"
              className={activeTab === "schedules" ? "active" : ""}
              onClick={() => setActiveTab("schedules")}
            >
              定时推送计划（{schedules.length}）
            </button>
          )}
        </div>

        {activeTab === "archive" && (
          <div className="pill-row">
            {(
              [
                ["all", "全部"],
                ["daily", "日报"],
                ["weekly", "周报"],
                ["monthly", "月报"],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                className={`filter-pill ${typeFilter === key ? "active" : ""}`}
                onClick={() => setTypeFilter(key)}
              >
                {label}
              </button>
            ))}
          </div>
        )}
      </div>

      {loading ? (
        <div className="skeleton-grid">
          <div className="skeleton-box" />
          <div className="skeleton-box" />
          <div className="skeleton-box" />
        </div>
      ) : activeTab === "archive" ? (
        filteredReports.length > 0 ? (
          <section className="reports-grid-v2">
            {filteredReports.map((report) => {
              const statusMeta = REPORT_STATUS_META[report.status] ?? {
                label: report.status,
                tone: "neutral" as const,
              };
              const typeTone =
                report.report_type === "daily"
                  ? "badge-emerald"
                  : report.report_type === "weekly"
                    ? "badge-amber"
                    : "badge-purple";

              return (
                <article
                  key={report.id}
                  className="report-card-v2"
                  onClick={() => setSelectedReport(report)}
                >
                  <div className="report-card-top">
                    <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                      <span className={`badge ${typeTone}`}>{REPORT_TYPE_LABELS[report.report_type]}</span>
                      {report.model && (
                        <span className="badge badge-neutral" style={{ maxWidth: 130, overflow: "hidden", textOverflow: "ellipsis" }}>
                          {report.model}
                        </span>
                      )}
                    </div>
                    <span className={`badge badge-${statusMeta.tone}`}>
                      <i className="badge-dot" />
                      {statusMeta.label}
                    </span>
                  </div>

                  <h3>{report.title}</h3>

                  <p className="report-excerpt">
                    {report.error ? `异常说明：${report.error}` : extractMarkdownExcerpt(report.content_markdown)}
                  </p>

                  <div className="report-card-foot">
                    <span className="num">
                      {report.document_count} 篇 · {report.source_count} 源 · {formatDate(report.created_at)}
                    </span>
                    <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
                      {report.status !== "failed" && canSendReports && (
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
            <strong>{reports.length ? "该周期类型下暂无报告" : "还没有已生成的市场报告"}</strong>
            <p>配置大语言模型后，可立即手动生成首份日报 / 周报 / 月报，或配置定时自动推送计划。</p>
            {canWriteReports && (
              <div className="empty-actions">
                <button type="button" className="btn btn-primary" onClick={() => setGenerateOpen(true)}>
                  <SparkleIcon />
                  <span>立即生成报告</span>
                </button>
              </div>
            )}
          </div>
        )
      ) : (
        <section className="card">
          <div className="card-head">
            <div>
              <h3>自动化推送计划</h3>
              <p>按设定周期自动汇总目标分组入库文章并推送至邮箱或群机器人 Webhook</p>
            </div>
            {canWriteSchedules && (
              <button type="button" className="btn btn-primary btn-sm" onClick={openNewSchedule}>
                <PlusIcon />
                <span>新建计划</span>
              </button>
            )}
          </div>

          {schedules.length > 0 ? (
            <div>
              {schedules.map((schedule) => {
                const groupLabels = schedule.group_ids?.length
                  ? schedule.group_ids.map((id) => groupMap.get(id) ?? "已删除分组")
                  : ["全部分组"];
                const channelLabels = (schedule.channels ?? []).map((c) => (c === "email" ? "邮件" : "Webhook"));

                return (
                  <div className="schedule-item" key={schedule.id}>
                    <div className={`sched-badge ${schedule.report_type}`}>
                      {REPORT_TYPE_SHORT[schedule.report_type]}
                    </div>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                        <strong style={{ fontSize: 15 }}>{schedule.name}</strong>
                        {groupLabels.map((label) => (
                          <span key={label} className="badge badge-neutral">
                            {label}
                          </span>
                        ))}
                      </div>
                      <div style={{ fontSize: 13, color: "var(--ink-3)", marginTop: 4 }}>
                        {scheduleTiming(schedule)}
                        {schedule.send_time}（{schedule.timezone}） · 通道：{channelLabels.join(" + ") || "未选"} · 上次执行：
                        {schedule.last_run_at ? relativeTime(schedule.last_run_at) : "尚未执行"}
                      </div>
                    </div>
                    {canWriteSchedules ? (
                      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          onClick={() => openEditSchedule(schedule)}
                        >
                          <EditIcon />
                          <span>编辑</span>
                        </button>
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
                      <span className={`badge ${schedule.enabled ? "badge-emerald" : "badge-neutral"}`}>
                        {schedule.enabled ? "运行中" : "已暂停"}
                      </span>
                    )}
                  </div>
                );
              })}
            </div>
          ) : (
            <div style={{ padding: "48px 24px", textAlign: "center", color: "var(--ink-3)", fontSize: 13.5 }}>
              {canWriteSchedules
                ? "尚未建立自动推送计划，点击右上角「新建计划」开启定时研报。"
                : "当前工作空间尚未建立自动推送计划。"}
            </div>
          )}
        </section>
      )}

      {/* Generate Report Modal */}
      {generateOpen && (
        <Modal
          title="立即生成市场报告"
          onClose={() => setGenerateOpen(false)}
          footer={(
            <>
              <button type="button" className="btn btn-secondary" onClick={() => setGenerateOpen(false)}>
                取消
              </button>
              <button
                type="submit"
                form="generate-report-form"
                className="btn btn-primary"
                disabled={generating}
              >
                <SparkleIcon />
                <span>{generating ? "正在生成报告…" : "开始生成报告"}</span>
              </button>
            </>
          )}
        >
          <form
            id="generate-report-form"
            onSubmit={(event) => void handleGenerateReport(event)}
            style={{ display: "flex", flexDirection: "column", gap: 16 }}
          >
            <div>
              <span className="field-label">报告周期类型</span>
              <div className="pill-row">
                {(
                  [
                    ["daily", "日报（近 24h）"],
                    ["weekly", "周报（近 7 天）"],
                    ["monthly", "月报（近 30 天）"],
                  ] as const
                ).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    className={`filter-pill ${genType === key ? "active" : ""}`}
                    onClick={() => setGenType(key)}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <span className="field-label">
                <span>包含研究分组</span>
                <span style={{ fontWeight: 400, color: "var(--ink-3)" }}>不勾选则默认覆盖全部分组</span>
              </span>
              {groups.length > 0 ? (
                <div className="check-grid">
                  {groups.map((group) => (
                    <label key={group.id} className="check-card">
                      <input
                        type="checkbox"
                        checked={genGroupIds.includes(group.id)}
                        onChange={() => setGenGroupIds((curr) => toggleArrayField(curr, group.id))}
                      />
                      <span style={{ width: 8, height: 8, borderRadius: "50%", background: group.color }} />
                      <span>{group.name}</span>
                    </label>
                  ))}
                </div>
              ) : (
                <div style={{ fontSize: 13, color: "var(--ink-3)" }}>当前暂无分组，将汇总全部已入库文章。</div>
              )}
            </div>
          </form>
        </Modal>
      )}

      {/* Create / Edit Schedule Modal */}
      {scheduleModalOpen && (
        <Modal
          title={editingScheduleId ? "编辑定时推送计划" : "新建定时推送计划"}
          wide
          onClose={() => setScheduleModalOpen(false)}
          footer={(
            <>
              <button type="button" className="btn btn-secondary" onClick={() => setScheduleModalOpen(false)}>
                取消
              </button>
              <button
                type="submit"
                form="schedule-form"
                className="btn btn-primary"
                disabled={savingSchedule}
              >
                {savingSchedule ? "保存中…" : editingScheduleId ? "保存修改" : "保存并启用"}
              </button>
            </>
          )}
        >
          <form
            id="schedule-form"
            onSubmit={(event) => void handleSaveSchedule(event)}
            className="form-grid-2"
          >
            <div className="span-2">
              <label className="field-label" htmlFor="sched-name">计划名称</label>
              <input
                id="sched-name"
                className="input"
                required
                value={scheduleForm.name}
                onChange={(event) => setScheduleForm({ ...scheduleForm, name: event.target.value })}
              />
            </div>

            <div>
              <label className="field-label" htmlFor="sched-type">报告周期</label>
              <select
                id="sched-type"
                className="select"
                value={scheduleForm.reportType}
                onChange={(event) =>
                  setScheduleForm({ ...scheduleForm, reportType: event.target.value as ReportType })
                }
              >
                <option value="daily">日报</option>
                <option value="weekly">周报</option>
                <option value="monthly">月报</option>
              </select>
            </div>

            <div>
              <label className="field-label" htmlFor="sched-time">发送时间（{scheduleForm.timezone}）</label>
              <input
                id="sched-time"
                className="input"
                type="time"
                required
                value={scheduleForm.sendTime}
                onChange={(event) => setScheduleForm({ ...scheduleForm, sendTime: event.target.value })}
              />
            </div>

            {scheduleForm.reportType === "weekly" && (
              <div className="span-2">
                <label className="field-label" htmlFor="sched-weekday">每周发送日</label>
                <select
                  id="sched-weekday"
                  className="select"
                  value={scheduleForm.weekDay}
                  onChange={(event) => setScheduleForm({ ...scheduleForm, weekDay: Number(event.target.value) })}
                >
                  {weekDays.map((day, idx) => (
                    <option key={day} value={idx + 1}>
                      {day}
                    </option>
                  ))}
                </select>
              </div>
            )}

            {scheduleForm.reportType === "monthly" && (
              <div className="span-2">
                <label className="field-label" htmlFor="sched-monthday">每月发送日（短月自动按月末执行）</label>
                <input
                  id="sched-monthday"
                  className="input num"
                  type="number"
                  min={1}
                  max={31}
                  value={scheduleForm.monthDay}
                  onChange={(event) => setScheduleForm({ ...scheduleForm, monthDay: Number(event.target.value) })}
                />
              </div>
            )}

            <div className="span-2">
              <span className="field-label">覆盖研究分组（不勾选则包含全部）</span>
              <div className="check-grid">
                {groups.map((group) => (
                  <label key={group.id} className="check-card">
                    <input
                      type="checkbox"
                      checked={scheduleForm.groupIds.includes(group.id)}
                      onChange={() =>
                        setScheduleForm({
                          ...scheduleForm,
                          groupIds: toggleArrayField(scheduleForm.groupIds, group.id),
                        })
                      }
                    />
                    <span style={{ width: 8, height: 8, borderRadius: "50%", background: group.color }} />
                    <span>{group.name}</span>
                  </label>
                ))}
              </div>
            </div>

            <div className="span-2">
              <span className="field-label">投递渠道</span>
              <div style={{ display: "flex", gap: 18 }}>
                <label className="checkbox-row">
                  <input
                    type="checkbox"
                    checked={scheduleForm.channels.includes("email")}
                    onChange={() =>
                      setScheduleForm({
                        ...scheduleForm,
                        channels: toggleArrayField(scheduleForm.channels, "email"),
                      })
                    }
                  />
                  <span>SMTP 邮件</span>
                </label>
                <label className="checkbox-row">
                  <input
                    type="checkbox"
                    checked={scheduleForm.channels.includes("webhook")}
                    onChange={() =>
                      setScheduleForm({
                        ...scheduleForm,
                        channels: toggleArrayField(scheduleForm.channels, "webhook"),
                      })
                    }
                  />
                  <span>Webhook 推送</span>
                </label>
              </div>
            </div>

            <div className="span-2">
              <label className="field-label" htmlFor="sched-recipients">邮件收件人（多个用逗号分隔）</label>
              <input
                id="sched-recipients"
                className="input"
                value={scheduleForm.recipients}
                onChange={(event) => setScheduleForm({ ...scheduleForm, recipients: event.target.value })}
                placeholder="analyst@example.com, partner@example.com"
              />
            </div>
          </form>
        </Modal>
      )}

      {selectedReport && (
        <ReportDetailDrawer
          report={selectedReport}
          onClose={() => setSelectedReport(null)}
          onUpdated={() => {
            void load();
            refreshShell();
          }}
          onDeleted={(id) => {
            setReports((curr) => curr.filter((r) => r.id !== id));
            refreshShell();
          }}
        />
      )}

      {sendTarget && (
        <SendReportModal
          report={sendTarget}
          onClose={() => setSendTarget(null)}
          onSent={() => void load()}
        />
      )}
    </div>
  );
}
