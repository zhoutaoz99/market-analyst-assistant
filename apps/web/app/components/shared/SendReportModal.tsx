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
  const [channels, setChannels] = useState<string[]>(["email"]);
  const [recipients, setRecipients] = useState("");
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
    const parsedRecipients = recipients
      .split(/[,，;；\n]/)
      .map((item) => item.trim())
      .filter(Boolean);
    if (channels.includes("email") && !parsedRecipients.length) {
      toast("选择邮件渠道时请填写至少一个收件人邮箱", "warn");
      return;
    }

    setSending(true);
    try {
      await api(`/v1/reports/${report.id}/send`, {
        method: "POST",
        body: JSON.stringify({
          channels,
          recipients: parsedRecipients,
        }),
      });
      toast("报告投递请求已执行完成");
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
          <div style={{ display: "flex", gap: 16 }}>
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

        {channels.includes("email") && (
          <div>
            <label className="field-label" htmlFor="send-report-recipients">
              邮件收件人（多个用逗号或换行分隔）
            </label>
            <input
              id="send-report-recipients"
              className="input"
              value={recipients}
              onChange={(event) => setRecipients(event.target.value)}
              placeholder="analyst@example.com, partner@example.com"
            />
          </div>
        )}

        <small className="field-hint" style={{ marginTop: 0 }}>
          投递通道参数来自「系统配置」中的 SMTP 与 Webhook 设置，发送记录会同步归档至本报告详情中。
        </small>
      </form>
    </Modal>
  );
}
