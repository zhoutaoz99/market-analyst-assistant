"use client";

import { useEffect, useRef, useState } from "react";
import type { AuthSessionInfo, AuthUser, ViewName } from "../../lib/types";
import { useConfirm } from "../ui/ConfirmDialog";
import { BuildingIcon, ChevronsUpDownIcon, KeyIcon, LogoutIcon, ShieldIcon } from "../ui/Icons";

function userInitials(user: AuthUser): string {
  const source = (user.displayName || user.username || "U").trim();
  return source.slice(0, 1).toUpperCase();
}

export function AccountMenu({
  user,
  session,
  isAdmin,
  canManageMembers,
  canGlobalLogout,
  collapsed,
  mobileOpen,
  onCloseMobile,
  onOpenChangePassword,
  onNavigate,
  onLogout,
}: {
  user: AuthUser;
  session: AuthSessionInfo;
  isAdmin: boolean;
  canManageMembers?: boolean;
  canGlobalLogout: boolean;
  collapsed: boolean;
  mobileOpen: boolean;
  onCloseMobile: () => void;
  onOpenChangePassword: () => void;
  onNavigate: (view: ViewName) => void;
  onLogout: (mode: "local" | "global") => Promise<void>;
}) {
  const { confirm } = useConfirm();
  const [open, setOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setOpen(false);
  }, [collapsed, mobileOpen]);

  useEffect(() => {
    if (!open) return;
    const onDocClick = (event: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDocClick);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onDocClick);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  async function handleGlobalLogoutClick() {
    setOpen(false);
    onCloseMobile();
    const ok = await confirm({
      title: "退出所有 wec-work 系统（全局登出）",
      description:
        "此操作将同时结束 wec-work 统一身份中心会话，所有已接入的业务系统下次访问时都需要重新登录。如果只想退出当前市场情报分析台，请选择「退出当前应用」。",
      confirmLabel: "确认全局登出",
      danger: true,
    });
    if (ok) {
      await onLogout("global");
    }
  }

  return (
    <div className="sidebar-foot" ref={menuRef}>
      <button
        type="button"
        className={`sidebar-account-btn ${open ? "open" : ""}`}
        onClick={() => setOpen((curr) => !curr)}
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-label="当前账号菜单"
        title={`${user.displayName}（${isAdmin ? "管理员" : "普通成员"}）`}
      >
        <span className="account-avatar md">{userInitials(user)}</span>
        <div className="sidebar-foot-text">
          <strong>{user.displayName}</strong>
          <small>
            {isAdmin ? "管理员" : "普通成员"}
            {user.employeeNo ? ` · ${user.employeeNo}` : ""}
          </small>
        </div>
        <ChevronsUpDownIcon className="sidebar-account-chevron" width={15} height={15} />
      </button>

      {open && (
        <div className="account-popover" role="dialog" aria-label="账号与登出菜单">
          <div className="account-popover-head">
            <div className="account-avatar lg">{userInitials(user)}</div>
            <div className="account-meta">
              <strong>{user.displayName}</strong>
              <small>
                @{user.username}
                {user.employeeNo ? ` · 工号 ${user.employeeNo}` : ""}
              </small>
              <div className="account-tags">
                <span className={`badge ${isAdmin ? "badge-emerald" : "badge-neutral"}`}>
                  {isAdmin ? "系统管理员" : "普通成员"}
                </span>
                <span className={`badge ${session.authMethod === "wec_work" ? "badge-indigo" : "badge-neutral"}`}>
                  {session.authMethod === "wec_work" ? "wec-work SSO" : "本地登录"}
                </span>
              </div>
            </div>
          </div>

          {(user.department || user.email) && (
            <div className="account-detail-box">
              {user.department && <div>部门：{user.department}</div>}
              {user.email && <div>邮箱：{user.email}</div>}
            </div>
          )}

          <div className="account-menu-list">
            <button
              type="button"
              className="account-menu-item"
              onClick={() => {
                setOpen(false);
                onCloseMobile();
                onOpenChangePassword();
              }}
            >
              <KeyIcon width={15} height={15} />
              <span>{user.hasPassword ? "修改本地登录密码" : "设置本地备用密码"}</span>
            </button>

            {canManageMembers && (
              <button
                type="button"
                className="account-menu-item"
                onClick={() => {
                  setOpen(false);
                  onCloseMobile();
                  onNavigate("members");
                }}
              >
                <BuildingIcon width={15} height={15} />
                <span>空间成员与权限</span>
              </button>
            )}

            {isAdmin && (
              <button
                type="button"
                className="account-menu-item"
                onClick={() => {
                  setOpen(false);
                  onCloseMobile();
                  onNavigate("users");
                }}
              >
                <ShieldIcon width={15} height={15} />
                <span>平台用户管理</span>
              </button>
            )}

            <div className="account-menu-divider" />

            <button
              type="button"
              className="account-menu-item"
              onClick={() => {
                setOpen(false);
                onCloseMobile();
                void onLogout("local");
              }}
            >
              <LogoutIcon width={15} height={15} />
              <span className="account-menu-item-col">
                <span>退出当前应用</span>
                {session.authMethod === "wec_work" && (
                  <small>仅清除本平台会话，保留 wec-work 统一会话</small>
                )}
              </span>
            </button>

            {canGlobalLogout && (
              <button
                type="button"
                className="account-menu-item danger"
                onClick={() => void handleGlobalLogoutClick()}
              >
                <LogoutIcon width={15} height={15} />
                <span className="account-menu-item-col">
                  <span>退出所有 wec-work 系统</span>
                  <small>同时结束 wec-work 统一认证会话</small>
                </span>
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
