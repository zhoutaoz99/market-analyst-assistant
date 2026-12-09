"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { api } from "../../lib/api";
import type {
  AdminSourcesListResponse,
  AdminSourceUserTarget,
  AuthUser,
} from "../../lib/types";
import { Drawer } from "../ui/Drawer";
import { BuildingIcon, CloseIcon, ExternalIcon } from "../ui/Icons";
import { useToast } from "../ui/ToastProvider";
import {
  AdminSourcesWorkspacePanel,
  WorkspaceSourcesTarget,
} from "./AdminSourcesWorkspacePanel";
import { TENANT_ROLE_LABELS } from "./sourceMeta";

const PERSONAL_WORKSPACE_KEY = "__personal__";

export function UserSourcesDrawer({
  user,
  onClose,
  onOpenFullPage,
}: {
  user: AuthUser;
  onClose: () => void;
  onOpenFullPage: (userId: string) => void;
}) {
  const { toast } = useToast();
  const [targetUser, setTargetUser] = useState<AdminSourceUserTarget | null>(null);
  const [loadingTarget, setLoadingTarget] = useState(true);
  const [selectedWorkspaceId, setSelectedWorkspaceId] = useState<string>(PERSONAL_WORKSPACE_KEY);

  const loadUserTarget = useCallback(async () => {
    setLoadingTarget(true);
    try {
      const res = await api<AdminSourcesListResponse>(
        `/v1/admin/sources?userId=${encodeURIComponent(user.id)}`,
      );
      setTargetUser(res.target_user);
      if (res.target_user && !res.target_user.personal_tenant && res.target_user.team_tenants.length > 0) {
        const preferredTeam =
          res.target_user.team_tenants.find((t) => t.source_count > 0) ??
          res.target_user.team_tenants[0];
        setSelectedWorkspaceId(preferredTeam.id);
      } else {
        setSelectedWorkspaceId(PERSONAL_WORKSPACE_KEY);
      }
    } catch (error) {
      toast((error as Error).message, "error");
    } finally {
      setLoadingTarget(false);
    }
  }, [toast, user.id]);

  useEffect(() => {
    void loadUserTarget();
  }, [loadUserTarget]);

  const workspaceTarget = useMemo<WorkspaceSourcesTarget | null>(() => {
    if (!targetUser) return null;
    const ownerLabel = `${targetUser.display_name}${
      targetUser.employee_no ? ` · ${targetUser.employee_no}` : ` · @${targetUser.username}`
    }`;

    if (selectedWorkspaceId !== PERSONAL_WORKSPACE_KEY) {
      const team = targetUser.team_tenants.find((t) => t.id === selectedWorkspaceId);
      if (team) {
        return {
          tenantId: team.id,
          userId: targetUser.id,
          workspaceName: team.name,
          workspaceType: "team",
          ownerLabel: `成员：${ownerLabel}（${TENANT_ROLE_LABELS[team.role]}）`,
          disabled: team.disabled,
        };
      }
    }

    const personal = targetUser.personal_tenant;
    const fallbackName = `${(targetUser.display_name || targetUser.username).trim()}的工作空间`;
    return {
      tenantId: personal?.id ?? null,
      userId: targetUser.id,
      workspaceName: personal?.name ?? fallbackName,
      workspaceType: "personal",
      ownerLabel,
      disabled: personal?.disabled ?? targetUser.disabled,
      uninitializedPersonalHint: !personal,
    };
  }, [selectedWorkspaceId, targetUser]);

  return (
    <Drawer ariaLabel={`订阅源数据 · ${user.displayName}`} onClose={onClose}>
      <header className="reader-head token-drawer-head">
        <div className="user-cell" style={{ minWidth: 0 }}>
          <span className="account-avatar">
            {(user.displayName || user.username).slice(0, 1).toUpperCase()}
          </span>
          <div style={{ minWidth: 0 }}>
            <h3
              style={{
                margin: 0,
                fontSize: 16,
                display: "flex",
                alignItems: "center",
                gap: 8,
                flexWrap: "wrap",
              }}
            >
              <span>订阅源数据 · {user.displayName}</span>
              {user.employeeNo && <code className="emp-code">{user.employeeNo}</code>}
              {user.disabled && <span className="badge badge-crimson">已停用</span>}
              <span className="badge badge-neutral" style={{ fontSize: 11 }}>
                只读
              </span>
            </h3>
            <span style={{ fontSize: 12.5, color: "var(--ink-3)" }}>
              @{user.username}
              {user.department ? ` · ${user.department}` : ""}
              {" · 查看该用户个人空间及所属团队空间的订阅源与收录文章"}
            </span>
          </div>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 6, flexShrink: 0 }}>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            title="在订阅源管理页打开全量管理员视角"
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
                    (targetUser.personal_tenant?.source_count ?? 0) > 0
                      ? "badge-emerald"
                      : "badge-neutral"
                  } num`}
                >
                  {targetUser.personal_tenant
                    ? `${targetUser.personal_tenant.source_count} 来源`
                    : targetUser.team_tenants.length > 0
                      ? "未创建"
                      : "待初始化"}
                </span>
                {(targetUser.personal_tenant?.alert_source_count ?? 0) > 0 && (
                  <span className="badge badge-crimson num">
                    {targetUser.personal_tenant!.alert_source_count} 异常
                  </span>
                )}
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
                    <span
                      className={`badge ${team.source_count > 0 ? "badge-emerald" : "badge-neutral"} num`}
                    >
                      {team.source_count} 来源
                    </span>
                    {team.alert_source_count > 0 && (
                      <span className="badge badge-crimson num">{team.alert_source_count} 异常</span>
                    )}
                  </button>
                );
              })}
            </div>

            {workspaceTarget && (
              <div style={{ marginTop: 14 }}>
                <AdminSourcesWorkspacePanel
                  key={`drawer:${user.id}:${selectedWorkspaceId}`}
                  target={workspaceTarget}
                  embedded
                />
              </div>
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
