"use client";

import { useEffect, useRef, useState } from "react";
import type { AuthSessionInfo, AuthUser, ViewName } from "../../lib/types";
import { Modal } from "../ui/Modal";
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
  const [open, setOpen] = useState(false);
  const [logoutModalOpen, setLogoutModalOpen] = useState(false);
  const [logoutAll, setLogoutAll] = useState(false);
  const [logoutBusy, setLogoutBusy] = useState(false);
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

  function handleLogoutClick() {
    setOpen(false);
    onCloseMobile();
    if (!canGlobalLogout) {
      void onLogout("local");
      return;
    }
    setLogoutAll(false);
    setLogoutModalOpen(true);
  }

  async function handleConfirmLogout() {
    setLogoutBusy(true);
    try {
      await onLogout(logoutAll ? "global" : "local");
    } finally {
      setLogoutBusy(false);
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
              onClick={handleLogoutClick}
            >
              <LogoutIcon width={15} height={15} />
              <span>退出登录</span>
            </button>
          </div>
        </div>
      )}

      {logoutModalOpen && (
        <Modal
          title="退出登录"
          dangerTitle={logoutAll}
          onClose={() => {
            if (!logoutBusy) setLogoutModalOpen(false);
          }}
          footer={(
            <>
              <button
                type="button"
                className="btn btn-secondary"
                disabled={logoutBusy}
                onClick={() => setLogoutModalOpen(false)}
              >
                取消
              </button>
              <button
                type="button"
                className={`btn ${logoutAll ? "btn-danger" : "btn-primary"}`}
                disabled={logoutBusy}
                onClick={() => void handleConfirmLogout()}
                autoFocus
              >
                {logoutBusy
                  ? "正在退出…"
                  : logoutAll
                    ? "退出所有系统"
                    : "确认退出"}
              </button>
            </>
          )}
        >
          <p className="logout-modal-desc">
            默认仅退出市场情报分析台，不影响您当前浏览器中已打开的其他 wec-work 系统。
          </p>
          <label className={`logout-option-card ${logoutAll ? "selected" : ""}`}>
            <input
              type="checkbox"
              checked={logoutAll}
              disabled={logoutBusy}
              onChange={(event) => setLogoutAll(event.target.checked)}
            />
            <div className="logout-option-text">
              <strong>同时退出所有 wec-work 系统</strong>
              <small>
                需要切换其他账号，或在公共/他人电脑上使用后离开时请勾选；退出后所有 wec-work 系统均需重新登录。
              </small>
            </div>
          </label>
        </Modal>
      )}
    </div>
  );
}
