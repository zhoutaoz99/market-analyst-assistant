"use client";

import { useState, type FormEvent } from "react";
import { api } from "../../lib/api";
import { REPORT_TYPE_LABELS, REPORT_TYPES } from "../../lib/markdown";
import {
  DEFAULT_REPORT_SEND_TIME,
  describeScheduleWindowHint,
  getScheduleScopeOptions,
  inferDefaultPeriodScope,
  resolveSchedulePeriodScope,
} from "../../lib/report-period";
import type {
  Group,
  ReportPeriodScope,
  ReportPromptConfig,
  ReportSchedule,
  ReportType,
} from "../../lib/types";
import { Drawer } from "../ui/Drawer";
import { CloseIcon } from "../ui/Icons";
import { useToast } from "../ui/ToastProvider";

const WEEK_DAYS = ["周一", "周二", "周三", "周四", "周五", "周六", "周日"];
const QUARTER_MONTH_LABELS = [
  "季度第 1 个月（1/4/7/10 月）",
  "季度第 2 个月（2/5/8/11 月）",
  "季度末月（3/6/9/12 月）",
];

function toggleItem(list: string[], value: string): string[] {
  return list.includes(value) ? list.filter((item) => item !== value) : [...list, value];
}

export function ScheduleEditorDrawer({
  promptConfig,
  groups,
  editingSchedule,
  boundProfileId,
  onClose,
  onSaved,
}: {
  promptConfig: ReportPromptConfig | null;
  groups: Group[];
  editingSchedule: ReportSchedule | null;
  boundProfileId?: string | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { toast } = useToast();
  const profiles = promptConfig?.profiles ?? [];
  const profileIds = new Set(profiles.map((item) => item.id));
  const candidateId = editingSchedule?.prompt_id ?? boundProfileId ?? "";
  const initialProfileId = profileIds.has(candidateId) ? candidateId : profiles[0]?.id ?? "";
  const initialProfile = profiles.find((item) => item.id === initialProfileId) ?? null;

  const initialReportType: ReportType =
    editingSchedule?.report_type ?? initialProfile?.reportType ?? "daily";
  const initialSendTime = editingSchedule?.send_time || DEFAULT_REPORT_SEND_TIME;
  const initialWeekDay = editingSchedule?.week_day ?? 5;
  const initialMonthDay = editingSchedule?.month_day ?? 31;
  const initialQuarterMonth = editingSchedule?.quarter_month ?? 3;
  const initialYearMonth = editingSchedule?.year_month ?? 12;

  const [promptId, setPromptId] = useState(initialProfileId);
  const [reportType, setReportType] = useState<ReportType>(initialReportType);
  const [groupIds, setGroupIds] = useState<string[]>(
    editingSchedule?.group_ids ?? initialProfile?.groupIds ?? [],
  );
  const [timezone] = useState(editingSchedule?.timezone || "Asia/Shanghai");
  const [sendTime, setSendTime] = useState(initialSendTime);
  const [weekDay, setWeekDay] = useState(initialWeekDay);
  const [monthDay, setMonthDay] = useState(initialMonthDay);
  const [quarterMonth, setQuarterMonth] = useState(initialQuarterMonth);
  const [yearMonth, setYearMonth] = useState(initialYearMonth);
  const [periodScope, setPeriodScope] = useState<ReportPeriodScope>(() =>
    editingSchedule
      ? resolveSchedulePeriodScope(editingSchedule)
      : inferDefaultPeriodScope({
          reportType: initialReportType,
          sendTime: initialSendTime,
          weekDay: initialWeekDay,
          monthDay: initialMonthDay,
          quarterMonth: initialQuarterMonth,
          yearMonth: initialYearMonth,
        }),
  );
  const [periodScopeTouched, setPeriodScopeTouched] = useState(false);
  const [channels, setChannels] = useState<string[]>(
    editingSchedule?.channels?.length ? editingSchedule.channels : ["wecom"],
  );
  const [recipients, setRecipients] = useState(
    (editingSchedule?.recipients ?? []).filter((item) => item.includes("@")).join(", "),
  );
  const [wecomRecipients, setWecomRecipients] = useState(
    (editingSchedule?.recipients ?? []).filter((item) => !item.includes("@")).join(", "),
  );
  const [enabled, setEnabled] = useState(editingSchedule?.enabled ?? true);
  const [saving, setSaving] = useState(false);

  const selectedProfile = profiles.find((item) => item.id === promptId) ?? null;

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
    setReportType(nextType);
    syncInferredPeriodScope({ reportType: nextType });
  }

  function handleSelectProfile(nextId: string) {
    setPromptId(nextId);
    const nextProfile = profiles.find((item) => item.id === nextId);
    if (nextProfile) {
      handleChangeReportType(nextProfile.reportType);
      if (!editingSchedule) {
        setGroupIds(nextProfile.groupIds ?? []);
      }
    }
  }

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (!promptId || !selectedProfile) {
      toast("请先选择要关联的报告方案", "warn");
      return;
    }
    if (!channels.length) {
      toast("请至少选择一个投递渠道", "warn");
      return;
    }
    setSaving(true);
    try {
      const payload = {
        name: selectedProfile.name,
        reportType,
        groupIds,
        timezone,
        sendTime,
        weekDay,
        monthDay,
        quarterMonth,
        yearMonth,
        periodScope,
        channels,
        recipients: [
          ...recipients
            .split(/[,，;；\n]/)
            .map((item) => item.trim())
            .filter(Boolean),
          ...wecomRecipients
            .split(/[,，;；|\s]+/)
            .map((item) => item.trim())
            .filter(Boolean),
        ],
        promptId: promptId || null,
        systemPrompt: "",
        enabled,
      };
      if (editingSchedule) {
        await api(`/v1/report-schedules/${editingSchedule.id}`, {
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
      onSaved();
    } catch (error) {
      toast((error as Error).message, "error");
    } finally {
      setSaving(false);
    }
  }

  const title = editingSchedule ? "编辑定时推送计划" : "添加定时推送计划";

  return (
    <Drawer ariaLabel={title} size="narrow" onClose={onClose}>
      <header className="reader-head">
        <div>
          <h3 style={{ margin: 0, fontSize: 16 }}>{title}</h3>
          <span style={{ fontSize: 12.5, color: "var(--ink-3)" }}>
            关联报告方案与推送周期，支持同一方案配置多条推送时间
          </span>
        </div>
        <button type="button" className="icon-btn" aria-label="关闭抽屉" onClick={onClose}>
          <CloseIcon />
        </button>
      </header>

      <form className="drawer-form-shell" onSubmit={(event) => void handleSubmit(event)}>
        <div className="drawer-form-body">
          <div className="form-grid-2">
            <div className="span-2">
              <label className="field-label" htmlFor="sched-drawer-profile">关联报告方案</label>
              {profiles.length > 0 ? (
                <>
                  <select
                    id="sched-drawer-profile"
                    className="select"
                    required
                    value={promptId}
                    onChange={(event) => handleSelectProfile(event.target.value)}
                  >
                    {profiles.map((profile) => (
                      <option key={profile.id} value={profile.id}>
                        {profile.name}（{REPORT_TYPE_LABELS[profile.reportType]}）
                      </option>
                    ))}
                  </select>
                  {selectedProfile && (
                    <span className="field-hint">
                      将自动同步报告方案「{selectedProfile.name}」的最新提示词配置。
                    </span>
                  )}
                </>
              ) : (
                <div className="inline-alert">
                  <span>当前工作空间暂无报告方案，请先创建一套报告方案后再配置定时推送。</span>
                </div>
              )}
            </div>

            <div>
              <label className="field-label" htmlFor="sched-drawer-type">报告周期</label>
              <select
                id="sched-drawer-type"
                className="select"
                value={reportType}
                onChange={(event) => {
                  const nextType = event.target.value as ReportType;
                  handleChangeReportType(nextType);
                }}
              >
                {REPORT_TYPES.map((type) => (
                  <option key={type} value={type}>
                    {REPORT_TYPE_LABELS[type]}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="field-label" htmlFor="sched-drawer-time">发送时间（{timezone}）</label>
              <input
                id="sched-drawer-time"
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
              <div className="span-2">
                <label className="field-label" htmlFor="sched-drawer-weekday">每周发送日</label>
                <select
                  id="sched-drawer-weekday"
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
              <div className="span-2">
                <label className="field-label" htmlFor="sched-drawer-mday">每月发送日（短月按月末）</label>
                <input
                  id="sched-drawer-mday"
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
                <div className="span-2">
                  <label className="field-label" htmlFor="sched-drawer-qmonth">每季发送月份</label>
                  <select
                    id="sched-drawer-qmonth"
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
                  <label className="field-label" htmlFor="sched-drawer-qday">当月发送日（短月按月末）</label>
                  <input
                    id="sched-drawer-qday"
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
                  <label className="field-label" htmlFor="sched-drawer-ymonth">每年发送月份</label>
                  <select
                    id="sched-drawer-ymonth"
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
                <div>
                  <label className="field-label" htmlFor="sched-drawer-yday">当月发送日</label>
                  <input
                    id="sched-drawer-yday"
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

            <div className="span-2">
              <label className="field-label" htmlFor="sched-drawer-scope">统计范围</label>
              <select
                id="sched-drawer-scope"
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
                {describeScheduleWindowHint(reportType, periodScope, sendTime)}
              </span>
            </div>

            <div className="span-2">
              <span className="field-label">覆盖研究分组（不勾选则包含全部）</span>
              {groups.length > 0 ? (
                <div className="check-grid">
                  {groups.map((group) => (
                    <label key={group.id} className="check-card">
                      <input
                        type="checkbox"
                        checked={groupIds.includes(group.id)}
                        onChange={() => setGroupIds((curr) => toggleItem(curr, group.id))}
                      />
                      <span style={{ width: 8, height: 8, borderRadius: "50%", background: group.color }} />
                      <span>{group.name}</span>
                    </label>
                  ))}
                </div>
              ) : (
                <div style={{ fontSize: 13, color: "var(--ink-3)" }}>将汇总全部已入库文章。</div>
              )}
            </div>

            <div className="span-2">
              <span className="field-label">投递渠道</span>
              <div style={{ display: "flex", gap: 18, flexWrap: "wrap" }}>
                <label className="checkbox-row">
                  <input
                    type="checkbox"
                    checked={channels.includes("wecom")}
                    onChange={() => setChannels((curr) => toggleItem(curr, "wecom"))}
                  />
                  <span>企业微信（私聊）</span>
                </label>
                <label className="checkbox-row">
                  <input
                    type="checkbox"
                    checked={channels.includes("email")}
                    onChange={() => setChannels((curr) => toggleItem(curr, "email"))}
                  />
                  <span>SMTP 邮件</span>
                </label>
                <label className="checkbox-row">
                  <input
                    type="checkbox"
                    checked={channels.includes("webhook")}
                    onChange={() => setChannels((curr) => toggleItem(curr, "webhook"))}
                  />
                  <span>Webhook 推送</span>
                </label>
              </div>
            </div>

            {channels.includes("wecom") && (
              <div className="span-2">
                <label className="field-label" htmlFor="sched-drawer-wecom-rec">
                  企业微信接收人 UserID（可选，留空则使用默认接收人）
                </label>
                <input
                  id="sched-drawer-wecom-rec"
                  className="input"
                  value={wecomRecipients}
                  onChange={(event) => setWecomRecipients(event.target.value)}
                  placeholder="留空默认发送至投递配置中绑定的个人；多个用逗号分隔"
                />
              </div>
            )}

            {channels.includes("email") && (
              <div className="span-2">
                <label className="field-label" htmlFor="sched-drawer-rec">邮件收件人（逗号分隔）</label>
                <input
                  id="sched-drawer-rec"
                  className="input"
                  value={recipients}
                  onChange={(event) => setRecipients(event.target.value)}
                  placeholder="analyst@example.com, partner@example.com"
                />
              </div>
            )}

            <div className="span-2">
              <label className="checkbox-row">
                <input
                  type="checkbox"
                  checked={enabled}
                  onChange={(event) => setEnabled(event.target.checked)}
                />
                <span>保存后立即启用此定时计划</span>
              </label>
            </div>
          </div>
        </div>

        <footer className="drawer-form-foot">
          <button type="button" className="btn btn-secondary" onClick={onClose}>
            取消
          </button>
          <button type="submit" className="btn btn-primary" disabled={saving || !selectedProfile}>
            {saving ? "保存中…" : editingSchedule ? "保存修改" : "保存并启用"}
          </button>
        </footer>
      </form>
    </Drawer>
  );
}
