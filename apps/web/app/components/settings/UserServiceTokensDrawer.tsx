"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { api } from "../../lib/api";
import { copyTextToClipboard } from "../../lib/markdown";
import type {
  AdminServiceTokensListResponse,
  AdminServiceTokenUserTarget,
  AuthUser,
} from "../../lib/types";
import { Drawer } from "../ui/Drawer";
import { BuildingIcon, CloseIcon, ExternalIcon } from "../ui/Icons";
import { useToast } from "../ui/ToastProvider";
import {
  ServiceTokenWorkspacePanel,
  TENANT_ROLE_LABELS,
  WorkspaceTokenTarget,
} from "./ServiceTokenWorkspacePanel";

const PERSONAL_WORKSPACE_KEY = "__personal__";

export function UserServiceTokensDrawer({
  user,
  onClose,
  onOpenFullPage,
  onMutated,
}: {
  user: AuthUser;
  onClose: () => void;
  onOpenFullPage: (userId: string) => void;
  onMutated?: () => void;
}) {
  const { toast } = useToast();
  const [targetUser, setTargetUser] = useState<AdminServiceTokenUserTarget | null>(null);
  const [loadingTarget, setLoadingTarget] = useState(true);
  const [selectedWorkspaceId, setSelectedWorkspaceId] = useState<string>(PERSONAL_WORKSPACE_KEY);
  const [siteOrigin, setSiteOrigin] = useState("");

  useEffect(() => {
    if (typeof window !== "undefined") {
      setSiteOrigin(window.location.origin);
    }
  }, []);

  const loadUserTarget = useCallback(async () => {
    setLoadingTarget(true);
    try {
      const res = await api<AdminServiceTokensListResponse>(
        `/v1/admin/service-tokens?userId=${encodeURIComponent(user.id)}`,
      );
      setTargetUser(res.target_user);
    } catch (error) {
      toast((error as Error).message, "error");
    } finally {
      setLoadingTarget(false);
    }
  }, [toast, user.id]);

  useEffect(() => {
    setSelectedWorkspaceId(PERSONAL_WORKSPACE_KEY);
    void loadUserTarget();
  }, [loadUserTarget]);

  const handleCopy = useCallback(
    async (text: string, label: string) => {
      if (!text) return;
      try {
        await copyTextToClipboard(text);
        toast(`已复制${label}`);
      } catch {
        toast("浏览器拒绝访问剪贴板，请手动复制", "error");
      }
    },
    [toast],
  );

  const workspaceTarget = useMemo<WorkspaceTokenTarget | null>(() => {
    if (!targetUser) return null;
    const ownerLabel = `${targetUser.display_name}${
      targetUser.employee_no ? ` · ${targetUser.employee_no}` : ` · @${targetUser.username}`
    }`;

    if (selectedWorkspaceId !== PERSONAL_WORKSPACE_KEY) {
      const team = targetUser.team_tenants.find((t) => t.id === selectedWorkspaceId);
      if (team) {
        return {
          mode: "admin",
          tenantId: team.id,
          userId: targetUser.id,
          workspaceName: team.name,
          workspaceType: "team",
          ownerLabel: `成员：${ownerLabel}（${TENANT_ROLE_LABELS[team.role]}）`,
          defaultTokenNameHint: `octop-team-${targetUser.username}`,
          disabledReason: team.disabled ? "该团队工作空间已停用，无法创建或轮换服务令牌" : null,
        };
      }
    }

    const personal = targetUser.personal_tenant;
    const fallbackName = `${(targetUser.display_name || targetUser.username).trim()}的工作空间`;
    return {
      mode: "admin",
      tenantId: personal?.id ?? null,
      userId: targetUser.id,
      workspaceName: personal?.name ?? fallbackName,
      workspaceType: "personal",
      ownerLabel,
      defaultTokenNameHint: `octop-${targetUser.username}`,
      disabledReason: targetUser.disabled
        ? "该用户账号已停用，无法为其个人空间创建或轮换服务令牌"
        : personal?.disabled
          ? "该用户的个人工作空间已停用，无法创建或轮换服务令牌"
          : null,
      uninitializedPersonalHint: !personal,
    };
  }, [selectedWorkspaceId, targetUser]);

  return (
    <Drawer ariaLabel={`配置 MCP 服务令牌 · ${user.displayName}`} onClose={onClose}>
      <header className="reader-head token-drawer-head">
        <div className="user-cell" style={{ minWidth: 0 }}>
          <span className="account-avatar">
            {(user.displayName || user.username).slice(0, 1).toUpperCase()}
          </span>
          <div style={{ minWidth: 0 }}>
            <h3 style={{ margin: 0, fontSize: 16, display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
              <span>MCP 服务令牌 · {user.displayName}</span>
              {user.employeeNo && <code className="emp-code">{user.employeeNo}</code>}
              {user.disabled && <span className="badge badge-crimson">已停用</span>}
            </h3>
            <span style={{ fontSize: 12.5, color: "var(--ink-3)" }}>
              @{user.username}
              {user.department ? ` · ${user.department}` : ""}
              {" · 为该用户的 Octop 数字员工集中签发与管理 MCP 令牌"}
            </span>
          </div>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 6, flexShrink: 0 }}>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            title="在系统配置页面打开全量 MCP 令牌管理"
            onClick={() => {
              onClose();
              onOpenFullPage(user.id);
            }}
          >
            <ExternalIcon width={13} height={13} />
            <span>全量视图</span>
          </button>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="关闭抽屉">
            <CloseIcon />
          </button>
        </div>
      </header>

      <div className="modal-body" style={{ flex: 1, padding: "18px 20px" }}>
        {loadingTarget && !targetUser ? (
          <div className="skeleton-box" style={{ height: 180 }} />
        ) : targetUser ? (
          <>
            <div className="admin-workspace-pills" role="tablist" aria-label="切换该用户的工作空间">
              <button
                type="button"
                role="tab"
                aria-selected={selectedWorkspaceId === PERSONAL_WORKSPACE_KEY}
                className={`admin-workspace-pill ${selectedWorkspaceId === PERSONAL_WORKSPACE_KEY ? "active" : ""}`}
                onClick={() => setSelectedWorkspaceId(PERSONAL_WORKSPACE_KEY)}
              >
                <span>
                  个人空间 · {targetUser.personal_tenant?.name ?? `${targetUser.display_name}的工作空间`}
                </span>
                <span
                  className={`badge ${
                    (targetUser.personal_tenant?.active_token_count ?? 0) > 0
                      ? "badge-emerald"
                      : "badge-neutral"
                  } num`}
                >
                  {targetUser.personal_tenant
                    ? `${targetUser.personal_tenant.active_token_count} 有效`
                    : "待初始化"}
                </span>
              </button>

              {targetUser.team_tenants.map((team) => {
                const active = selectedWorkspaceId === team.id;
                return (
                  <button
                    key={team.id}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    className={`admin-workspace-pill ${active ? "active" : ""}`}
                    onClick={() => setSelectedWorkspaceId(team.id)}
                  >
                    <BuildingIcon width={13} height={13} />
                    <span>{team.name}</span>
                    <small style={{ color: "var(--ink-3)" }}>{TENANT_ROLE_LABELS[team.role]}</small>
                    <span className={`badge ${team.active_token_count > 0 ? "badge-emerald" : "badge-neutral"} num`}>
                      {team.active_token_count} 有效
                    </span>
                  </button>
                );
              })}
            </div>

            {workspaceTarget && (
              <ServiceTokenWorkspacePanel
                key={`drawer:${user.id}:${selectedWorkspaceId}`}
                target={workspaceTarget}
                siteOrigin={siteOrigin}
                embedded
                onCopy={(text, label) => void handleCopy(text, label)}
                onTokensMutated={() => {
                  void loadUserTarget();
                  onMutated?.();
                }}
              />
            )}
          </>
        ) : (
          <div style={{ padding: "32px 16px", textAlign: "center", color: "var(--ink-3)" }}>
            未能加载该用户的工作空间信息
          </div>
        )}
      </div>
    </Drawer>
  );
}
