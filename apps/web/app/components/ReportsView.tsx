"use client";

import { FormEvent, useCallback, useEffect, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { api, formatDate, relativeTime } from "../lib/api";
import { Group, Report, ReportSchedule, ReportType } from "../lib/types";

const weekDays = ["周一", "周二", "周三", "周四", "周五", "周六", "周日"];
const reportBadges: Record<ReportType, string> = { daily: "日", weekly: "周", monthly: "月" };
const reportKickers: Record<ReportType, string> = {
  daily: "DAILY BRIEF",
  weekly: "WEEKLY REVIEW",
  monthly: "MONTHLY REVIEW",
};

interface DeleteReportResult {
  deleted: true;
  id: string;
  title: string;
}

function scheduleTiming(schedule: ReportSchedule) {
  if (schedule.report_type === "weekly") return `${weekDays[schedule.week_day - 1]} `;
  if (schedule.report_type === "monthly") return `每月 ${schedule.month_day} 日（短月按月末） `;
  return "每天 ";
}

export function ReportsView() {
  const [groups, setGroups] = useState<Group[]>([]);
  const [schedules, setSchedules] = useState<ReportSchedule[]>([]);
  const [reports, setReports] = useState<Report[]>([]);
  const [selected, setSelected] = useState<Report | null>(null);
  const [showForm, setShowForm] = useState(false);
  const [busy, setBusy] = useState("");
  const [deletingId, setDeletingId] = useState("");
  const [message, setMessage] = useState<{ type: "ok" | "error"; text: string } | null>(null);
  const [form, setForm] = useState({
    name: "每日市场情报", reportType: "daily" as ReportType, groupIds: [] as string[],
    timezone: "Asia/Shanghai", sendTime: "18:00", weekDay: 5, monthDay: 31,
    channels: ["email"] as string[], recipients: "",
  });

  const load = useCallback(async () => {
    try {
      const [nextGroups, nextSchedules, reportResult] = await Promise.all([
        api<Group[]>("/v1/groups"), api<ReportSchedule[]>("/v1/report-schedules"),
        api<{ items: Report[] }>("/v1/reports"),
      ]);
      setGroups(nextGroups); setSchedules(nextSchedules); setReports(reportResult.items);
    } catch (error) { setMessage({ type: "error", text: (error as Error).message }); }
  }, []);
  useEffect(() => { void load(); }, [load]);

  useEffect(() => {
    if (!selected) return;
    const previousOverflow = document.body.style.overflow;
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setSelected(null);
    };
    document.body.style.overflow = "hidden";
    window.addEventListener("keydown", closeOnEscape);
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener("keydown", closeOnEscape);
    };
  }, [selected]);

  async function generate(reportType: ReportType) {
    setBusy(reportType); setMessage(null);
    try {
      const report = await api<Report>("/v1/reports/generate", {
        method: "POST", body: JSON.stringify({ reportType, groupIds: [] }),
      });
      setSelected(report);
      setMessage(report.status === "failed"
        ? { type: "error", text: report.error || "生成失败，请检查 LLM 设置。" }
        : { type: "ok", text: "报告已生成并保存。" });
      await load();
    } catch (error) { setMessage({ type: "error", text: (error as Error).message }); }
    finally { setBusy(""); }
  }

  async function createSchedule(event: FormEvent) {
    event.preventDefault();
    setBusy("schedule");
    try {
      await api("/v1/report-schedules", { method: "POST", body: JSON.stringify({
        ...form, recipients: form.recipients.split(/[,，;；\n]/).map((item) => item.trim()).filter(Boolean),
      }) });
      setShowForm(false); setMessage({ type: "ok", text: "定时报告计划已启用。" }); await load();
    } catch (error) { setMessage({ type: "error", text: (error as Error).message }); }
    finally { setBusy(""); }
  }

  async function toggleSchedule(schedule: ReportSchedule) {
    try {
      await api(`/v1/report-schedules/${schedule.id}`, { method: "PATCH", body: JSON.stringify({
        name: schedule.name, reportType: schedule.report_type, groupIds: schedule.group_ids,
        timezone: schedule.timezone, sendTime: schedule.send_time, weekDay: schedule.week_day,
        monthDay: schedule.month_day, channels: schedule.channels, recipients: schedule.recipients,
        enabled: !schedule.enabled,
      }) });
      await load();
    } catch (error) { setMessage({ type: "error", text: (error as Error).message }); }
  }

  async function openReport(id: string) {
    try { setSelected(await api<Report>(`/v1/reports/${id}`)); }
    catch (error) { setMessage({ type: "error", text: (error as Error).message }); }
  }

  async function deleteReport(report: Report) {
    if (!window.confirm(`确定永久删除报告「${report.title}」吗？报告正文、编辑版本及投递记录会一并删除，此操作无法撤销。`)) return;

    setDeletingId(report.id); setMessage(null);
    try {
      const result = await api<DeleteReportResult>(`/v1/reports/${report.id}`, { method: "DELETE" });
      setReports((current) => current.filter((item) => item.id !== report.id));
      setSelected((current) => current?.id === report.id ? null : current);
      setMessage({ type: "ok", text: `已删除报告「${result.title}」。` });
      await load();
    } catch (error) {
      setMessage({ type: "error", text: (error as Error).message });
    } finally {
      setDeletingId("");
    }
  }

  function toggleValue(field: "groupIds" | "channels", value: string) {
    setForm((current) => ({ ...current, [field]: current[field].includes(value)
      ? current[field].filter((item) => item !== value) : [...current[field], value] }));
  }

  function downloadReport(report: Report) {
    const blob = new Blob([report.content_markdown], { type: "text/markdown;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `${report.title.replace(/[\\/:*?"<>|]/g, "-")}.md`;
    anchor.click();
    URL.revokeObjectURL(url);
  }

  return (
    <div className="page-stack">
      <section className="section-intro report-intro">
        <div><p className="eyebrow">ANALYST AGENT</p><h2>定时沉淀，而不是被信息推着走</h2><p>Agent 基于入库文章形成结构化日报、周报与月报，并通过邮件或 Webhook 投递。</p></div>
        <div className="intro-actions"><button className="secondary" onClick={() => void generate("daily")} disabled={Boolean(busy)}>{busy === "daily" ? "生成中…" : "生成日报"}</button><button className="secondary" onClick={() => void generate("weekly")} disabled={Boolean(busy)}>{busy === "weekly" ? "生成中…" : "生成周报"}</button><button className="primary" onClick={() => void generate("monthly")} disabled={Boolean(busy)}>{busy === "monthly" ? "生成中…" : "生成月报"}</button></div>
      </section>

      {message && <div className={`notice ${message.type}`}>{message.text}<button onClick={() => setMessage(null)}>×</button></div>}

      <section className="panel schedules-panel">
        <div className="panel-heading"><div><p className="eyebrow">AUTOMATIONS</p><h3>定时报告计划</h3></div><button className="text-button" onClick={() => setShowForm((value) => !value)}>＋ 新建计划</button></div>
        {showForm && (
          <form className="schedule-form" onSubmit={createSchedule}>
            <label><span>计划名称</span><input value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} /></label>
            <label><span>报告类型</span><select value={form.reportType} onChange={(event) => setForm({ ...form, reportType: event.target.value as ReportType })}><option value="daily">日报</option><option value="weekly">周报</option><option value="monthly">月报</option></select></label>
            <label><span>发送时间</span><input type="time" value={form.sendTime} onChange={(event) => setForm({ ...form, sendTime: event.target.value })} /></label>
            {form.reportType === "weekly" && <label><span>每周发送日</span><select value={form.weekDay} onChange={(event) => setForm({ ...form, weekDay: Number(event.target.value) })}>{weekDays.map((day, index) => <option value={index + 1} key={day}>{day}</option>)}</select></label>}
            {form.reportType === "monthly" && <label><span>每月发送日（短月按月末）</span><input type="number" min="1" max="31" value={form.monthDay} onChange={(event) => setForm({ ...form, monthDay: Number(event.target.value) })} /></label>}
            <fieldset className="wide"><legend>报告分组（不选则包含全部）</legend><div className="checks">{groups.map((group) => <label key={group.id}><input type="checkbox" checked={form.groupIds.includes(group.id)} onChange={() => toggleValue("groupIds", group.id)} />{group.name}</label>)}</div></fieldset>
            <fieldset><legend>投递渠道</legend><div className="checks"><label><input type="checkbox" checked={form.channels.includes("email")} onChange={() => toggleValue("channels", "email")} />邮件</label><label><input type="checkbox" checked={form.channels.includes("webhook")} onChange={() => toggleValue("channels", "webhook")} />Webhook</label></div></fieldset>
            <label className="wide"><span>邮件收件人（多个用逗号分隔）</span><input value={form.recipients} onChange={(event) => setForm({ ...form, recipients: event.target.value })} placeholder="analyst@example.com" /></label>
            <div className="form-actions wide"><button type="button" className="ghost" onClick={() => setShowForm(false)}>取消</button><button className="primary" disabled={busy === "schedule"}>保存并启用</button></div>
          </form>
        )}
        <div className="schedule-list">
          {schedules.map((schedule) => (
            <article key={schedule.id}>
              <span className={`schedule-type ${schedule.report_type}`}>{reportBadges[schedule.report_type]}</span>
              <div><b>{schedule.name}</b><small>{scheduleTiming(schedule)}{schedule.send_time} · {schedule.timezone} · {schedule.channels.join(" + ")}</small></div>
              <span className="last-run">{relativeTime(schedule.last_run_at)}</span>
              <button className={`switch ${schedule.enabled ? "on" : ""}`} onClick={() => void toggleSchedule(schedule)}><i /></button>
            </article>
          ))}
          {!schedules.length && <div className="mini-empty">尚未建立自动报告计划。</div>}
        </div>
      </section>

      <section>
        <div className="panel-heading standalone"><div><p className="eyebrow">REPORT ARCHIVE</p><h3>报告归档</h3></div><span>{reports.length} 份最近报告</span></div>
        <div className="reports-grid">
          {reports.map((report) => (
            <article className="report-card" key={report.id} onClick={() => void openReport(report.id)}>
              <div className="report-paper">
                <span>{reportKickers[report.report_type]}</span><i /><i /><i />
                <button
                  className="report-card-delete"
                  type="button"
                  disabled={deletingId === report.id}
                  aria-label={`删除报告 ${report.title}`}
                  onClick={(event) => { event.stopPropagation(); void deleteReport(report); }}
                >{deletingId === report.id ? "删除中…" : "删除"}</button>
              </div>
              <div className="report-info"><p>{formatDate(report.created_at)}</p><h3>{report.title}</h3><div><span>{report.document_count} 篇文章</span><span>{report.source_count} 个来源</span><b className={report.status}>{report.status}</b></div></div>
            </article>
          ))}
          {!reports.length && <div className="empty-state"><b>还没有报告</b><p>配置 LLM 后，可立即生成第一份日报。</p></div>}
        </div>
      </section>

      {selected && (
        <div className="drawer-layer">
          <button className="drawer-backdrop" aria-label="关闭" onClick={() => setSelected(null)} />
          <aside className="report-drawer">
            <button className="drawer-close" onClick={() => setSelected(null)}>×</button>
            <p className="eyebrow">{reportKickers[selected.report_type]}</p>
            <h2>{selected.title}</h2>
            <div className="drawer-meta"><span>{selected.document_count} 篇文章</span><span>{selected.source_count} 个来源</span><span>{selected.model ?? "—"}</span></div>
            <div className="report-drawer-actions">
              <button className="secondary danger-action" type="button" disabled={deletingId === selected.id} onClick={() => void deleteReport(selected)}>{deletingId === selected.id ? "删除中…" : "删除报告"}</button>
              <button className="secondary" type="button" onClick={() => downloadReport(selected)}>↓ 下载 Markdown</button>
            </div>
            {selected.error && <div className="notice error">{selected.error}</div>}
            <div className="article-markdown report-content">
              <ReactMarkdown
                remarkPlugins={[remarkGfm]}
                components={{
                  a: (props) => <a {...props} target="_blank" rel="noreferrer" />,
                  img: () => null,
                }}
              >{selected.content_markdown}</ReactMarkdown>
            </div>
          </aside>
        </div>
      )}
    </div>
  );
}
