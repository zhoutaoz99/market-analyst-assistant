"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { api, ApiError, setActiveTenantId } from "../lib/api";
import type { InvitationPreview, TenantRole } from "../lib/types";
import { BuildingIcon, CheckIcon, ShieldIcon } from "../components/ui/Icons";
import { useToast } from "../components/ui/ToastProvider";

const ROLE_LABELS: Record<TenantRole, string> = {
  owner: "空间所有者",
  admin: "空间管理员",
  editor: "分析员（可读写）",
  viewer: "只读成员",
};

export default function JoinTenantPage() {
  const router = useRouter();
  const { toast } = useToast();

  const [token, setToken] = useState("");
  const [loading, setLoading] = useState(true);
  const [preview, setPreview] = useState<InvitationPreview | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const rawToken = params.get("token")?.trim() ?? "";
    setToken(rawToken);
    if (!rawToken) {
      setError("邀请链接缺少有效的 token 参数");
      setLoading(false);
      return;
    }

    let cancelled = false;
    api<InvitationPreview>(`/v1/invitations/${encodeURIComponent(rawToken)}`)
      .then((res) => {
        if (cancelled) return;
        setPreview(res);
        setLoading(false);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        if (err instanceof ApiError && err.status === 401) {
          const returnTo = `/join?token=${encodeURIComponent(rawToken)}`;
          router.replace(`/login?return_to=${encodeURIComponent(returnTo)}`);
          return;
        }
        setError(err instanceof Error ? err.message : "邀请链接无效或已过期");
        setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [router]);

  async function handleAccept() {
    if (!token) return;
    setBusy(true);
    try {
      const res = await api<{
        tenantId: string;
        tenantName: string;
        alreadyMember: boolean;
      }>(`/v1/invitations/${encodeURIComponent(token)}/accept`, {
        method: "POST",
      });
      setActiveTenantId(res.tenantId);
      toast(
        res.alreadyMember
          ? `已切换至工作空间「${res.tenantName}」`
          : `已成功加入工作空间「${res.tenantName}」`,
      );
      router.replace("/dashboard");
    } catch (err) {
      toast((err as Error).message, "error");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="auth-page">
      <div className="auth-card" style={{ maxWidth: 480 }}>
        <div className="auth-brand">
          <img
            className="auth-brand-img"
            src="/wec-work-mark.svg"
            alt="Wec-Work"
            width={40}
            height={40}
          />
          <div>
            <h1>加入工作空间邀请</h1>
            <p>Wec-Work 市场情报分析台</p>
          </div>
        </div>

        {loading ? (
          <div className="auth-loading" style={{ textAlign: "center", padding: "24px 0" }}>
            <strong style={{ color: "var(--ink)" }}>正在验证邀请链接…</strong>
            <small style={{ color: "var(--ink-3)" }}>请稍候</small>
          </div>
        ) : error ? (
          <div className="auth-form">
            <div className="inline-alert error">{error}</div>
            <button
              type="button"
              className="btn btn-primary auth-submit"
              onClick={() => router.replace("/dashboard")}
            >
              返回我的工作台
            </button>
          </div>
        ) : preview ? (
          <div className="auth-form">
            <div className="join-summary-box">
              <div className="join-summary-head">
                <span className="tenant-avatar team" style={{ width: 38, height: 38, fontSize: 16 }}>
                  {preview.tenantName.slice(0, 1).toUpperCase()}
                </span>
                <div>
                  <strong style={{ display: "block", fontSize: 16, color: "var(--ink)" }}>
                    {preview.tenantName}
                  </strong>
                  <small style={{ color: "var(--ink-3)", fontSize: 12.5 }}>
                    {preview.inviterName ? `由 ${preview.inviterName} 邀请` : "团队工作空间邀请"}
                    {" · "}
                    {preview.tenantType === "personal" ? "个人共享空间" : "团队工作空间"}
                  </small>
                </div>
              </div>

              <div className="join-meta-row">
                <span className="badge badge-indigo">
                  <ShieldIcon width={12} height={12} />
                  <span>授予角色：{ROLE_LABELS[preview.role]}</span>
                </span>
                <span className="badge badge-neutral">
                  <BuildingIcon width={12} height={12} />
                  <span>{preview.permissions.length} 项空间权限</span>
                </span>
              </div>
            </div>

            {preview.alreadyMember && (
              <div className="auth-notice">
                <CheckIcon width={15} height={15} />
                <span>
                  您已是该工作空间的成员（当前角色：{preview.currentRole ? ROLE_LABELS[preview.currentRole] : "成员"}），点击下方按钮可直接切换进入。
                </span>
              </div>
            )}

            <button
              type="button"
              className="btn btn-primary auth-submit"
              disabled={busy}
              onClick={() => void handleAccept()}
            >
              {busy
                ? "处理中…"
                : preview.alreadyMember
                  ? "立即切换进入该空间"
                  : "确认加入工作空间"}
            </button>

            <button
              type="button"
              className="btn btn-secondary auth-submit"
              onClick={() => router.replace("/dashboard")}
            >
              暂不加入，返回当前空间
            </button>
          </div>
        ) : null}
      </div>
    </div>
  );
}
