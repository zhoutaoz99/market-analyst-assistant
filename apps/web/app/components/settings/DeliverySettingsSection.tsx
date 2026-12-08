"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { QRCodeSVG } from "qrcode.react";
import { api } from "../../lib/api";
import type { DeliveryConfig } from "../../lib/types";
import { useAppShell } from "../layout/AppContext";
import { useConfirm } from "../ui/ConfirmDialog";
import { AgentIcon, EyeIcon, EyeOffIcon, LinkIcon, SendIcon } from "../ui/Icons";
import { useToast } from "../ui/ToastProvider";

type WeComConfigMode = "qr" | "manual";

type WeComQrPhase =
  | { phase: "idle" }
  | { phase: "loading" }
  | { phase: "ready"; authUrl: string; scode: string; scanHint?: string }
  | { phase: "error"; reason: string };

interface WeComActivationStatus {
  state: "idle" | "listening" | "captured" | "timeout" | "error";
  botId?: string;
  userId?: string;
  startedAt?: string;
  expiresAt?: string;
  message?: string;
}

const QR_POLL_INTERVAL_MS = 2000;
const QR_MAX_POLL_MS = 5 * 60 * 1000;
const ACTIVATION_POLL_INTERVAL_MS = 2000;

export function DeliverySettingsSection({
  value,
  onChange,
  onSyncSaved,
  onSubmit,
  onReset,
  dirty,
  busy,
  showSmtpPassword,
  showWebhookToken,
  showWeComSecret,
  onToggleSmtpPassword,
  onToggleWebhookToken,
  onToggleWeComSecret,
}: {
  value: DeliveryConfig;
  onChange: (next: DeliveryConfig) => void;
  onSyncSaved: (next: DeliveryConfig) => void;
  onSubmit: (event: FormEvent) => void;
  onReset: () => void;
  dirty: boolean;
  busy: string;
  showSmtpPassword: boolean;
  showWebhookToken: boolean;
  showWeComSecret: boolean;
  onToggleSmtpPassword: () => void;
  onToggleWebhookToken: () => void;
  onToggleWeComSecret: () => void;
}) {
  const { user } = useAppShell();
  const { toast } = useToast();
  const { confirm } = useConfirm();

  const smtpConfigured = Boolean(value.smtpHost.trim());
  const webhookConfigured = Boolean(value.webhookUrl.trim());
  const wecomBound = Boolean(
    value.wecomBotId.trim() && (value.hasWecomBotSecret || value.wecomBotSecret.trim()),
  );
  const wecomRecipientReady = Boolean(value.wecomDefaultChatId.trim());
  const wecomReady = wecomBound && wecomRecipientReady;

  const [wecomMode, setWecomMode] = useState<WeComConfigMode>("qr");
  const [showQrPanel, setShowQrPanel] = useState(false);
  const [qrState, setQrState] = useState<WeComQrPhase>({ phase: "idle" });
  const [activation, setActivation] = useState<WeComActivationStatus>({ state: "idle" });
  const [wecomBusy, setWecomBusy] = useState<"" | "restart_listen" | "test" | "unbind">("");
  const [wecomFeedback, setWecomFeedback] = useState<{ ok: boolean; message: string } | null>(null);

  const pollTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const pollGenRef = useRef(0);
  const activationTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const activationGenRef = useRef(0);
  const autoCheckedBotRef = useRef<string>("");

  const stopPolling = useCallback(() => {
    pollGenRef.current += 1;
    if (pollTimerRef.current) {
      clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  }, []);

  const stopActivationPolling = useCallback(() => {
    activationGenRef.current += 1;
    if (activationTimerRef.current) {
      clearInterval(activationTimerRef.current);
      activationTimerRef.current = null;
    }
  }, []);

  useEffect(
    () => () => {
      stopPolling();
      stopActivationPolling();
    },
    [stopActivationPolling, stopPolling],
  );

  const beginActivationPolling = useCallback(() => {
    stopActivationPolling();
    const gen = activationGenRef.current;

    activationTimerRef.current = setInterval(() => {
      void (async () => {
        try {
          const res = await api<{
            activation: WeComActivationStatus;
            delivery: DeliveryConfig;
          }>("/v1/tenants/current/settings/delivery/wecom/activation");
          if (activationGenRef.current !== gen) return;
          setActivation(res.activation);

          if (
            res.activation.state === "captured" ||
            (res.delivery?.wecomDefaultChatId && res.activation.state !== "listening")
          ) {
            stopActivationPolling();
            if (res.delivery) {
              onSyncSaved(res.delivery);
            }
            const userIdText = res.activation.userId || res.delivery?.wecomDefaultChatId;
            setWecomFeedback({
              ok: true,
              message: `已完成自动激活！已绑定企业微信接收人（${userIdText}），机器人已向您的私聊窗口发送确认消息。`,
            });
            toast("企业微信已完成自动激活，可直接推送研报");
            return;
          }

          if (
            res.activation.state === "timeout" ||
            res.activation.state === "error" ||
            res.activation.state === "idle"
          ) {
            stopActivationPolling();
          }
        } catch {
          // Keep polling on transient network errors.
        }
      })();
    }, ACTIVATION_POLL_INTERVAL_MS);
  }, [onSyncSaved, stopActivationPolling, toast]);

  const restartSilentActivation = useCallback(
    async (silent = false) => {
      if (!silent) setWecomBusy("restart_listen");
      setWecomFeedback(null);
      try {
        const res = await api<{
          activation: WeComActivationStatus;
          delivery?: DeliveryConfig;
        }>("/v1/tenants/current/settings/delivery/wecom/capture-recipient", {
          method: "POST",
        });
        setActivation(res.activation);
        if (res.activation.state === "listening") {
          beginActivationPolling();
          if (!silent) {
            toast("后台已重新开启静默监听，请在企业微信向机器人发送“1”");
          }
        }
      } catch (error) {
        if (!silent) {
          const msg = error instanceof Error ? error.message : String(error);
          setWecomFeedback({ ok: false, message: msg });
          toast(msg, "error");
        }
      } finally {
        if (!silent) setWecomBusy("");
      }
    },
    [beginActivationPolling, toast],
  );

  // When a bound bot has no recipient yet (e.g., page reloaded mid-activation),
  // seamlessly resume polling or auto-start silent background listening.
  useEffect(() => {
    const botKey = value.wecomBotId.trim();
    if (!wecomBound || wecomRecipientReady || !botKey) {
      if (wecomRecipientReady) {
        stopActivationPolling();
        setActivation((curr) => (curr.state === "listening" ? { state: "idle" } : curr));
      }
      return;
    }
    if (autoCheckedBotRef.current === botKey) return;
    autoCheckedBotRef.current = botKey;

    let cancelled = false;
    void (async () => {
      try {
        const res = await api<{
          activation: WeComActivationStatus;
          delivery: DeliveryConfig;
        }>("/v1/tenants/current/settings/delivery/wecom/activation");
        if (cancelled) return;
        if (res.delivery?.wecomDefaultChatId) {
          onSyncSaved(res.delivery);
          setActivation({ state: "captured", userId: res.delivery.wecomDefaultChatId });
          return;
        }
        setActivation(res.activation);
        if (res.activation.state === "listening") {
          beginActivationPolling();
        } else if (res.activation.state === "idle") {
          await restartSilentActivation(true);
        }
      } catch {
        // Ignore silent status sync failures on initial load.
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [
    beginActivationPolling,
    onSyncSaved,
    restartSilentActivation,
    stopActivationPolling,
    value.wecomBotId,
    wecomBound,
    wecomRecipientReady,
  ]);

  const startWeComQr = useCallback(async () => {
    stopPolling();
    stopActivationPolling();
    const gen = pollGenRef.current;
    setShowQrPanel(true);
    setWecomMode("qr");
    setWecomFeedback(null);
    setActivation({ state: "idle" });
    setQrState({ phase: "loading" });

    try {
      const res = await api<{ scode: string; authUrl: string }>(
        "/v1/tenants/current/settings/delivery/wecom/qrcode/generate",
        { method: "POST" },
      );
      if (pollGenRef.current !== gen) return;
      setQrState({
        phase: "ready",
        authUrl: res.authUrl,
        scode: res.scode,
      });

      const startedAt = Date.now();
      pollTimerRef.current = setInterval(() => {
        if (Date.now() - startedAt > QR_MAX_POLL_MS) {
          stopPolling();
          setQrState({
            phase: "error",
            reason: "二维码已过期，请点击「重新生成」后再次扫码。",
          });
          return;
        }
        void (async () => {
          try {
            const poll = await api<{
              status: string;
              botId?: string;
              reason?: string;
              delivery?: DeliveryConfig;
              activation?: WeComActivationStatus;
            }>("/v1/tenants/current/settings/delivery/wecom/qrcode/poll", {
              method: "POST",
              body: JSON.stringify({ scode: res.scode }),
            });
            if (pollGenRef.current !== gen) return;
            if (poll.status === "success" && poll.delivery) {
              stopPolling();
              setQrState({ phase: "idle" });
              setShowQrPanel(false);
              autoCheckedBotRef.current = poll.delivery.wecomBotId.trim();
              onSyncSaved(poll.delivery);

              if (poll.activation?.state === "listening") {
                setActivation(poll.activation);
                beginActivationPolling();
                toast("扫码绑定成功，后台已自动静默等待企微激活");
              } else if (poll.delivery.wecomDefaultChatId) {
                setActivation({ state: "idle" });
                setWecomFeedback({
                  ok: true,
                  message: `企业微信 AI 机器人（${poll.botId ?? poll.delivery.wecomBotId}）已绑定成功，可直接点击「发送测试消息」验证。`,
                });
                toast("企业微信 AI 机器人已扫码绑定成功");
              }
              return;
            }
            if (poll.status === "scanned" || poll.status === "confirming") {
              setQrState((curr) =>
                curr.phase === "ready"
                  ? { ...curr, scanHint: "已扫码，请在企业微信手机端点击确认创建机器人…" }
                  : curr,
              );
              return;
            }
            if (poll.status === "expired") {
              stopPolling();
              setQrState({
                phase: "error",
                reason: "二维码已过期，请点击「重新生成」后再次扫码。",
              });
              return;
            }
            if (poll.status === "error" || poll.status === "failed") {
              stopPolling();
              setQrState({
                phase: "error",
                reason: poll.reason || "企业微信扫码绑定失败，请重试。",
              });
            }
          } catch {
            // Keep polling on transient network errors.
          }
        })();
      }, QR_POLL_INTERVAL_MS);
    } catch (error) {
      if (pollGenRef.current !== gen) return;
      setQrState({
        phase: "error",
        reason: error instanceof Error ? error.message : String(error),
      });
    }
  }, [beginActivationPolling, onSyncSaved, stopActivationPolling, stopPolling, toast]);

  async function handleTestWeCom() {
    setWecomBusy("test");
    setWecomFeedback(null);
    try {
      const res = await api<{ ok: boolean; sentTo: string[]; message: string }>(
        "/v1/tenants/current/settings/delivery/wecom/test",
        {
          method: "POST",
          body: JSON.stringify({
            chatId: value.wecomDefaultChatId.trim() || undefined,
            sendMode: value.wecomSendMode ?? "file",
          }),
        },
      );
      setWecomFeedback({ ok: true, message: res.message });
      toast(res.message);
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      setWecomFeedback({ ok: false, message: msg });
      toast(msg, "error");
    } finally {
      setWecomBusy("");
    }
  }

  async function handleUnbindWeCom() {
    const confirmed = await confirm({
      title: "解绑企业微信 AI 机器人",
      description:
        "解绑后将清空本工作空间保存的企业微信 Bot ID、Secret 与默认接收人，依赖企业微信渠道的定时推送将暂时无法发送，确定继续吗？",
      confirmLabel: "确认解绑",
      danger: true,
    });
    if (!confirmed) return;

    stopPolling();
    stopActivationPolling();
    autoCheckedBotRef.current = "";
    setQrState({ phase: "idle" });
    setActivation({ state: "idle" });
    setShowQrPanel(false);
    setWecomBusy("unbind");
    try {
      const next = await api<DeliveryConfig>("/v1/tenants/current/settings/delivery/wecom", {
        method: "DELETE",
      });
      onSyncSaved(next);
      setWecomFeedback(null);
      toast("已解绑企业微信 AI 机器人");
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), "error");
    } finally {
      setWecomBusy("");
    }
  }

  function handleFillMyEmployeeNo() {
    const emp = user.employeeNo?.trim();
    if (!emp) return;
    const existing = value.wecomDefaultChatId
      .split(/[,，;；|\s]+/)
      .map((item) => item.trim())
      .filter(Boolean);
    if (!existing.includes(emp)) {
      onChange({ ...value, wecomDefaultChatId: [...existing, emp].join(", ") });
      toast(`已填入工号 ${emp}，请点击「保存投递配置」或先发送测试消息`);
    }
  }

  const shouldShowQrArea = wecomMode === "qr" && (!wecomBound || showQrPanel);
  const myEmp = user.employeeNo?.trim() || "";
  const canQuickFillEmp = Boolean(
    myEmp &&
      !value.wecomDefaultChatId
        .split(/[,，;；|\s]+/)
        .map((item) => item.trim())
        .includes(myEmp),
  );
  const isListeningActivation = wecomBound && !wecomRecipientReady && activation.state === "listening";
  const isActivationPaused =
    wecomBound &&
    !wecomRecipientReady &&
    (activation.state === "timeout" || activation.state === "error");

  function scrollToChannel(id: string) {
    if (typeof document === "undefined") return;
    document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  const wecomBadgeText = wecomReady
    ? "已就绪"
    : isListeningActivation
      ? "等待激活中"
      : wecomBound
        ? "待激活"
        : "未启用";

  return (
    <form className="delivery-panel-stack" onSubmit={onSubmit}>
      {/* 顶部三通道总览导航卡 */}
      <div className="card delivery-overview-card">
        <div className="card-head">
          <div>
            <h3>报告投递通道</h3>
            <p>支持 3 种独立投递方式，可按需启用一种或同时启用多种，在定时计划与手动投递时自由勾选。</p>
          </div>
        </div>
        <div className="delivery-overview-grid">
          <button
            type="button"
            className={`delivery-overview-item ${wecomReady ? "is-ready" : ""}`}
            onClick={() => scrollToChannel("delivery-channel-wecom")}
          >
            <div className="delivery-overview-item-left">
              <span className="delivery-channel-icon is-wecom">
                <AgentIcon width={18} height={18} />
              </span>
              <div className="delivery-overview-item-text">
                <strong>1. 企业微信</strong>
                <span>AI 机器人私聊</span>
              </div>
            </div>
            <span
              className={`badge ${
                wecomReady ? "badge-emerald" : wecomBound ? "badge-amber" : "badge-neutral"
              }`}
            >
              {(wecomReady || wecomBound) && <i className="badge-dot" />}
              {wecomBadgeText}
            </span>
          </button>

          <button
            type="button"
            className={`delivery-overview-item ${smtpConfigured ? "is-ready" : ""}`}
            onClick={() => scrollToChannel("delivery-channel-smtp")}
          >
            <div className="delivery-overview-item-left">
              <span className="delivery-channel-icon is-smtp">
                <SendIcon width={18} height={18} />
              </span>
              <div className="delivery-overview-item-text">
                <strong>2. 邮件（SMTP）</strong>
                <span>企业邮箱 / 自建发信</span>
              </div>
            </div>
            <span className={`badge ${smtpConfigured ? "badge-emerald" : "badge-neutral"}`}>
              {smtpConfigured && <i className="badge-dot" />}
              {smtpConfigured ? "已配置" : "未启用"}
            </span>
          </button>

          <button
            type="button"
            className={`delivery-overview-item ${webhookConfigured ? "is-ready" : ""}`}
            onClick={() => scrollToChannel("delivery-channel-webhook")}
          >
            <div className="delivery-overview-item-left">
              <span className="delivery-channel-icon is-webhook">
                <LinkIcon width={18} height={18} />
              </span>
              <div className="delivery-overview-item-text">
                <strong>3. Webhook</strong>
                <span>HTTP JSON / 中转服务</span>
              </div>
            </div>
            <span className={`badge ${webhookConfigured ? "badge-emerald" : "badge-neutral"}`}>
              {webhookConfigured && <i className="badge-dot" />}
              {webhookConfigured ? "已配置" : "未启用"}
            </span>
          </button>
        </div>
      </div>

      {/* 方式一：企业微信 AI 机器人（私聊推送） */}
      <section
        id="delivery-channel-wecom"
        className={`card delivery-channel-card ${
          wecomReady ? "is-ready" : wecomBound ? "is-partial" : ""
        }`}
      >
        <div className="delivery-channel-head">
          <div className="delivery-channel-head-left">
            <span className="delivery-channel-icon is-wecom">
              <AgentIcon width={18} height={18} />
            </span>
            <div>
              <div className="delivery-channel-title-row">
                <span className="delivery-channel-tag">方式一</span>
                <h4>企业微信 AI 机器人（私聊推送）</h4>
                <span className="delivery-channel-tag is-recommended">推荐 · 个人直达</span>
              </div>
              <p>
                扫码一键创建个人企业微信 AI 机器人，无需管理员审批与固定公网 IP；向机器人发送“1”即可完成绑定并开通私聊推送。
              </p>
            </div>
          </div>
          <span
            className={`badge ${
              wecomReady ? "badge-emerald" : wecomBound ? "badge-amber" : "badge-neutral"
            }`}
          >
            {(wecomReady || wecomBound) && <i className="badge-dot" />}
            {wecomBadgeText}
          </span>
        </div>

        <div className="delivery-channel-body">
          <div className="modal-tabs wecom-mode-tabs" role="tablist" aria-label="企业微信绑定方式">
            <button
              type="button"
              role="tab"
              aria-selected={wecomMode === "qr"}
              className={`modal-tab ${wecomMode === "qr" ? "active" : ""}`}
              onClick={() => {
                setWecomMode("qr");
              }}
            >
              快捷配置（扫码）
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={wecomMode === "manual"}
              className={`modal-tab ${wecomMode === "manual" ? "active" : ""}`}
              onClick={() => {
                stopPolling();
                setQrState({ phase: "idle" });
                setShowQrPanel(false);
                setWecomMode("manual");
              }}
            >
              手动填写
            </button>
          </div>

          {wecomBound && wecomMode === "qr" && (
            <div className="wecom-bound-card">
              <div className="wecom-bound-meta">
                <div className="wecom-bound-title">
                  <span>已绑定企业微信 AI 机器人</span>
                  <span className="badge badge-emerald">Secret 已加密保存</span>
                </div>
                <span className="wecom-bound-id">Bot ID: {value.wecomBotId}</span>
              </div>
              <div className="wecom-qr-actions">
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  disabled={Boolean(wecomBusy)}
                  onClick={() => void startWeComQr()}
                >
                  重新扫码绑定
                </button>
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  disabled={Boolean(wecomBusy)}
                  onClick={() => void handleUnbindWeCom()}
                >
                  {wecomBusy === "unbind" ? "解绑中…" : "解绑"}
                </button>
              </div>
            </div>
          )}

          {/* 后台自动静默监听状态卡（扫码后自动激活，引导用户发消息以同时开通企微主动推送权限） */}
          {isListeningActivation && (
            <div className="wecom-activation-card">
              <div style={{ flex: 1, minWidth: 220 }}>
                <div className="wecom-activation-head">
                  <span className="wecom-pulse-dot" aria-hidden="true" />
                  <span>最后一步：请在企业微信向机器人发送“1”完成激活</span>
                </div>
                <p className="wecom-activation-desc">
                  {activation.message ||
                    "请在企业微信「通讯录 → 智能机器人」中打开刚创建的机器人并发送“1”。"}
                </p>
                <p className="wecom-activation-desc" style={{ color: "var(--ink-3)", marginTop: 4 }}>
                  为什么必须发送“1”？企业微信规定用户需先与机器人产生对话，才会开通主动推送权限（仅扫码或仅打开窗口而不发消息，后续发送研报会被拦截报 846607）。
                </p>
              </div>
            </div>
          )}

          {isActivationPaused && (
            <div className="wecom-activation-card is-warn">
              <div style={{ flex: 1, minWidth: 220 }}>
                <div className="wecom-activation-head">
                  <span>自动激活监听已暂停</span>
                </div>
                <p className="wecom-activation-desc">
                  {activation.message ||
                    "等待激活已超时。点击右侧按钮重新开启 5 分钟后台静默监听，然后在企业微信向机器人发送“1”即可完成绑定与授权。"}
                </p>
              </div>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                disabled={Boolean(wecomBusy)}
                onClick={() => void restartSilentActivation(false)}
              >
                {wecomBusy === "restart_listen" ? "开启中…" : "继续等待激活"}
              </button>
            </div>
          )}

          {shouldShowQrArea && (
            <div className="wecom-qr-shell">
              <div className="wecom-qr-steps">
                <span className="wecom-qr-step">
                  <span className="wecom-qr-step-num">1</span>
                  <span>打开企业微信</span>
                </span>
                <span className="wecom-qr-sep" aria-hidden="true" />
                <span className="wecom-qr-step">
                  <span className="wecom-qr-step-num">2</span>
                  <span>扫码注册 AI 机器人</span>
                </span>
                <span className="wecom-qr-sep" aria-hidden="true" />
                <span className="wecom-qr-step">
                  <span className="wecom-qr-step-num">3</span>
                  <span>发送“1”完成激活</span>
                </span>
              </div>

              {qrState.phase === "idle" && (
                <>
                  <p className="wecom-qr-hint">
                    点击下方按钮生成企业微信官方注册二维码；扫码确认后，向机器人发送“1”即可自动绑定并开通主动推送权限。
                  </p>
                  <div className="wecom-qr-actions">
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      onClick={() => void startWeComQr()}
                    >
                      生成企业微信绑定二维码
                    </button>
                  </div>
                </>
              )}

              {qrState.phase === "loading" && (
                <div className="wecom-qr-frame">
                  <span style={{ fontSize: 13, color: "var(--ink-3)" }}>正在生成二维码…</span>
                </div>
              )}

              {qrState.phase === "ready" && (
                <>
                  <div className="wecom-qr-frame">
                    <QRCodeSVG
                      value={qrState.authUrl}
                      size={216}
                      marginSize={1}
                      style={{ width: 216, height: 216 }}
                    />
                  </div>
                  <p className="wecom-qr-hint">
                    {qrState.scanHint || "请使用企业微信「扫一扫」，在手机端确认后页面将自动进入激活"}
                  </p>
                  <div className="wecom-qr-actions">
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={() => void startWeComQr()}
                    >
                      重新生成
                    </button>
                    {wecomBound && (
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        onClick={() => {
                          stopPolling();
                          setQrState({ phase: "idle" });
                          setShowQrPanel(false);
                        }}
                      >
                        取消
                      </button>
                    )}
                  </div>
                </>
              )}

              {qrState.phase === "error" && (
                <>
                  <div className="wecom-status-banner is-error" style={{ marginTop: 0, width: "100%" }}>
                    {qrState.reason}
                  </div>
                  <div className="wecom-qr-actions">
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      onClick={() => void startWeComQr()}
                    >
                      重试生成二维码
                    </button>
                  </div>
                </>
              )}
            </div>
          )}

          {wecomMode === "manual" && (
            <div className="form-grid-2" style={{ marginBottom: 14 }}>
              <div>
                <label className="field-label" htmlFor="cfg-wecom-bot-id">
                  企业微信智能机器人 Bot ID
                </label>
                <input
                  id="cfg-wecom-bot-id"
                  className="input"
                  value={value.wecomBotId}
                  onChange={(event) => onChange({ ...value, wecomBotId: event.target.value })}
                  placeholder="aib..."
                />
              </div>

              <div>
                <label className="field-label" htmlFor="cfg-wecom-bot-secret">
                  <span>机器人 Secret</span>
                  {value.hasWecomBotSecret && <span className="badge badge-emerald">已配置</span>}
                </label>
                <div className="input-with-btn">
                  <input
                    id="cfg-wecom-bot-secret"
                    className="input"
                    type={showWeComSecret ? "text" : "password"}
                    value={value.wecomBotSecret}
                    onChange={(event) => onChange({ ...value, wecomBotSecret: event.target.value })}
                    placeholder={value.hasWecomBotSecret ? "留空则保持不变" : "填入智能机器人 Secret"}
                  />
                  <button
                    type="button"
                    className="input-eye"
                    aria-label="切换企业微信机器人 Secret 显示"
                    onClick={onToggleWeComSecret}
                  >
                    {showWeComSecret ? <EyeOffIcon /> : <EyeIcon />}
                  </button>
                </div>
              </div>
            </div>
          )}

          {(wecomBound || wecomMode === "manual") && (
            <div className="form-grid-2" style={{ marginTop: shouldShowQrArea ? 14 : 0 }}>
              <div className="span-2">
                <span className="field-label">研报推送形式</span>
                <div className="modal-tabs wecom-mode-tabs" style={{ maxWidth: 440, marginBottom: 6 }} role="radiogroup" aria-label="研报推送形式">
                  <button
                    type="button"
                    role="radio"
                    aria-checked={(value.wecomSendMode ?? "file") === "file"}
                    className={`modal-tab ${(value.wecomSendMode ?? "file") === "file" ? "active" : ""}`}
                    onClick={() => onChange({ ...value, wecomSendMode: "file" })}
                  >
                    Markdown 导读 + 文档附件（.md · 推荐）
                  </button>
                  <button
                    type="button"
                    role="radio"
                    aria-checked={value.wecomSendMode === "markdown"}
                    className={`modal-tab ${value.wecomSendMode === "markdown" ? "active" : ""}`}
                    onClick={() => onChange({ ...value, wecomSendMode: "markdown" })}
                  >
                    对话内直接展开
                  </button>
                </div>
                <span className="field-hint">
                  {(value.wecomSendMode ?? "file") === "file"
                    ? "默认先发送精炼的「标题 + 核心导读」，紧接着附上完整 .md 文档，既能一眼扫清重点又不刷屏。"
                    : "直接在对话窗口中以 Markdown 文本展开显示（适合简短摘要；超过 19,000 字节会自动分段推送）。"}
                </span>
              </div>

              <div className="span-2">
                <label className="field-label" htmlFor="cfg-wecom-chat-id">
                  默认私聊接收人（激活后自动填入，也可手动编辑或追加多个 UserID）
                </label>
                <input
                  id="cfg-wecom-chat-id"
                  className="input"
                  value={value.wecomDefaultChatId}
                  onChange={(event) => onChange({ ...value, wecomDefaultChatId: event.target.value })}
                  placeholder={
                    isListeningActivation
                      ? "等待自动激活识别中（您也可以直接手动输入企业微信 UserID）"
                      : "例如：ZhangSan 或 0073（多个用逗号分隔）"
                  }
                />
                <div className="wecom-recipient-actions">
                  {wecomBound && (
                    <button
                      type="button"
                      className="btn btn-soft btn-sm"
                      disabled={Boolean(wecomBusy) || !value.wecomDefaultChatId.trim()}
                      onClick={() => void handleTestWeCom()}
                    >
                      {wecomBusy === "test" ? "发送测试中…" : "发送测试消息"}
                    </button>
                  )}
                  {wecomBound && !isListeningActivation && (
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      disabled={Boolean(wecomBusy)}
                      onClick={() => void restartSilentActivation(false)}
                    >
                      {wecomBusy === "restart_listen" ? "开启中…" : "通过企微对话自动追加接收人"}
                    </button>
                  )}
                  {canQuickFillEmp && (
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      disabled={Boolean(wecomBusy)}
                      onClick={handleFillMyEmployeeNo}
                    >
                      填入我的工号（{myEmp}）
                    </button>
                  )}
                </div>
                <div className="wecom-status-banner" style={{ marginTop: 10 }}>
                  <strong>企业微信推送须知：</strong>
                  每个接收人首次使用前，均需先在企业微信里<strong>向该机器人发送“1”</strong>
                  以开通主动推送权限；若后续定时推送或多次测试触发频控/互动限制（<code>846607</code>），在企微里向机器人发送“1”即可立即重置额度。
                </div>
              </div>
            </div>
          )}

          {wecomFeedback && (
            <div className={`wecom-status-banner ${wecomFeedback.ok ? "is-ok" : "is-error"}`}>
              {wecomFeedback.message}
            </div>
          )}
        </div>
      </section>

      {/* 方式二：邮件服务器（SMTP） */}
      <section
        id="delivery-channel-smtp"
        className={`card delivery-channel-card ${smtpConfigured ? "is-ready" : ""}`}
      >
        <div className="delivery-channel-head">
          <div className="delivery-channel-head-left">
            <span className="delivery-channel-icon is-smtp">
              <SendIcon width={18} height={18} />
            </span>
            <div>
              <div className="delivery-channel-title-row">
                <span className="delivery-channel-tag">方式二</span>
                <h4>邮件服务器（SMTP）</h4>
              </div>
              <p>配置企业邮箱或自建 SMTP 发信服务，支持 TLS/SSL 安全传输，适合长篇研报归档与多人抄送。</p>
            </div>
          </div>
          <span className={`badge ${smtpConfigured ? "badge-emerald" : "badge-neutral"}`}>
            {smtpConfigured && <i className="badge-dot" />}
            {smtpConfigured ? "已配置" : "未启用"}
          </span>
        </div>

        <div className="delivery-channel-body">
          <div className="form-grid-2">
            <div>
              <label className="field-label" htmlFor="cfg-smtp-host">SMTP Host</label>
              <input
                id="cfg-smtp-host"
                className="input"
                value={value.smtpHost}
                onChange={(event) => onChange({ ...value, smtpHost: event.target.value })}
                placeholder="smtp.example.com"
              />
            </div>

            <div>
              <label className="field-label" htmlFor="cfg-smtp-port">SMTP Port</label>
              <input
                id="cfg-smtp-port"
                className="input num"
                type="number"
                value={value.smtpPort}
                onChange={(event) => onChange({ ...value, smtpPort: Number(event.target.value) })}
              />
            </div>

            <div>
              <label className="field-label" htmlFor="cfg-smtp-user">SMTP 用户名</label>
              <input
                id="cfg-smtp-user"
                className="input"
                value={value.smtpUser}
                onChange={(event) => onChange({ ...value, smtpUser: event.target.value })}
              />
            </div>

            <div>
              <label className="field-label" htmlFor="cfg-smtp-pass">
                <span>SMTP 密码</span>
                {value.hasSmtpPassword && <span className="badge badge-emerald">已配置</span>}
              </label>
              <div className="input-with-btn">
                <input
                  id="cfg-smtp-pass"
                  className="input"
                  type={showSmtpPassword ? "text" : "password"}
                  value={value.smtpPassword}
                  onChange={(event) => onChange({ ...value, smtpPassword: event.target.value })}
                  placeholder={value.hasSmtpPassword ? "留空则保持不变" : "Password / 授权码"}
                />
                <button
                  type="button"
                  className="input-eye"
                  aria-label="切换 SMTP 密码显示"
                  onClick={onToggleSmtpPassword}
                >
                  {showSmtpPassword ? <EyeOffIcon /> : <EyeIcon />}
                </button>
              </div>
            </div>

            <div>
              <label className="field-label" htmlFor="cfg-mail-from">发件人名称与邮箱</label>
              <input
                id="cfg-mail-from"
                className="input"
                value={value.mailFrom}
                onChange={(event) => onChange({ ...value, mailFrom: event.target.value })}
                placeholder="Market Brief <brief@example.com>"
              />
            </div>

            <div style={{ display: "flex", alignItems: "flex-end" }}>
              <label className="checkbox-row">
                <input
                  type="checkbox"
                  checked={value.smtpSecure}
                  onChange={(event) => onChange({ ...value, smtpSecure: event.target.checked })}
                />
                <span>启用 SMTP TLS / SSL 安全传输</span>
              </label>
            </div>
          </div>
        </div>
      </section>

      {/* 方式三：自定义 Webhook */}
      <section
        id="delivery-channel-webhook"
        className={`card delivery-channel-card ${webhookConfigured ? "is-ready" : ""}`}
      >
        <div className="delivery-channel-head">
          <div className="delivery-channel-head-left">
            <span className="delivery-channel-icon is-webhook">
              <LinkIcon width={18} height={18} />
            </span>
            <div>
              <div className="delivery-channel-title-row">
                <span className="delivery-channel-tag">方式三</span>
                <h4>自定义 Webhook 推送</h4>
              </div>
              <p>将结构化研报 JSON 推送至内部 HTTP 接收端或自动化中转服务（如 n8n / 内部消息网关）。</p>
            </div>
          </div>
          <span className={`badge ${webhookConfigured ? "badge-emerald" : "badge-neutral"}`}>
            {webhookConfigured && <i className="badge-dot" />}
            {webhookConfigured ? "已配置" : "未启用"}
          </span>
        </div>

        <div className="delivery-channel-body">
          <div className="form-grid-2">
            <div className="span-2">
              <label className="field-label" htmlFor="cfg-webhook-url">
                Webhook URL（自定义 JSON 接收端）
              </label>
              <input
                id="cfg-webhook-url"
                className="input"
                value={value.webhookUrl}
                onChange={(event) => onChange({ ...value, webhookUrl: event.target.value })}
                placeholder="https://..."
              />
            </div>

            <div className="span-2">
              <label className="field-label" htmlFor="cfg-webhook-token">
                <span>Webhook Bearer Token（可选）</span>
                {value.hasWebhookBearerToken && <span className="badge badge-emerald">已配置</span>}
              </label>
              <div className="input-with-btn">
                <input
                  id="cfg-webhook-token"
                  className="input"
                  type={showWebhookToken ? "text" : "password"}
                  value={value.webhookBearerToken}
                  onChange={(event) => onChange({ ...value, webhookBearerToken: event.target.value })}
                  placeholder={value.hasWebhookBearerToken ? "留空则保持不变" : "可选鉴权令牌"}
                />
                <button
                  type="button"
                  className="input-eye"
                  aria-label="切换 Webhook Token 显示"
                  onClick={onToggleWebhookToken}
                >
                  {showWebhookToken ? <EyeOffIcon /> : <EyeIcon />}
                </button>
              </div>
            </div>
          </div>
        </div>
      </section>

      <div className="card delivery-save-bar">
        <small style={{ color: "var(--ink-3)", fontSize: 13 }}>
          {dirty
            ? "检测到未保存的表单修改，请点击右侧「保存投递配置」生效。"
            : "具体推送频率与接收人也可在「报告中心 → 定时推送计划」中按需配置。"}
        </small>
        <div className="settings-foot-actions">
          {dirty && (
            <button type="button" className="btn btn-ghost btn-sm" disabled={Boolean(busy)} onClick={onReset}>
              还原修改
            </button>
          )}
          <button type="submit" className="btn btn-primary btn-sm" disabled={busy === "delivery"}>
            {busy === "delivery" ? "保存中…" : "保存投递配置"}
          </button>
        </div>
      </div>
    </form>
  );
}
