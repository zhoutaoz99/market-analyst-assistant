"use client";

import { FormEvent, useState } from "react";
import { api } from "../../lib/api";
import type { Report } from "../../lib/types";
import { SendIcon } from "../ui/Icons";
import { Modal } from "../ui/Modal";
import { useToast } from "../ui/ToastProvider";

export function SendReportModal({
  report,
  onClose,
  onSent,
}: {
  report: Report;
  onClose: () => void;
  onSent?: () => void;
}) {
  const { toast } = useToast();
  const [channels, setChannels] = useState<string[]>(["wecom"]);
  const [emailRecipients, setEmailRecipients] = useState("");
  const [wecomRecipients, setWecomRecipients] = useState("");
  const [sending, setSending] = useState(false);

  function toggleChannel(channel: string) {
    setChannels((current) =>
      current.includes(channel) ? current.filter((item) => item !== channel) : [...current, channel],
    );
  }

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (!channels.length) {
      toast("请至少选择一个投递渠道", "warn");
      return;
    }
    const parsedEmails = emailRecipients
      .split(/[,，;；\n]/)
      .map((item) => item.trim())
      .filter(Boolean);
    const parsedWeCom = wecomRecipients
      .split(/[,，;；|\s]+/)
      .map((item) => item.trim())
      .filter(Boolean);
    if (channels.includes("email") && !parsedEmails.length) {
      toast("选择邮件渠道时请填写至少一个收件人邮箱", "warn");
      return;
    }

    const combinedRecipients = [
      ...(channels.includes("email") ? parsedEmails : []),
      ...(channels.includes("wecom") ? parsedWeCom : []),
    ];

    setSending(true);
    try {
      const results = await api<Array<{ channel: string; recipient: string | null; status: string; error?: string }>>(
        `/v1/reports/${report.id}/send`,
        {
          method: "POST",
          body: JSON.stringify({
            channels,
            recipients: combinedRecipients,
          }),
        },
      );
      const deliveredCount = Array.isArray(results)
        ? results.filter((item) => item.status === "delivered").length
        : 1;
      const failedItems = Array.isArray(results)
        ? results.filter((item) => item.status !== "delivered")
        : [];
      if (failedItems.length && !deliveredCount) {
        toast(`投递失败：${failedItems[0]?.error || "请检查投递通道配置"}`, "error");
      } else if (failedItems.length) {
        toast(`部分投递成功（${deliveredCount} 成功 / ${failedItems.length} 失败）`, "warn");
      } else {
        toast("报告投递成功");
      }
      onSent?.();
      onClose();
    } catch (err) {
      toast((err as Error).message, "error");
    } finally {
      setSending(false);
    }
  }

  return (
    <Modal
      title="投递报告"
      onClose={onClose}
      footer={(
        <>
          <button type="button" className="btn btn-secondary" onClick={onClose}>
            取消
          </button>
          <button
            type="submit"
            form="send-report-form"
            className="btn btn-primary"
            disabled={sending || !channels.length}
          >
            <SendIcon />
            <span>{sending ? "投递中…" : "立即发送"}</span>
          </button>
        </>
      )}
    >
      <form id="send-report-form" onSubmit={(event) => void handleSubmit(event)} style={{ display: "flex", flexDirection: "column", gap: 14 }}>
        <div
          style={{
            padding: "10px 12px",
            borderRadius: 8,
            background: "var(--surface-subtle)",
            border: "1px solid var(--border)",
            fontSize: 13.5,
            fontWeight: 600,
          }}
        >
          {report.title}
        </div>

        <div>
          <span className="field-label">投递渠道</span>
          <div style={{ display: "flex", gap: 16, flexWrap: "wrap" }}>
            <label className="checkbox-row">
              <input
                type="checkbox"
                checked={channels.includes("wecom")}
                onChange={() => toggleChannel("wecom")}
              />
              <span>企业微信（私聊）</span>
            </label>
            <label className="checkbox-row">
              <input
                type="checkbox"
                checked={channels.includes("email")}
                onChange={() => toggleChannel("email")}
              />
              <span>SMTP 邮件</span>
            </label>
            <label className="checkbox-row">
              <input
                type="checkbox"
                checked={channels.includes("webhook")}
                onChange={() => toggleChannel("webhook")}
              />
              <span>Webhook 推送</span>
            </label>
          </div>
        </div>

        {channels.includes("wecom") && (
          <div>
            <label className="field-label" htmlFor="send-report-wecom-recipients">
              企业微信接收人 UserID（可选，留空则使用默认接收人）
            </label>
            <input
              id="send-report-wecom-recipients"
              className="input"
              value={wecomRecipients}
              onChange={(event) => setWecomRecipients(event.target.value)}
              placeholder="留空默认发送至投递配置中绑定的个人；多个用逗号分隔"
            />
          </div>
        )}

        {channels.includes("email") && (
          <div>
            <label className="field-label" htmlFor="send-report-recipients">
              邮件收件人（多个用逗号或换行分隔）
            </label>
            <input
              id="send-report-recipients"
              className="input"
              value={emailRecipients}
              onChange={(event) => setEmailRecipients(event.target.value)}
              placeholder="analyst@example.com, partner@example.com"
            />
          </div>
        )}

        <small className="field-hint" style={{ marginTop: 0 }}>
          投递通道参数来自「系统配置」中的企业微信、SMTP 与 Webhook 设置，发送记录会同步归档至本报告详情中。
        </small>
      </form>
    </Modal>
  );
}
